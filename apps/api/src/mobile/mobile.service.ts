import { ForbiddenException, HttpException, HttpStatus, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, createPublicKey, randomBytes, verify as cryptoVerify } from 'node:crypto';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthContext, isBranchManager } from '../auth/context';
import { endSessionsTx } from '../auth/auth.service';
import { parseDeviceKey } from '../auth/quick-login.service';
import { AppConfig, CONFIG } from '../config';
import { fromTs, toTs } from '../staff/staff.service';

/**
 * Ara paket 09.24–09.25: personelin kendi telefonundan paneli, kayıtlı kişisel telefon ve konum kontrollü mesai.
 *
 * - Kişisel telefon: tarayıcıda üretilen dışa aktarılamaz ECDSA P-256 anahtarı; sunucuda yalnız açık anahtar. Kayıt merkez
 *   onayıyla veya merkezin verdiği süreli tek kullanımlık kodla etkinleşir; oturum açmak tek başına cihaz kaydetmez.
 * - Mesai: oturum + etkin personel + kayıtlı cihaz imzası (tek kullanımlık, eyleme bağlı sınama) + o günün şube hakkı +
 *   sunucunun kendi şube koordinatıyla mesafe. Ham personel koordinatı hiçbir yere yazılmaz (yalnız bu istek içinde).
 * - Kart okutma, oturum, kasa vardiyası ve mesai dört ayrı olaydır: bu servis yalnız work_record ve clock_event yazar.
 */

export type ClockAction = 'START' | 'END';
type Nonce = { tenantId: string; userId: string; deviceId: string; action: ProofAction; issued: number; until: number };
export type ProofAction = ClockAction | 'RECEIVE' | 'BREAK';
/** Paket 09.30: telefon saati ile sunucu saati arasındaki en çok fark (ölçüm sınamadan sonra alınmış olmalı) */
const SAMPLE_SKEW_MS = 10_000;
export type ClockFailCode = 'OUTSIDE' | 'LOW_ACCURACY' | 'STALE' | 'INVALID' | 'NO_DEVICE' | 'DEVICE_PROOF' | 'OFF' | 'NO_BRANCH' | 'NOT_OPEN';

const CODE_TTL_HOURS = 24;
export const PD_STATUS_LABEL: Record<string, string> = { CODE_ISSUED: 'Kayıt kodu verildi', PENDING: 'Onay bekliyor', ACTIVE: 'Kayıtlı', REJECTED: 'Reddedildi', REVOKED: 'İptal edildi', REPLACED: 'Yeni telefonla değişti', EXPIRED: 'Süresi doldu' };
export const PD_REASON_LABEL: Record<string, string> = { LOST: 'Kayıp/çalıntı', REPLACED: 'Telefon değişti', LEFT: 'Personel ayrıldı', MANUAL: 'Elle iptal', REJECTED: 'Reddedildi', BROWSER_RESET: 'Tarayıcı verisi silindi' };
export const CORRECTION_KIND_LABEL: Record<string, string> = { START: 'Başlangıç', END: 'Bitiş', BOTH: 'Başlangıç ve bitiş', BREAK: 'Mola' };
export const CORRECTION_STATUS_LABEL: Record<string, string> = { PENDING: 'Karar bekliyor', APPROVED: 'Onaylandı', REJECTED: 'Reddedildi', CANCELLED: 'Geri çekildi' };
export const REVIEW_FLAG_LABEL: Record<string, string> = { UNPLANNED: 'Planda yok', OTHER_BRANCH: 'Başka şubede', ON_LEAVE: 'İzinli günde', OFF_SCHEDULE: 'Vardiya saati dışında' };

const codeHash = (code: string) => createHash('sha256').update(`pd:${code}`).digest('hex');

@Injectable()
export class MobileService {
  private nonces = new Map<string, Nonce>();
  private hits = new Map<string, { n: number; until: number }>();

  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  tz() {
    return this.config.APP_TIMEZONE;
  }

  /** Türkiye yerel duvar saati "YYYY-AA-GGTSS:DD:ss" (work_record bu biçimde saklanır) */
  localNow(now = new Date()) {
    return now.toLocaleString('sv-SE', { timeZone: this.tz(), hour12: false }).replace(' ', 'T').slice(0, 19);
  }

  throttle(key: string, max = 30) {
    const now = Date.now();
    if (this.hits.size > 10000) for (const [k, v] of this.hits) if (v.until < now) this.hits.delete(k);
    const h = this.hits.get(key);
    const n = h && h.until > now ? h.n + 1 : 1;
    this.hits.set(key, { n, until: h && h.until > now ? h.until : now + 60_000 });
    if (n > max) throw new HttpException({ message: 'Çok fazla deneme. Bir dakika sonra tekrar deneyin.', code: 'RATE_LIMIT' }, HttpStatus.TOO_MANY_REQUESTS);
  }

  // ------------------------------------------------------------ kimlik ve ayarlar

  /** Oturumdaki kullanıcının etkin personel kaydı (yoksa null) */
  async me(tx: Tx, ctx: AuthContext) {
    const today = core.todayInTz(this.tz());
    const e = await tx.employee.findFirst({ where: { userId: ctx.userId, active: true, OR: [{ endDate: null }, { endDate: { gte: dateOf(today) } }] } });
    return e;
  }

  async requireMe(tx: Tx, ctx: AuthContext) {
    if (ctx.role !== 'BRANCH_STAFF') throw new ForbiddenException({ message: 'Bu bölüm şube personeli içindir', code: 'FORBIDDEN' });
    const e = await this.me(tx, ctx);
    if (!e) throw new DomainError(core.GEO_MESSAGE.NOT_LINKED, 'NOT_LINKED', 409);
    return e;
  }

  async setting(tx: Tx, branchId: string | null | undefined) {
    if (!branchId) return null;
    return tx.branchSetting.findFirst({ where: { branchId } });
  }

  /** Personel paneli kişinin ana şubesinde açıksa kullanılabilir */
  async requireMobile(tx: Tx, ctx: AuthContext) {
    const e = await this.requireMe(tx, ctx);
    const s = await this.setting(tx, e.branchId);
    if (!s?.staffMobileEnabled) throw new DomainError('Personel paneli bu şubede henüz açılmadı', 'MOBILE_OFF', 409);
    return { e, s };
  }

  // ------------------------------------------------------------ kişisel telefon (09.24)

  async devicesOf(tx: Tx, userId: string) {
    return tx.personalDevice.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } });
  }

  deviceView(d: { id: string; label: string; status: string; createdAt: Date; requestedAt: Date | null; decidedAt: Date | null; lastUsedAt: Date | null; endedAt: Date | null; endReason: string | null; codeExpiresAt: Date | null }) {
    return {
      id: d.id,
      label: d.label,
      status: d.status,
      statusLabel: PD_STATUS_LABEL[d.status] ?? d.status,
      createdAt: d.createdAt.toISOString(),
      requestedAt: d.requestedAt?.toISOString() ?? null,
      decidedAt: d.decidedAt?.toISOString() ?? null,
      lastUsedAt: d.lastUsedAt?.toISOString() ?? null,
      endedAt: d.endedAt?.toISOString() ?? null,
      endReason: d.endReason,
      endReasonLabel: d.endReason ? (PD_REASON_LABEL[d.endReason] ?? d.endReason) : null,
      codeExpiresAt: d.status === 'CODE_ISSUED' ? (d.codeExpiresAt?.toISOString() ?? null) : null,
    };
  }

  /** Süresi dolan kayıt kodlarını kapatır (okuma sırasında) */
  private async expireCodes(tx: Tx, userId?: string) {
    await tx.personalDevice.updateMany({ where: { status: 'CODE_ISSUED', codeExpiresAt: { lt: new Date() }, ...(userId ? { userId } : {}) }, data: { status: 'EXPIRED', codeHash: null, endedAt: new Date() } });
  }

  /**
   * Personelin "Bu telefonu kaydet" isteği. Kodsuz: merkez onayı bekler (yeni cihaz talebi). Kodla: merkezin bu kişiye
   * verdiği süreli tek kullanımlık kod doğrulanırsa hemen etkinleşir. Önceki etkin telefon "değişti" olarak kapanır ve
   * kullanıcının diğer oturumları sonlanır.
   */
  async requestDevice(tx: Tx, ctx: AuthContext, d: { publicKey: string; label: string; code?: string; reason?: 'REPLACED' | 'BROWSER_RESET' | null }) {
    const { e } = await this.requireMobile(tx, ctx);
    if (!parseDeviceKey(d.publicKey)) throw new DomainError('Bu tarayıcı güvenli cihaz anahtarı oluşturamadı. Güncel bir tarayıcı kullanın.', 'DEVICE_KEY_INVALID', 400);
    if ((await tx.personalDevice.count({ where: { publicKey: d.publicKey } })) > 0) throw new DomainError('Bu telefon anahtarı zaten kullanıldı. Sayfayı yenileyip yeniden deneyin.', 'DEVICE_KEY_USED', 409);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pd:${ctx.userId}`}))`;
    await this.expireCodes(tx, ctx.userId);
    const now = new Date();
    if (d.code) {
      const code = d.code.replace(/[\s-]/g, '').toUpperCase();
      const row = await tx.personalDevice.findFirst({ where: { userId: ctx.userId, status: 'CODE_ISSUED', codeHash: codeHash(code), codeExpiresAt: { gt: now } } });
      if (!row) throw new DomainError('Kayıt kodu geçersiz veya süresi dolmuş. Merkezden yeni kod isteyin ya da kodsuz talep gönderin.', 'CODE_INVALID', 422);
      const replaced = await this.endActive(tx, ctx, ctx.userId, 'REPLACED', ctx.userId);
      await tx.personalDevice.update({ where: { id: row.id }, data: { status: 'ACTIVE', publicKey: d.publicKey, label: d.label, codeHash: null, codeExpiresAt: null, requestedAt: now, decidedAt: now, decidedById: row.createdById } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'personal_device.activate_code', entity: 'personal_device', entityId: row.id, data: { employeeId: e.id, replaced } } });
      // Eski telefonun oturumları kapanır; bu (yeni) telefondaki oturum açık kalır
      if (replaced) await this.endOtherSessions(tx, ctx);
      return { id: row.id, status: 'ACTIVE', statusLabel: PD_STATUS_LABEL.ACTIVE };
    }
    // Kodsuz talep: bekleyen önceki talep bu taleple değişir (kişi başına tek bekleyen)
    await tx.personalDevice.updateMany({ where: { userId: ctx.userId, status: { in: ['PENDING', 'CODE_ISSUED'] } }, data: { status: 'EXPIRED', codeHash: null, endedAt: now } });
    const hasActive = (await tx.personalDevice.count({ where: { userId: ctx.userId, status: 'ACTIVE' } })) > 0;
    const row = await tx.personalDevice.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, employeeId: e.id, label: d.label, status: 'PENDING', publicKey: d.publicKey, requestedAt: now, endReason: null, createdById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: hasActive ? 'personal_device.change_request' : 'personal_device.request', entity: 'personal_device', entityId: row.id, data: { employeeId: e.id, reason: d.reason ?? null } } });
    await this.notifyCenter(tx, ctx.tenantId, e, `device:${row.id}`, hasActive ? `${e.fullName}: yeni telefon talebi` : `${e.fullName}: telefon kaydı talebi`, 'Personel › Mobil personel › Telefonlar bölümünden onaylayın veya reddedin.', '/personel/mobil');
    return { id: row.id, status: 'PENDING', statusLabel: PD_STATUS_LABEL.PENDING, change: hasActive };
  }

  /** Etkin telefonu kapatır (değişti/kayıp/ayrıldı). Mesai hakkı hemen biter. */
  private async endActive(tx: Tx, ctx: AuthContext, userId: string, reason: string, actorId: string) {
    const r = await tx.personalDevice.updateMany({ where: { userId, status: 'ACTIVE' }, data: { status: reason === 'REPLACED' ? 'REPLACED' : 'REVOKED', endedAt: new Date(), endedById: actorId, endReason: reason } });
    for (const [k, v] of this.nonces) if (v.userId === userId && v.tenantId === ctx.tenantId) this.nonces.delete(k);
    return r.count;
  }

  private async endOtherSessions(tx: Tx, ctx: AuthContext) {
    const open = await tx.loginSession.findMany({ where: { userId: ctx.userId, endedAt: null, ...(ctx.sessionId ? { id: { not: ctx.sessionId } } : {}) }, select: { id: true } });
    for (const s of open) await endSessionsTx(tx, { tenantId: ctx.tenantId, id: s.id }, 'DEVICE_REPLACED', ctx.userId);
    return open.length;
  }

  /** Merkez: kayıt kodu (24 saat, tek kullanımlık). Kod yalnız bu yanıtta görünür. */
  async issueCode(tx: Tx, ctx: AuthContext, employee: { id: string; userId: string | null; fullName: string }) {
    if (!employee.userId) throw new DomainError('Personelin giriş hesabı yok. Önce personel kartından "Sisteme giriş yetkisi ver" ile hesap açın.', 'NEEDS_ACCOUNT', 409);
    const u = await tx.user.findUnique({ where: { id: employee.userId }, select: { role: true, status: true } });
    if (u?.role !== 'BRANCH_STAFF' || u.status !== 'ACTIVE') throw new DomainError('Telefon kaydı yalnız etkin şube personeli hesabına yapılır', 'NOT_BRANCH_STAFF', 409);
    if (employee.userId === ctx.userId) throw new ForbiddenException({ message: 'Kendi telefonunuz için kod veremezsiniz', code: 'SELF_APPROVAL' });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pd:${employee.userId}`}))`;
    await tx.personalDevice.updateMany({ where: { userId: employee.userId, status: 'CODE_ISSUED' }, data: { status: 'EXPIRED', codeHash: null, endedAt: new Date() } });
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = randomBytes(8);
    const code = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
    const expires = new Date(Date.now() + CODE_TTL_HOURS * 3600_000);
    const row = await tx.personalDevice.create({ data: { tenantId: ctx.tenantId, userId: employee.userId, employeeId: employee.id, label: 'Kayıt kodu', status: 'CODE_ISSUED', codeHash: codeHash(code), codeExpiresAt: expires, createdById: ctx.userId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'personal_device.code', entity: 'personal_device', entityId: row.id, data: { employeeId: employee.id } } });
    return { id: row.id, code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt: expires.toISOString() };
  }

  /** Merkez kararı: onay (önceki telefon kapanır, kullanıcının tüm oturumları sonlanır), red veya iptal (kayıp) */
  async decideDevice(tx: Tx, ctx: AuthContext, id: string, action: 'APPROVE' | 'REJECT' | 'REVOKE', reason?: string) {
    const d = await tx.personalDevice.findUnique({ where: { id } });
    if (!d) throw new NotFoundException({ message: 'Telefon kaydı bulunamadı', code: 'NOT_FOUND' });
    if (d.userId === ctx.userId) throw new ForbiddenException({ message: 'Kendi telefon talebinize karar veremezsiniz', code: 'SELF_APPROVAL' });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pd:${d.userId}`}))`;
    const now = new Date();
    if (action === 'APPROVE') {
      if (d.status !== 'PENDING') throw new DomainError('Yalnız onay bekleyen talep onaylanır', 'DEVICE_STATE', 409);
      const replaced = await this.endActive(tx, ctx, d.userId, 'REPLACED', ctx.userId);
      await tx.personalDevice.update({ where: { id }, data: { status: 'ACTIVE', decidedAt: now, decidedById: ctx.userId } });
      const ended = replaced ? await endSessionsTx(tx, { tenantId: ctx.tenantId, userId: d.userId }, 'DEVICE_REPLACED', ctx.userId) : 0;
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'personal_device.approve', entity: 'personal_device', entityId: id, data: { replaced, endedSessions: ended } } });
      return { ok: true, replaced: replaced > 0, endedSessions: ended };
    }
    if (action === 'REJECT') {
      if (d.status !== 'PENDING') throw new DomainError('Yalnız onay bekleyen talep reddedilir', 'DEVICE_STATE', 409);
      await tx.personalDevice.update({ where: { id }, data: { status: 'REJECTED', decidedAt: now, decidedById: ctx.userId, endedAt: now, endedById: ctx.userId, endReason: 'REJECTED' } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'personal_device.reject', entity: 'personal_device', entityId: id } });
      return { ok: true };
    }
    if (!['ACTIVE', 'PENDING', 'CODE_ISSUED'].includes(d.status)) throw new DomainError('Bu kayıt zaten kapalı', 'DEVICE_STATE', 409);
    const r = reason === 'LOST' || reason === 'LEFT' ? reason : 'MANUAL';
    await tx.personalDevice.update({ where: { id }, data: { status: 'REVOKED', codeHash: null, endedAt: now, endedById: ctx.userId, endReason: r } });
    for (const [k, v] of this.nonces) if (v.deviceId === id) this.nonces.delete(k);
    // Kayıp telefon: kullanıcının açık oturumları hemen kapanır
    const ended = d.status === 'ACTIVE' ? await endSessionsTx(tx, { tenantId: ctx.tenantId, userId: d.userId }, 'DEVICE_REVOKED', ctx.userId) : 0;
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'personal_device.revoke', entity: 'personal_device', entityId: id, data: { reason: r, endedSessions: ended } } });
    return { ok: true, endedSessions: ended };
  }

  // ------------------------------------------------------------ cihaz sınaması

  async challenge(tx: Tx, ctx: AuthContext, action: ProofAction) {
    const { e } = await this.requireMobile(tx, ctx);
    const dev = await tx.personalDevice.findFirst({ where: { userId: ctx.userId, status: 'ACTIVE' } });
    if (!dev) throw new DomainError(core.GEO_MESSAGE.NO_DEVICE, 'NO_DEVICE', 409, { employeeId: e.id });
    this.throttle(`pdn:${dev.id}`, 30);
    const now = Date.now();
    if (this.nonces.size > 5000) for (const [k, v] of this.nonces) if (v.until < now) this.nonces.delete(k);
    const nonce = randomBytes(24).toString('base64url');
    this.nonces.set(nonce, { tenantId: ctx.tenantId, userId: ctx.userId, deviceId: dev.id, action, issued: now, until: now + 60_000 });
    return { nonce };
  }

  /**
   * İmza doğrulama: sınama tek kullanımlık, 60 sn, aynı kullanıcı + cihaz + eylem için. Başarılıysa sınamanın verildiği
   * an döner (konum ölçümü bu andan sonra alınmış olmalı: önceden alınmış/eski ölçüm mesai işleminde kullanılamaz).
   */
  private proofOk(dev: { id: string; publicKey: string | null }, ctx: AuthContext, action: ProofAction, proof: { nonce: string; signature: string } | undefined): number | null {
    const n = proof ? this.nonces.get(proof.nonce) : undefined;
    if (proof) this.nonces.delete(proof.nonce);
    if (!n || !dev.publicKey || n.deviceId !== dev.id || n.userId !== ctx.userId || n.tenantId !== ctx.tenantId || n.action !== action || n.until < Date.now()) return null;
    try {
      const key = createPublicKey({ key: Buffer.from(dev.publicKey, 'base64url'), format: 'der', type: 'spki' });
      return cryptoVerify('sha256', Buffer.from(proof!.nonce), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(proof!.signature, 'base64url')) ? n.issued : null;
    } catch {
      return null;
    }
  }

  /** Paket 09.30: kayıtlı kişisel telefonla işlem onayı (teslim alma). Telefon kayıtlı değilse veya imza yoksa reddedilir. */
  async deviceProof(tx: Tx, ctx: AuthContext, action: ProofAction, proof: { nonce: string; signature: string } | undefined) {
    const dev = await tx.personalDevice.findFirst({ where: { userId: ctx.userId, status: 'ACTIVE' } });
    if (!dev) throw new DomainError(core.GEO_MESSAGE.NO_DEVICE, 'NO_DEVICE', 409);
    if (this.proofOk(dev, ctx, action, proof) == null) throw new DomainError('Telefon doğrulanamadı. Sayfayı yenileyip yeniden deneyin.', 'DEVICE_PROOF', 409);
    await tx.personalDevice.update({ where: { id: dev.id }, data: { lastUsedAt: new Date() } });
    return dev;
  }

  // ------------------------------------------------------------ bugünün şubesi ve vardiyası

  /**
   * Bugünün yayımlanmış vardiyaları (dün başlayıp bugün süren gece vardiyası dahil) ve mesai açılabilecek şubeler:
   * ana şube + yayımlanmış vardiyanın şubesi (geçici görevlendirme). Gece vardiyası başladığı şubede kalır.
   */
  async today(tx: Tx, e: { id: string; branchId: string | null }, now = new Date()) {
    const local = this.localNow(now);
    const today = local.slice(0, 10);
    const yesterday = core.addDaysIso(today, -1);
    const rows = await tx.workShift.findMany({ where: { employeeId: e.id, workDate: { gte: dateOf(yesterday), lte: dateOf(today) } }, orderBy: [{ workDate: 'asc' }, { startsAt: 'asc' }] });
    const pub = new Set((await tx.scheduleWeek.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.weekId))] }, status: 'PUBLISHED' }, select: { id: true } })).map((w) => w.id));
    const live = rows.filter((r) => pub.has(r.weekId)).filter((r) => fmtDate(r.workDate) === today || (r.kind === 'WORK' && r.endsAt && fromTs(r.endsAt)! > local));
    const branchIds = [...new Set([e.branchId, ...live.filter((r) => r.kind === 'WORK').map((r) => r.branchId)].filter(Boolean) as string[])];
    const branches = await tx.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } });
    const name = (id: string) => branches.find((b) => b.id === id)?.name ?? '—';
    const shifts = live.map((r) => ({ id: r.id, kind: r.kind as core.ShiftKind, kindLabel: core.SHIFT_KIND_LABEL[r.kind as core.ShiftKind], workDate: fmtDate(r.workDate)!, start: fromTs(r.startsAt), end: fromTs(r.endsAt), branchId: r.branchId, branchName: name(r.branchId), temporary: !!e.branchId && r.branchId !== e.branchId }));
    return { local, today, shifts, branches: branchIds.map((id) => ({ id, name: name(id) })) };
  }

  /** Mesai için şube ve (varsa) vardiya seçimi: saati şimdiye en yakın çalışma vardiyası, yoksa ana şube */
  pickShift(t: Awaited<ReturnType<MobileService['today']>>, homeBranchId: string | null, wanted?: string | null) {
    const work = t.shifts.filter((s) => s.kind === 'WORK' && s.start && s.end);
    const window = (s: (typeof work)[number]) => core.addMinutesIso(s.start!, -120) <= t.local && t.local <= s.end!;
    let cand = work.filter(window);
    if (wanted) cand = cand.filter((s) => s.branchId === wanted);
    cand.sort((a, b) => Math.abs(Date.parse(`${a.start}Z`) - Date.parse(`${t.local}Z`)) - Math.abs(Date.parse(`${b.start}Z`) - Date.parse(`${t.local}Z`)));
    const shift = cand[0] ?? null;
    const branchId = shift?.branchId ?? wanted ?? homeBranchId;
    if (!branchId || !t.branches.some((b) => b.id === branchId)) return { branchId: null, shift: null, flag: null as string | null, ambiguous: false };
    const leave = t.shifts.some((s) => (s.kind === 'ANNUAL_LEAVE' || s.kind === 'OTHER_LEAVE' || s.kind === 'WEEKLY_OFF' || s.kind === 'SICK_LEAVE') && s.workDate === t.today);
    const ambiguous = !wanted && new Set(work.filter(window).map((s) => s.branchId)).size > 1;
    let flag: string | null = null;
    if (!shift) flag = leave ? 'ON_LEAVE' : work.some((s) => s.workDate === t.today) ? 'OFF_SCHEDULE' : 'UNPLANNED';
    return { branchId, shift, flag, ambiguous };
  }

  async openRecord(tx: Tx, employeeId: string) {
    return tx.workRecord.findFirst({ where: { employeeId, status: 'STARTED', actualEnd: null } });
  }

  private geoSetting(s: { geoLat: unknown; geoLng: unknown; geoRadiusM: number; geoMaxAccuracyM: number; geoMaxAgeSec: number }): core.GeoSetting {
    return { lat: Number(s.geoLat), lng: Number(s.geoLng), radiusM: s.geoRadiusM, maxAccuracyM: s.geoMaxAccuracyM, maxAgeSec: s.geoMaxAgeSec };
  }

  private async event(tx: Tx, ctx: AuthContext, employeeId: string, branchId: string | null, action: ClockAction, result: string, workRecordId: string | null = null) {
    await tx.clockEvent.create({ data: { tenantId: ctx.tenantId, employeeId, userId: ctx.userId, branchId, action, result, workRecordId } });
  }

  /** Başarısız deneme ayrı işlemde yazılır (asıl işlem hata ile geri alınsa da sayım kalır) */
  private async failedEvent(ctx: AuthContext, employeeId: string, branchId: string | null, action: ClockAction, result: string, workRecordId: string | null = null) {
    await this.db.tx(ctx, (tx) => tx.clockEvent.create({ data: { tenantId: ctx.tenantId, employeeId, userId: ctx.userId, branchId, action, result, workRecordId } })).catch(() => undefined);
  }

  /**
   * Konum ve cihaz kontrolü (kayıt yazmaz). Sonuç yalnız bu istek için geçerlidir; mesai başlatma ve bitirme her
   * dokunuşta aynı kontrolü yeniden yapar (tarayıcıda açılan düğme API hakkı vermez).
   */
  async check(tx: Tx, ctx: AuthContext, action: ClockAction, sample: core.GeoSample | null, branchId?: string | null) {
    const { e } = await this.requireMobile(tx, ctx);
    this.throttle(`pdc:${ctx.userId}`, 40);
    const dev = await tx.personalDevice.findFirst({ where: { userId: ctx.userId, status: 'ACTIVE' }, select: { id: true } });
    const t = await this.today(tx, e);
    const open = await this.openRecord(tx, e.id);
    const pick = action === 'END' && open ? { branchId: open.branchId, shift: null, flag: null, ambiguous: false } : this.pickShift(t, e.branchId, branchId);
    if (!dev) return { result: 'NO_DEVICE' as const, message: core.GEO_MESSAGE.NO_DEVICE };
    if (!pick.branchId) return { result: 'NO_BRANCH' as const, message: core.GEO_MESSAGE.NO_BRANCH };
    if (pick.ambiguous) return { result: 'CHOOSE_BRANCH' as const, message: 'Bugün iki şubede vardiyanız var. Şubeyi seçin.', branches: t.branches };
    const s = await this.setting(tx, pick.branchId);
    if (!s?.geoClockEnabled || s.geoLat == null) return { result: 'OFF' as const, message: core.GEO_MESSAGE.OFF };
    if (action === 'END' && !s.geoCheckOnEnd) return { result: 'OK' as const, message: 'Mesainizi bitirebilirsiniz', branchId: pick.branchId };
    if (!sample) return { result: 'INVALID' as const, message: core.GEO_MESSAGE.INVALID };
    const g = core.geoDecision(this.geoSetting(s), sample, Date.now());
    return { result: g.result, message: core.GEO_MESSAGE[g.result], branchId: pick.branchId };
  }

  /**
   * Mesaiye başla. Tek dokunuş tek kayıt: aynı istek anahtarıyla tekrar, yenileme ve eşzamanlı gönderim ikinci kayıt
   * açmaz (danışma kilidi + kişide tek açık mesai dizini + istek anahtarı dizini). Zaman sunucu saatidir.
   */
  async start(tx: Tx, ctx: AuthContext, d: { key: string; sample: core.GeoSample | null; proof?: { nonce: string; signature: string }; branchId?: string | null }) {
    const { e } = await this.requireMobile(tx, ctx);
    this.throttle(`pds:${ctx.userId}`, 20);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wr:${e.id}`}))`;
    const again = await tx.workRecord.findFirst({ where: { startKey: d.key } });
    if (again) {
      if (again.employeeId !== e.id) throw new DomainError('İstek anahtarı geçersiz', 'KEY_INVALID', 409);
      return { ok: true, repeat: true, recordId: again.id, start: fromTs(again.actualStart) };
    }
    const open = await this.openRecord(tx, e.id);
    if (open) {
      await this.event(tx, ctx, e.id, open.branchId, 'START', 'ALREADY_OPEN', open.id);
      return { ok: true, repeat: true, alreadyOpen: true, recordId: open.id, start: fromTs(open.actualStart) };
    }
    const dev = await tx.personalDevice.findFirst({ where: { userId: ctx.userId, status: 'ACTIVE' } });
    const fail = async (code: ClockFailCode, branchId: string | null, status = 422, extra?: Record<string, unknown>): Promise<never> => {
      await this.failedEvent(ctx, e.id, branchId, 'START', code);
      throw new DomainError(core.GEO_MESSAGE[code as keyof typeof core.GEO_MESSAGE] ?? 'Mesai başlatılamadı', code, status, extra);
    };
    if (!dev) return fail('NO_DEVICE', e.branchId, 409);
    const issued = this.proofOk(dev, ctx, 'START', d.proof);
    if (issued == null) return fail('DEVICE_PROOF', e.branchId, 409);
    const t = await this.today(tx, e);
    const pick = this.pickShift(t, e.branchId, d.branchId);
    if (!pick.branchId) return fail('NO_BRANCH', null, 403);
    if (pick.ambiguous) throw new DomainError('Bugün iki şubede vardiyanız var. Şubeyi seçin.', 'CHOOSE_BRANCH', 409, { branches: t.branches });
    const s = await this.setting(tx, pick.branchId);
    if (!s?.geoClockEnabled || s.geoLat == null) return fail('OFF', pick.branchId, 409);
    if (!d.sample) return fail('INVALID', pick.branchId);
    if (d.sample.sampledAt < issued - SAMPLE_SKEW_MS) return fail('STALE', pick.branchId);
    const g = core.geoDecision(this.geoSetting(s), d.sample, Date.now());
    if (g.result !== 'OK') return fail(g.result, pick.branchId);
    // Vardiyaya bağla (aynı vardiyanın kaydı yoksa); bağlanamazsa plandan farklı olarak işaretlenir
    let shiftId: string | null = pick.shift?.id ?? null;
    let flag = pick.flag;
    if (shiftId && (await tx.workRecord.findFirst({ where: { shiftId }, select: { id: true } }))) {
      shiftId = null;
      flag = 'OFF_SCHEDULE';
    }
    const local = this.localNow();
    const workDate = pick.shift?.workDate ?? local.slice(0, 10);
    try {
      const r = await tx.workRecord.create({ data: { tenantId: ctx.tenantId, employeeId: e.id, branchId: pick.branchId, workDate: dateOf(workDate), shiftId, status: 'STARTED', actualStart: toTs(local), source: 'MOBILE', startKey: d.key, reviewFlag: flag, createdById: ctx.userId } });
      await tx.personalDevice.update({ where: { id: dev.id }, data: { lastUsedAt: new Date() } });
      await this.event(tx, ctx, e.id, pick.branchId, 'START', 'OK', r.id);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'work_record.mobile_start', entity: 'work_record', entityId: r.id, data: { branchId: pick.branchId, reviewFlag: flag } } });
      return { ok: true, repeat: false, recordId: r.id, start: local, reviewFlag: flag };
    } catch (err) {
      if (err instanceof Error && /wr_no_overlap|wr_open_overlap|exclusion|23P01/.test(err.message)) throw new DomainError('Bu saatlerde girilmiş başka bir çalışma kaydınız var. Yöneticinize bildirin.', 'RECORD_OVERLAP', 409);
      throw err;
    }
  }

  /** Mesaiyi bitir: açık mesai kapanır. Görevlerin bitmesi koşul değildir. Varsayılan olarak aynı konum kontrolü. */
  async end(tx: Tx, ctx: AuthContext, d: { key: string; sample: core.GeoSample | null; proof?: { nonce: string; signature: string }; closeBreak?: boolean }) {
    const { e } = await this.requireMobile(tx, ctx);
    this.throttle(`pds:${ctx.userId}`, 20);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wr:${e.id}`}))`;
    const again = await tx.workRecord.findFirst({ where: { endKey: d.key } });
    if (again && again.employeeId === e.id) return { ok: true, repeat: true, recordId: again.id, start: fromTs(again.actualStart), end: fromTs(again.actualEnd) };
    const open = await this.openRecord(tx, e.id);
    const fail = async (code: ClockFailCode, branchId: string | null, status = 422): Promise<never> => {
      await this.failedEvent(ctx, e.id, branchId, 'END', code, open?.id ?? null);
      throw new DomainError(code === 'NOT_OPEN' ? 'Açık mesainiz yok' : (core.GEO_MESSAGE[code as keyof typeof core.GEO_MESSAGE] ?? 'Mesai bitirilemedi'), code, status);
    };
    if (!open) return fail('NOT_OPEN', e.branchId, 409);
    // 09.33: açık mola varken mesai bitirilmek istenirse kullanıcı uyarılır; onaylarsa mola mesai bitişinde kapanır
    const activeBreak = await tx.workBreak.findFirst({ where: { employeeId: e.id, endedAt: null } });
    if (activeBreak && !d.closeBreak) throw new DomainError('Açık molanız var. Molayı bitirip mesaiyi kapatmak için onaylayın.', 'ACTIVE_BREAK', 409, { breakStartedAt: fromTs(activeBreak.startedAt) });
    const dev = await tx.personalDevice.findFirst({ where: { userId: ctx.userId, status: 'ACTIVE' } });
    if (!dev) return fail('NO_DEVICE', open.branchId, 409);
    const issued = this.proofOk(dev, ctx, 'END', d.proof);
    if (issued == null) return fail('DEVICE_PROOF', open.branchId, 409);
    const s = await this.setting(tx, open.branchId);
    if (!s?.geoClockEnabled || s.geoLat == null) return fail('OFF', open.branchId, 409);
    if (s.geoCheckOnEnd) {
      if (!d.sample) return fail('INVALID', open.branchId);
      if (d.sample.sampledAt < issued - SAMPLE_SKEW_MS) return fail('STALE', open.branchId);
      const g = core.geoDecision(this.geoSetting(s), d.sample, Date.now());
      if (g.result !== 'OK') return fail(g.result, open.branchId);
    }
    const startIso = fromTs(open.actualStart)!;
    let local = this.localNow();
    if (Date.parse(`${local}Z`) - Date.parse(`${startIso}Z`) > 20 * 3600_000) throw new DomainError('Mesai 20 saatten uzun görünüyor. Bitiş saati için "Yardım iste" ile düzeltme talebi gönderin.', 'TOO_LONG', 409);
    if (local <= startIso) local = new Date(Date.parse(`${startIso}Z`) + 1000).toISOString().slice(0, 19);
    if (activeBreak) {
      // Mola bitişi mesai bitişinden sonra olamaz: mola önce, mesai bir saniye sonra kapanır
      const closedAt = await this.closeBreak(tx, ctx, activeBreak, 'SHIFT_END', null, local);
      if (local <= closedAt) local = new Date(Date.parse(`${closedAt}Z`) + 1000).toISOString().slice(0, 19);
    }
    await tx.workRecord.update({ where: { id: open.id }, data: { status: 'WORKED', actualEnd: toTs(local), endKey: d.key } });
    await tx.personalDevice.update({ where: { id: dev.id }, data: { lastUsedAt: new Date() } });
    await this.event(tx, ctx, e.id, open.branchId, 'END', 'OK', open.id);
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'work_record.mobile_end', entity: 'work_record', entityId: open.id, data: { branchId: open.branchId } } });
    return { ok: true, repeat: false, recordId: open.id, start: startIso, end: local };
  }

  // ------------------------------------------------------------ Paket 09.33: gerçek mola

  /** Mesai kaydının molaları (yerel saat dizgisi) */
  async recordBreaks(tx: Tx, workRecordId: string) {
    const rows = await tx.workBreak.findMany({ where: { workRecordId }, orderBy: { startedAt: 'asc' } });
    return rows.map((b) => ({ id: b.id, startedAt: fromTs(b.startedAt)!, endedAt: fromTs(b.endedAt), source: b.source }));
  }

  /** Açık mesaideki mola özeti: planlanan mola bağlı vardiyadan (yoksa bugünün çalışma vardiyalarından) gelir. */
  async breakState(tx: Tx, rec: { id: string; shiftId: string | null; employeeId: string; workDate: Date } | null) {
    if (!rec) return null;
    const breaks = await this.recordBreaks(tx, rec.id);
    const shifts = rec.shiftId
      ? await tx.workShift.findMany({ where: { id: rec.shiftId }, select: { kind: true, breakMinutes: true } })
      : await tx.workShift.findMany({ where: { employeeId: rec.employeeId, workDate: rec.workDate, kind: 'WORK' }, select: { kind: true, breakMinutes: true } });
    const planned = core.plannedBreakMinutes(shifts.map((s) => ({ kind: s.kind, breakMinutes: s.breakMinutes ?? 0 })));
    return { ...core.breakSummary(breaks, this.localNow(), planned), breaks: breaks.map((b) => ({ startedAt: b.startedAt, endedAt: b.endedAt })) };
  }

  /** Kapanmış molaların toplamı puantajdaki gerçek mola süresidir (planlanan mola hiçbir zaman yazılmaz). */
  async syncBreakMinutes(tx: Tx, workRecordId: string) {
    const breaks = await this.recordBreaks(tx, workRecordId);
    const minutes = breaks.filter((b) => b.endedAt).reduce((a, b) => a + core.spanMinutes(b.startedAt, b.endedAt!), 0);
    await tx.workRecord.update({ where: { id: workRecordId }, data: { breakMinutes: minutes } });
    return minutes;
  }

  /**
   * Molaya çık. Koşullar: açık mesai, kayıtlı telefon imzası (konum istenmez), açık mola yok. Tek dokunuş tek kayıt:
   * danışma kilidi + istek anahtarı + kişide tek açık mola dizini.
   */
  async breakStart(tx: Tx, ctx: AuthContext, d: { key: string; proof?: { nonce: string; signature: string } }) {
    const { e } = await this.requireMobile(tx, ctx);
    this.throttle(`pdb:${ctx.userId}`, 30);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wr:${e.id}`}))`;
    const again = await tx.workBreak.findFirst({ where: { startKey: d.key } });
    if (again) {
      if (again.employeeId !== e.id) throw new DomainError('İstek anahtarı geçersiz', 'KEY_INVALID', 409);
      return { ok: true, repeat: true, breakId: again.id, startedAt: fromTs(again.startedAt) };
    }
    const open = await this.openRecord(tx, e.id);
    if (!open) throw new DomainError('Molaya çıkmak için önce mesaiye başlayın', 'NO_OPEN_RECORD', 409);
    const active = await tx.workBreak.findFirst({ where: { employeeId: e.id, endedAt: null } });
    if (active) throw new DomainError('Açık molanız var. Önce molayı bitirin.', 'BREAK_OPEN', 409, { startedAt: fromTs(active.startedAt) });
    await this.deviceProof(tx, ctx, 'BREAK', d.proof);
    let local = this.localNow();
    const recStart = fromTs(open.actualStart)!;
    if (local <= recStart) local = new Date(Date.parse(`${recStart}Z`) + 1000).toISOString().slice(0, 19);
    // Aynı saniyede biten önceki molanın arkasından başlar (molalar üst üste binmez)
    const last = await tx.workBreak.findFirst({ where: { employeeId: e.id, endedAt: { not: null } }, orderBy: { endedAt: 'desc' }, select: { endedAt: true } });
    const lastEnd = fromTs(last?.endedAt ?? null);
    if (lastEnd && local < lastEnd) local = lastEnd;
    try {
      const b = await tx.workBreak.create({ data: { tenantId: ctx.tenantId, workRecordId: open.id, employeeId: e.id, branchId: open.branchId, startedAt: toTs(local)!, source: 'MOBILE', startKey: d.key, createdById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'work_break.start', entity: 'work_break', entityId: b.id, data: { workRecordId: open.id, startedAt: local } } });
      return { ok: true, repeat: false, breakId: b.id, startedAt: local };
    } catch (err) {
      if (err instanceof Error && /wb_one_open|wb_no_overlap|23P01|Unique constraint/.test(err.message)) throw new DomainError('Açık molanız var. Önce molayı bitirin.', 'BREAK_OPEN', 409);
      throw err;
    }
  }

  /** Molayı bitir: açık mola kapanır, mesaideki gerçek mola toplamı güncellenir. */
  async breakEnd(tx: Tx, ctx: AuthContext, d: { key: string; proof?: { nonce: string; signature: string } }) {
    const { e } = await this.requireMobile(tx, ctx);
    this.throttle(`pdb:${ctx.userId}`, 30);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wr:${e.id}`}))`;
    const again = await tx.workBreak.findFirst({ where: { endKey: d.key } });
    if (again && again.employeeId === e.id) return { ok: true, repeat: true, breakId: again.id, startedAt: fromTs(again.startedAt), endedAt: fromTs(again.endedAt) };
    const active = await tx.workBreak.findFirst({ where: { employeeId: e.id, endedAt: null } });
    if (!active) throw new DomainError('Açık molanız yok', 'NO_OPEN_BREAK', 409);
    await this.deviceProof(tx, ctx, 'BREAK', d.proof);
    const end = await this.closeBreak(tx, ctx, active, 'MOBILE', d.key);
    return { ok: true, repeat: false, breakId: active.id, startedAt: fromTs(active.startedAt), endedAt: end };
  }

  private async closeBreak(tx: Tx, ctx: AuthContext, b: { id: string; startedAt: Date; workRecordId: string }, source: 'MOBILE' | 'SHIFT_END', endKey: string | null, at?: string) {
    const startIso = fromTs(b.startedAt)!;
    let local = at ?? this.localNow();
    if (local <= startIso) local = new Date(Date.parse(`${startIso}Z`) + 1000).toISOString().slice(0, 19);
    // 12 saati aşan unutulmuş mola kendiliğinden kapatılmaz: düzeltme talebiyle gerçek saat girilir
    if (Date.parse(`${local}Z`) - Date.parse(`${startIso}Z`) > 12 * 3600_000) throw new DomainError('Mola 12 saatten uzun görünüyor. "Yardım iste" ile mola düzeltme talebi gönderin.', 'BREAK_TOO_LONG', 409);
    await tx.workBreak.update({ where: { id: b.id }, data: { endedAt: toTs(local)!, endKey, endedById: ctx.userId, ...(source === 'SHIFT_END' ? { source: 'SHIFT_END' } : {}) } });
    const total = await this.syncBreakMinutes(tx, b.workRecordId);
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: source === 'SHIFT_END' ? 'work_break.end_with_shift' : 'work_break.end', entity: 'work_break', entityId: b.id, data: { startedAt: startIso, endedAt: local, recordBreakMinutes: total } } });
    return local;
  }

  // ------------------------------------------------------------ düzeltme talepleri (09.25)

  /**
   * Talep oluştur (personel kendisi için; yönetici telefonu olmayan ekip üyesi için). Talep mesaiyi doğrudan açmaz,
   * kapatmaz; başka bir yetkili karar verir. Talep anı, beyan edilen saat, önceki ve yeni değer ayrı saklanır.
   */
  async requestCorrection(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null; fullName: string }, d: { kind: 'START' | 'END' | 'BOTH' | 'BREAK'; date: string; start?: string | null; end?: string | null; reason: string; recordId?: string | null; breakId?: string | null }, onBehalf = false) {
    const today = core.todayInTz(this.tz());
    if (d.date > today) throw new DomainError('Gelecek gün için düzeltme istenmez', 'FUTURE_DATE');
    if (d.date < core.addDaysIso(today, -31)) throw new DomainError('31 günden eski kayıt için merkeze başvurun', 'TOO_OLD');
    let rec = d.recordId ? await tx.workRecord.findUnique({ where: { id: d.recordId } }) : null;
    if (d.recordId && (!rec || rec.employeeId !== e.id)) throw new NotFoundException({ message: 'Çalışma kaydı bulunamadı', code: 'NOT_FOUND' });
    if (d.kind === 'BREAK') return this.requestBreakCorrection(tx, ctx, e, d, rec, onBehalf);
    if (!rec && d.kind === 'END') rec = await this.openRecord(tx, e.id);
    if (d.kind === 'END' && !rec) throw new DomainError('Bitiş düzeltmesi için açık veya seçili bir mesai olmalı', 'NO_RECORD');
    const at = (hm: string | null | undefined, base: string) => (hm ? `${base}T${hm}:00` : null);
    const baseDate = rec ? fmtDate(rec.workDate)! : d.date;
    const claimedStart = d.kind !== 'END' ? at(d.start, baseDate) : null;
    let claimedEnd = d.kind !== 'START' ? at(d.end, baseDate) : null;
    if (d.kind !== 'END' && !claimedStart) throw new DomainError('Başlangıç saatini girin', 'START_REQUIRED');
    if (d.kind !== 'START' && !claimedEnd) throw new DomainError('Bitiş saatini girin', 'END_REQUIRED');
    const refStart = claimedStart ?? fromTs(rec?.actualStart ?? null);
    if (claimedEnd && refStart && claimedEnd <= refStart) claimedEnd = `${core.addDaysIso(claimedEnd.slice(0, 10), 1)}${claimedEnd.slice(10)}`;
    if (claimedEnd && claimedEnd > this.localNow()) throw new DomainError('Bitiş saati henüz gelmedi', 'FUTURE_TIME');
    if (claimedStart && claimedStart > this.localNow()) throw new DomainError('Başlangıç saati henüz gelmedi', 'FUTURE_TIME');
    if (await tx.workCorrection.findFirst({ where: { employeeId: e.id, status: 'PENDING', ...(rec ? { workRecordId: rec.id } : { workRecordId: null, claimedStart: claimedStart ? toTs(claimedStart) : undefined }) }, select: { id: true } })) throw new DomainError('Bu kayıt için karar bekleyen bir talep var', 'CORRECTION_PENDING', 409);
    const branchId = rec?.branchId ?? e.branchId;
    if (!branchId) throw new DomainError(core.GEO_MESSAGE.NO_BRANCH, 'NO_BRANCH');
    const row = await tx.workCorrection.create({
      data: { tenantId: ctx.tenantId, employeeId: e.id, branchId, workRecordId: rec?.id ?? null, kind: d.kind, claimedStart: claimedStart ? toTs(claimedStart) : null, claimedEnd: claimedEnd ? toTs(claimedEnd) : null, prevStart: rec?.actualStart ?? null, prevEnd: rec?.actualEnd ?? null, reason: d.reason.trim(), requestedById: ctx.userId },
    });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: onBehalf ? 'work_correction.request_for' : 'work_correction.request', entity: 'work_correction', entityId: row.id, data: { employeeId: e.id, kind: d.kind } } });
    // Bildirim: şube yöneticileri (yönetici adına açılan talepte yalnız merkez)
    if (!onBehalf) await this.notifyManagers(tx, ctx.tenantId, branchId, `correction:${row.id}`, `${e.fullName}: mesai düzeltme talebi`, 'Şube yönetimi › Mesai talepleri bölümünden karar verin.', '/sube?b=mesai-talepleri', ctx.userId);
    await this.notifyCenter(tx, ctx.tenantId, e, `correction:${row.id}`, `${e.fullName}: mesai düzeltme talebi`, 'Personel › Mobil personel › Mesai talepleri.', '/personel/mobil?g=talepler');
    return { id: row.id, status: 'PENDING', statusLabel: CORRECTION_STATUS_LABEL.PENDING };
  }

  /**
   * 09.33 unutulan/yanlış mola: mesai kaydına bağlı mola düzeltme talebi. Mevcut düzeltme akışını kullanır (karar başka
   * yetkilide; önceki mola saatleri talepte saklı). breakId verilirse o mola düzeltilir, yoksa yeni mola eklenir.
   */
  private async requestBreakCorrection(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null; fullName: string }, d: { date: string; start?: string | null; end?: string | null; reason: string; breakId?: string | null }, rec: Awaited<ReturnType<MobileService['openRecord']>>, onBehalf: boolean) {
    let brk = d.breakId ? await tx.workBreak.findUnique({ where: { id: d.breakId } }) : null;
    if (d.breakId && (!brk || brk.employeeId !== e.id)) throw new NotFoundException({ message: 'Mola kaydı bulunamadı', code: 'NOT_FOUND' });
    if (!rec && brk) rec = await tx.workRecord.findUnique({ where: { id: brk.workRecordId } });
    if (!rec) rec = await this.openRecord(tx, e.id);
    if (!rec) throw new DomainError('Mola düzeltmesi için mesai kaydını seçin', 'NO_RECORD');
    if (brk && brk.workRecordId !== rec.id) throw new DomainError('Mola bu mesai kaydına ait değil', 'BREAK_RECORD');
    if (!d.start || !d.end) throw new DomainError('Mola başlangıç ve bitiş saatini girin', 'BREAK_TIMES_REQUIRED');
    const recStart = fromTs(rec.actualStart)!;
    // Mola tarihi: mesai başlangıç günü; saat mesai başlangıcından önceyse gece yarısından sonraki gündür
    const base = `${recStart.slice(11, 16)}` > d.start ? core.addDaysIso(recStart.slice(0, 10), 1) : recStart.slice(0, 10);
    const claim = core.normalizeBreakClaim(base, d.start, d.end);
    const bad = core.breakWithinRecord(claim, { start: recStart, end: fromTs(rec.actualEnd) }, this.localNow());
    if (bad) throw new DomainError(bad, 'BREAK_INVALID');
    if (await tx.workCorrection.findFirst({ where: { employeeId: e.id, status: 'PENDING', kind: 'BREAK', workRecordId: rec.id }, select: { id: true } })) throw new DomainError('Bu mesai için karar bekleyen bir mola talebi var', 'CORRECTION_PENDING', 409);
    const row = await tx.workCorrection.create({
      data: { tenantId: ctx.tenantId, employeeId: e.id, branchId: rec.branchId, workRecordId: rec.id, breakId: brk?.id ?? null, kind: 'BREAK', claimedStart: toTs(claim.start), claimedEnd: toTs(claim.end), prevStart: brk?.startedAt ?? null, prevEnd: brk?.endedAt ?? null, reason: d.reason.trim(), requestedById: ctx.userId },
    });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: onBehalf ? 'work_correction.request_for' : 'work_correction.request', entity: 'work_correction', entityId: row.id, data: { employeeId: e.id, kind: 'BREAK', breakId: brk?.id ?? null } } });
    if (!onBehalf) await this.notifyManagers(tx, ctx.tenantId, rec.branchId, `correction:${row.id}`, `${e.fullName}: mola düzeltme talebi`, 'Şube yönetimi › Mesai talepleri bölümünden karar verin.', '/sube?b=mesai-talepleri', ctx.userId);
    await this.notifyCenter(tx, ctx.tenantId, e, `correction:${row.id}`, `${e.fullName}: mola düzeltme talebi`, 'Personel › Mobil personel › Mesai talepleri.', '/personel/mobil?g=talepler');
    return { id: row.id, status: 'PENDING', statusLabel: CORRECTION_STATUS_LABEL.PENDING };
  }

  correctionView(c: Awaited<ReturnType<Tx['workCorrection']['findFirstOrThrow']>>, names: Map<string, string>) {
    return {
      id: c.id,
      employeeId: c.employeeId,
      employeeName: names.get(c.employeeId) ?? '—',
      branchId: c.branchId,
      kind: c.kind,
      kindLabel: CORRECTION_KIND_LABEL[c.kind],
      claimedStart: fromTs(c.claimedStart),
      claimedEnd: fromTs(c.claimedEnd),
      prevStart: fromTs(c.prevStart),
      prevEnd: fromTs(c.prevEnd),
      reason: c.reason,
      status: c.status,
      statusLabel: CORRECTION_STATUS_LABEL[c.status],
      requestedAt: c.requestedAt.toISOString(),
      byManager: c.requestedById !== null && names.has(`u:${c.requestedById}`),
      decidedAt: c.decidedAt?.toISOString() ?? null,
      decisionNote: c.decisionNote,
    };
  }

  /**
   * Karar. Onayda kayıt uygulanır (kaynak CORRECTION, önceki değer talepte saklı). Talep sahibi karar veremez; şube
   * yöneticisi kendi kaydına ve kendi açtığı talebe karar veremez (bunlar merkeze gider).
   */
  async decideCorrection(tx: Tx, ctx: AuthContext, id: string, approve: boolean, note: string | null, scopeBranchId: string | null) {
    const c = await tx.workCorrection.findUnique({ where: { id } });
    if (!c || (scopeBranchId && c.branchId !== scopeBranchId)) throw new NotFoundException({ message: 'Talep bulunamadı', code: 'NOT_FOUND' });
    if (c.requestedById === ctx.userId) throw new ForbiddenException({ message: 'Kendi talebinize karar veremezsiniz', code: 'SELF_APPROVAL' });
    const emp = await tx.employee.findUnique({ where: { id: c.employeeId }, select: { userId: true, fullName: true } });
    if (emp?.userId === ctx.userId) throw new ForbiddenException({ message: 'Kendi mesai kaydınıza karar veremezsiniz', code: 'SELF_APPROVAL' });
    if (scopeBranchId && isBranchManager(ctx)) {
      const requester = await tx.user.findUnique({ where: { id: c.requestedById }, select: { role: true, permissions: true } });
      if (requester && isBranchManager({ role: requester.role as AuthContext['role'], permissions: requester.permissions as AuthContext['permissions'] })) throw new ForbiddenException({ message: 'Yönetici tarafından açılan talebe merkez karar verir', code: 'CENTER_DECIDES' });
    }
    if (c.status !== 'PENDING') throw new DomainError('Bu talebe zaten karar verildi', 'CORRECTION_DECIDED', 409);
    const now = new Date();
    if (!approve) {
      await tx.workCorrection.update({ where: { id }, data: { status: 'REJECTED', decidedById: ctx.userId, decidedAt: now, decisionNote: note } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'work_correction.reject', entity: 'work_correction', entityId: id } });
      return { ok: true, status: 'REJECTED' };
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wr:${c.employeeId}`}))`;
    let recordId = c.workRecordId;
    if (c.kind === 'BREAK') return this.applyBreakCorrection(tx, ctx, c, note, now);
    try {
      if (recordId) {
        const r = await tx.workRecord.findUniqueOrThrow({ where: { id: recordId } });
        if (r.centerCheckedAt && ctx.role === 'BRANCH_STAFF') throw new DomainError('Merkez bu kaydı kontrol etti; karar merkezindir', 'RECORD_CHECKED', 409);
        const start = c.claimedStart ?? r.actualStart;
        const end = c.claimedEnd ?? r.actualEnd;
        await tx.workRecord.update({ where: { id: recordId }, data: { actualStart: start, actualEnd: end, status: end ? 'WORKED' : 'STARTED', managerConfirmedById: ctx.userId, managerConfirmedAt: now, centerCheckedById: null, centerCheckedAt: null } });
      } else {
        const start = c.claimedStart!;
        const r = await tx.workRecord.create({ data: { tenantId: ctx.tenantId, employeeId: c.employeeId, branchId: c.branchId, workDate: dateOf(fromTs(start)!.slice(0, 10)), status: c.claimedEnd ? 'WORKED' : 'STARTED', actualStart: start, actualEnd: c.claimedEnd, source: 'CORRECTION', reviewFlag: 'UNPLANNED', managerConfirmedById: ctx.userId, managerConfirmedAt: now, createdById: ctx.userId } });
        recordId = r.id;
      }
    } catch (err) {
      if (err instanceof Error && /wr_no_overlap|wr_open_overlap|exclusion|23P01|wr_one_open/.test(err.message)) throw new DomainError('Talep edilen saatler başka bir çalışma kaydıyla çakışıyor', 'RECORD_OVERLAP', 409);
      throw err;
    }
    await tx.workCorrection.update({ where: { id }, data: { status: 'APPROVED', decidedById: ctx.userId, decidedAt: now, decisionNote: note, resultRecordId: recordId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'work_correction.approve', entity: 'work_correction', entityId: id, data: { recordId, prevStart: fromTs(c.prevStart), prevEnd: fromTs(c.prevEnd), newStart: fromTs(c.claimedStart), newEnd: fromTs(c.claimedEnd) } } });
    return { ok: true, status: 'APPROVED', recordId };
  }

  /** Onaylanan mola düzeltmesi: mola eklenir veya düzeltilir (kaynak CORRECTION), mesaideki mola toplamı güncellenir. */
  private async applyBreakCorrection(tx: Tx, ctx: AuthContext, c: Awaited<ReturnType<Tx['workCorrection']['findFirstOrThrow']>>, note: string | null, now: Date) {
    const rec = await tx.workRecord.findUniqueOrThrow({ where: { id: c.workRecordId! } });
    if (rec.centerCheckedAt && ctx.role === 'BRANCH_STAFF') throw new DomainError('Merkez bu kaydı kontrol etti; karar merkezindir', 'RECORD_CHECKED', 409);
    const claim = { start: fromTs(c.claimedStart)!, end: fromTs(c.claimedEnd)! };
    const bad = core.breakWithinRecord(claim, { start: fromTs(rec.actualStart)!, end: fromTs(rec.actualEnd) }, this.localNow());
    if (bad) throw new DomainError(`Talep artık uygulanamıyor: ${bad}`, 'BREAK_INVALID', 409);
    let breakId = c.breakId;
    try {
      if (breakId) {
        await tx.workBreak.update({ where: { id: breakId }, data: { startedAt: c.claimedStart!, endedAt: c.claimedEnd!, source: 'CORRECTION', endedById: ctx.userId } });
      } else {
        const b = await tx.workBreak.create({ data: { tenantId: ctx.tenantId, workRecordId: rec.id, employeeId: c.employeeId, branchId: rec.branchId, startedAt: c.claimedStart!, endedAt: c.claimedEnd!, source: 'CORRECTION', createdById: ctx.userId, endedById: ctx.userId } });
        breakId = b.id;
      }
    } catch (err) {
      if (err instanceof Error && /wb_no_overlap|23P01|exclusion/.test(err.message)) throw new DomainError('Talep edilen mola saatleri başka bir molayla çakışıyor', 'BREAK_OVERLAP', 409);
      throw err;
    }
    const total = await this.syncBreakMinutes(tx, rec.id);
    await tx.workRecord.update({ where: { id: rec.id }, data: { managerConfirmedById: ctx.userId, managerConfirmedAt: now, centerCheckedById: null, centerCheckedAt: null } });
    await tx.workCorrection.update({ where: { id: c.id }, data: { status: 'APPROVED', decidedById: ctx.userId, decidedAt: now, decisionNote: note, resultRecordId: rec.id, breakId } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'work_correction.approve', entity: 'work_correction', entityId: c.id, data: { recordId: rec.id, breakId, kind: 'BREAK', prevStart: fromTs(c.prevStart), prevEnd: fromTs(c.prevEnd), newStart: fromTs(c.claimedStart), newEnd: fromTs(c.claimedEnd), recordBreakMinutes: total } } });
    return { ok: true, status: 'APPROVED', recordId: rec.id, breakId };
  }

  // ------------------------------------------------------------ bildirimler (mevcut bildirim merkezi)

  async notifyManagers(tx: Tx, tenantId: string, branchId: string, key: string, title: string, body: string, href: string, exceptUserId?: string) {
    const users = await tx.user.findMany({ where: { role: 'BRANCH_STAFF', status: 'ACTIVE', permissions: { has: 'branch_manager' } }, select: { id: true } });
    const scoped = await tx.userScope.findMany({ where: { userId: { in: users.map((u) => u.id) }, branchId }, select: { userId: true } });
    for (const u of new Set(scoped.map((s) => s.userId))) {
      if (u === exceptUserId) continue;
      await tx.notification.upsert({ where: { tenantId_userId_dedupKey: { tenantId, userId: u, dedupKey: key } }, create: { tenantId, userId: u, kind: 'STAFF', dedupKey: key, refKey: key, title, body, href }, update: {} });
    }
  }

  async notifyCenter(tx: Tx, tenantId: string, e: { businessId?: string | null; branchId: string | null }, key: string, title: string, body: string, href: string) {
    const admins = await tx.user.findMany({ where: { role: 'CENTER_ADMIN', status: 'ACTIVE' }, select: { id: true } });
    for (const a of admins) {
      const sc = await tx.userScope.findMany({ where: { userId: a.id }, select: { businessId: true, branchId: true } });
      const ok = !sc.length || sc.some((s) => (s.businessId && s.businessId === e.businessId) || (s.branchId && s.branchId === e.branchId));
      if (!ok) continue;
      await tx.notification.upsert({ where: { tenantId_userId_dedupKey: { tenantId, userId: a.id, dedupKey: key } }, create: { tenantId, userId: a.id, kind: 'STAFF', dedupKey: key, refKey: key, title, body, href }, update: {} });
    }
  }
}
