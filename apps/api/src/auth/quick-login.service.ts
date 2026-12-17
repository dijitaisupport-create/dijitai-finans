import { HttpException, HttpStatus, Inject, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { randomBytes, randomUUID, scrypt as _scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import * as core from '@dijitai-finans/core';
import { AppConfig, CONFIG } from '../config';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthService, DeviceRow, linkHash } from './auth.service';
import type { AuthContext } from './context';

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const PIN_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** PIN ve etkinleştirme kodu: scrypt + rastgele tuz. Kart belirteci olmadan tek başına giriş sağlamaz. */
export async function hashSecret(v: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(v, salt, 32, PIN_PARAMS);
  return `scrypt$${PIN_PARAMS.N}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifySecret(v: string, stored: string | null | undefined): Promise<boolean> {
  const [alg, n, saltB64, keyB64] = (stored ?? 'scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(32).toString('base64')).split('$');
  if (alg !== 'scrypt') return false;
  const key = Buffer.from(keyB64, 'base64');
  const test = await scrypt(v, Buffer.from(saltB64, 'base64'), key.length, { ...PIN_PARAMS, N: Number(n) });
  return !!stored && timingSafeEqual(key, test);
}

export const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;

/** Kart, etkinleştirme kodu ve eşleştirme belirteçleri */
export function newCardSecrets() {
  return { token: randomBytes(32).toString('base64url'), cardNo: core.cardNoFrom(randomBytes(6)), activationCode: core.activationCodeFrom(randomBytes(4)) };
}

type Fail = { status: number; code: string; message: string; reason: string; extra?: Record<string, unknown> };

interface Challenge {
  challenge: string;
  until: number;
  userId?: string;
}

/**
 * Paket 09.23 hızlı giriş: kişisel QR kart + kısa PIN (yalnız yetkili şube cihazında), şube cihazı eşleştirme ve
 * geçiş anahtarı (WebAuthn). Mevcut oturum, kapsam ve şube kurallarının üzerine kurulur; ikinci bir oturum sistemi yoktur.
 */
@Injectable()
export class QuickLoginService {
  private challenges = new Map<string, Challenge>();
  private hits = new Map<string, { n: number; until: number }>();

  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  enabled() {
    if (this.config.QUICK_LOGIN !== 'on') throw new ServiceUnavailableException({ message: 'Hızlı giriş kapalı. Kullanıcı adı ve parolayla giriş yapın.', code: 'QUICK_LOGIN_OFF' });
  }

  /** Cihaz veya IP başına dakikada en çok `max` deneme (bellekte; tek API süreci) */
  throttle(key: string, max = 20) {
    const now = Date.now();
    if (this.hits.size > 10000) for (const [k, v] of this.hits) if (v.until < now) this.hits.delete(k);
    const h = this.hits.get(key);
    const n = h && h.until > now ? h.n + 1 : 1;
    this.hits.set(key, { n, until: h && h.until > now ? h.until : now + 60_000 });
    if (n > max) throw new HttpException({ message: 'Çok fazla deneme. Bir dakika sonra tekrar deneyin.', code: 'RATE_LIMIT' }, HttpStatus.TOO_MANY_REQUESTS);
  }

  // ------------------------------------------------------------ yetkili şube cihazı

  async deviceStatus(secret: string | undefined) {
    const d = await this.auth.lookupDevice(secret);
    return d ? { trusted: true, branchName: d.branchName, label: d.label } : { trusted: false };
  }

  /** Eşleştirme: tek kullanımlık, 15 dk geçerli bağlantı. Başarılıysa cihaz çerezi döner (yalnız özeti saklanır). */
  async pair(token: string, platform: string | undefined): Promise<{ secret: string; branchName: string; label: string }> {
    this.enabled();
    if (!TOKEN_RE.test(token)) throw new UnauthorizedException({ message: 'Eşleştirme bağlantısı geçersiz veya süresi dolmuş. Merkezden yeni bağlantı isteyin.', code: 'PAIR_INVALID' });
    const rows = await this.db.client.$queryRaw<DeviceRow[]>`SELECT * FROM branch_device_pair_lookup(${linkHash(token)})`;
    const p = rows[0];
    if (!p || !p.valid) throw new UnauthorizedException({ message: 'Eşleştirme bağlantısı geçersiz, kullanılmış veya süresi dolmuş. Merkezden yeni bağlantı isteyin.', code: 'PAIR_INVALID' });
    const secret = randomBytes(32).toString('base64url');
    await this.db.tx({ tenantId: p.tenantId }, async (tx) => {
      const u = await tx.branchDevice.updateMany({ where: { id: p.id, secretHash: null, revokedAt: null, pairHash: linkHash(token) }, data: { secretHash: linkHash(secret), pairHash: null, pairExpiresAt: null, pairedAt: new Date(), lastSeenAt: new Date(), platform: platform?.slice(0, 40) ?? null } });
      if (!u.count) throw new UnauthorizedException({ message: 'Eşleştirme bağlantısı zaten kullanılmış', code: 'PAIR_INVALID' });
      await tx.auditLog.create({ data: { tenantId: p.tenantId, action: 'branch_device.paired', entity: 'branch_device', entityId: p.id, data: { branchId: p.branchId } } });
    });
    return { secret, branchName: p.branchName, label: p.label };
  }

  // ------------------------------------------------------------ kişisel kart

  private async requireDevice(secret: string | undefined): Promise<DeviceRow> {
    const d = await this.auth.lookupDevice(secret);
    if (!d) throw new UnauthorizedException({ message: 'Kartla giriş yalnız şubedeki yetkili cihazda yapılır. Kullanıcı adı ve parolayla ya da geçiş anahtarıyla giriş yapabilirsiniz.', code: 'DEVICE_REQUIRED' });
    return d;
  }

  private async cardId(token: string, device: DeviceRow): Promise<string | null> {
    if (!TOKEN_RE.test(token)) return null;
    const rows = await this.db.client.$queryRaw<{ id: string; tenantId: string }[]>`SELECT * FROM staff_card_lookup(${linkHash(token)})`;
    const c = rows[0];
    return c && c.tenantId === device.tenantId ? c.id : null;
  }

  /** Okutulan kart: yalnız ad (ilk ad + soyadın baş harfi), etkinleştirme gereksinimi ve kilit durumu */
  async cardPreview(token: string, deviceSecret: string | undefined) {
    this.enabled();
    const device = await this.requireDevice(deviceSecret);
    this.throttle(`card:${device.id}`, 30);
    const id = await this.cardId(token, device);
    if (!id) {
      await this.auth.recordLogin({ tenantId: device.tenantId, branchId: device.branchId, deviceId: device.id, method: 'CARD', result: 'FAIL', reason: 'CARD_UNKNOWN' });
      throw new UnauthorizedException({ message: 'Kart tanınmadı. Merkez yöneticisine başvurun.', code: 'CARD_INVALID' });
    }
    return this.db.tx({ tenantId: device.tenantId }, async (tx) => {
      const c = await tx.staffLoginCard.findUnique({ where: { id } });
      if (!c || c.status !== 'ACTIVE') throw new UnauthorizedException({ message: c?.status === 'LOST' ? 'Bu kart kayıp olarak bildirildi. Merkez yöneticisine başvurun.' : 'Bu kart artık geçerli değil. Merkez yöneticisine başvurun.', code: 'CARD_REVOKED' });
      const e = await tx.employee.findUnique({ where: { id: c.employeeId }, select: { fullName: true } });
      const locked = c.lockedUntil && c.lockedUntil > new Date() ? c.lockedUntil.toISOString() : null;
      return { name: shortName(e?.fullName ?? ''), branchName: device.branchName, needsActivation: !c.pinHash, lockedUntil: locked, cardNo: c.cardNo };
    });
  }

  /**
   * Kartla giriş. Sıra: cihaz → kart → kilit → kişi/hesap/şube kapsamı → PIN (veya ilk etkinleştirme) → vardiya politikası.
   * Başarısız denemeler işlem içinde sayılır ve hata dönmeden önce kaydedilir.
   */
  async cardLogin(input: { token: string; pin?: string; activationCode?: string; newPin?: string; durationMs?: number }, deviceSecret: string | undefined) {
    this.enabled();
    const device = await this.requireDevice(deviceSecret);
    this.throttle(`card:${device.id}`, 30);
    const id = await this.cardId(input.token, device);
    const base = { tenantId: device.tenantId, branchId: device.branchId, deviceId: device.id, method: 'CARD' as const };
    if (!id) {
      await this.auth.recordLogin({ ...base, result: 'FAIL', reason: 'CARD_UNKNOWN' });
      throw new UnauthorizedException({ message: 'Kart tanınmadı. Merkez yöneticisine başvurun.', code: 'CARD_INVALID' });
    }
    const out = await this.db.tx({ tenantId: device.tenantId }, async (tx): Promise<{ fail: Fail; userId?: string; employeeId?: string } | { ok: { userId: string; employeeId: string; scopeVersion: number; withinShift: boolean | null; shift: { start: string; end: string } | null; name: string } }> => {
      await tx.$queryRaw`SELECT id FROM staff_login_card WHERE id = ${id}::uuid FOR UPDATE`;
      const c = await tx.staffLoginCard.findUnique({ where: { id } });
      if (!c) return { fail: { status: 401, code: 'CARD_INVALID', message: 'Kart tanınmadı', reason: 'CARD_UNKNOWN' } };
      const who = { userId: c.userId, employeeId: c.employeeId };
      if (c.status !== 'ACTIVE') return { ...who, fail: { status: 401, code: 'CARD_REVOKED', message: c.status === 'LOST' ? 'Bu kart kayıp olarak bildirildi. Merkez yöneticisine başvurun.' : 'Bu kart artık geçerli değil. Merkez yöneticisine başvurun.', reason: c.status === 'LOST' ? 'CARD_LOST' : 'CARD_REVOKED' } };
      if (c.lockedUntil && c.lockedUntil > new Date()) return { ...who, fail: { status: 423, code: 'CARD_LOCKED', message: `Çok fazla hatalı PIN. Kart ${fmtTime(c.lockedUntil, this.config.APP_TIMEZONE)} saatine kadar kilitli. Merkez yöneticisi kilidi açabilir.`, reason: 'CARD_LOCKED', extra: { lockedUntil: c.lockedUntil.toISOString() } } };
      const emp = await tx.employee.findUnique({ where: { id: c.employeeId }, select: { id: true, fullName: true, active: true, endDate: true, userId: true } });
      const today = core.todayInTz(this.config.APP_TIMEZONE);
      if (!emp || !emp.active || (emp.endDate && fmtDate(emp.endDate)! < today) || emp.userId !== c.userId) return { ...who, fail: { status: 401, code: 'EMPLOYEE_INACTIVE', message: 'Personel kaydı etkin değil. Merkez yöneticisine başvurun.', reason: 'EMPLOYEE_INACTIVE' } };
      const u = await tx.user.findUnique({ where: { id: c.userId }, include: { scopes: true } });
      if (!u || u.status !== 'ACTIVE') return { ...who, fail: { status: 401, code: 'ACCOUNT_DISABLED', message: 'Hesap kapalı. Merkez yöneticisine başvurun.', reason: 'ACCOUNT_DISABLED' } };
      if (u.role !== 'BRANCH_STAFF') return { ...who, fail: { status: 401, code: 'CARD_ROLE', message: 'Kartla giriş yalnız şube personeli içindir', reason: 'CARD_ROLE' } };
      if (!u.scopes.some((s) => s.branchId === device.branchId)) return { ...who, fail: { status: 403, code: 'BRANCH_NOT_ALLOWED', message: `Bu cihaz ${device.branchName} şubesine ait. Bu şubede çalışma yetkiniz yok.`, reason: 'BRANCH_NOT_ALLOWED' } };

      // PIN veya ilk etkinleştirme
      let good = false;
      if (!c.pinHash) {
        if (!input.activationCode || !input.newPin) return { ...who, fail: { status: 422, code: 'ACTIVATION_REQUIRED', message: 'Kartı ilk kez kullanıyorsunuz: etkinleştirme kodunu ve yeni PIN’inizi girin.', reason: 'ACTIVATION_REQUIRED' } };
        const problem = core.pinProblem(input.newPin);
        if (problem) return { ...who, fail: { status: 422, code: 'PIN_WEAK', message: problem, reason: 'PIN_WEAK' } };
        const expired = !c.activationExpiresAt || c.activationExpiresAt < new Date();
        good = !expired && (await verifySecret(input.activationCode, c.activationHash));
        if (expired && (await verifySecret(input.activationCode, c.activationHash))) return { ...who, fail: { status: 401, code: 'ACTIVATION_EXPIRED', message: 'Etkinleştirme kodunun süresi doldu. Merkez yöneticisinden yeni kod isteyin.', reason: 'ACTIVATION_EXPIRED' } };
        if (good) await tx.staffLoginCard.update({ where: { id }, data: { pinHash: await hashSecret(input.newPin), pinSetAt: new Date(), activationHash: null, activationExpiresAt: null } });
      } else {
        if (!input.pin) return { ...who, fail: { status: 422, code: 'PIN_REQUIRED', message: 'PIN girin', reason: 'PIN_REQUIRED' } };
        good = await verifySecret(input.pin, c.pinHash);
      }
      if (!good) {
        const failed = c.failedCount + 1;
        const lockMin = core.cardLockMinutes(failed);
        const lockedUntil = lockMin ? new Date(Date.now() + lockMin * 60_000) : null;
        await tx.staffLoginCard.update({ where: { id }, data: { failedCount: failed, ...(lockedUntil ? { lockedUntil, lockCount: { increment: 1 } } : {}) } });
        if (lockedUntil) return { ...who, fail: { status: 423, code: 'CARD_LOCKED', message: `Çok fazla hatalı deneme. Kart ${lockMin} dakika kilitlendi. Merkez yöneticisi kilidi açabilir.`, reason: 'CARD_LOCKED_NOW', extra: { lockedUntil: lockedUntil.toISOString() } } };
        const left = core.attemptsLeft(failed);
        return { ...who, fail: { status: 401, code: c.pinHash ? 'PIN_WRONG' : 'ACTIVATION_WRONG', message: `${c.pinHash ? 'PIN' : 'Etkinleştirme kodu'} hatalı. Kalan deneme: ${left}.`, reason: c.pinHash ? 'PIN_WRONG' : 'ACTIVATION_WRONG', extra: { attemptsLeft: left } } };
      }

      // Vardiya penceresi (yalnız yayımlanmış program, bu şube)
      const shift = await this.shiftNow(tx, emp.id, device.branchId, today);
      const setting = await tx.branchSetting.findUnique({ where: { tenantId_branchId: { tenantId: device.tenantId, branchId: device.branchId } }, select: { cardShiftOnly: true } });
      if (setting?.cardShiftOnly && !shift.current) {
        // PIN doğruydu: hata sayacı artmaz
        return { ...who, fail: { status: 403, code: 'SHIFT_REQUIRED', message: shift.next ? `Kartla giriş vardiya saatinizde açılır (bugün ${shift.next.start.slice(11)}–${shift.next.end.slice(11)}; 60 dk önce başlar). Gerekirse kullanıcı adı ve parolayla giriş yapın.` : 'Bu şubede kartla giriş yalnız vardiya saatinde açılır ve şu an yayımlanmış vardiyanız yok. Gerekirse kullanıcı adı ve parolayla giriş yapın.', reason: 'SHIFT_REQUIRED' } };
      }
      await tx.staffLoginCard.update({ where: { id }, data: { failedCount: 0, lockedUntil: null, lastUsedAt: new Date(), useCount: { increment: 1 } } });
      await tx.branchDevice.update({ where: { id: device.id }, data: { lastSeenAt: new Date() } });
      return { ok: { userId: u.id, employeeId: emp.id, scopeVersion: u.scopeVersion, withinShift: shift.anyToday ? !!shift.current : null, shift: shift.current ? { start: shift.current.start.slice(11), end: shift.current.end.slice(11) } : null, name: shortName(emp.fullName) } };
    });
    if ('fail' in out) {
      await this.auth.recordLogin({ ...base, userId: out.userId, employeeId: out.employeeId, cardId: id, result: 'FAIL', reason: out.fail.reason });
      throw new HttpException({ message: out.fail.message, code: out.fail.code, details: out.fail.extra }, out.fail.status);
    }
    const ok = out.ok;
    const ctx = await this.auth.loadContext(device.tenantId, ok.userId, ok.scopeVersion, device.branchId, device.id, id, 'c');
    await this.auth.recordLogin({ ...base, userId: ok.userId, employeeId: ok.employeeId, cardId: id, result: 'OK', withinShift: ok.withinShift, durationMs: input.durationMs });
    const token = this.auth.issue(device.tenantId, ok.userId, ok.scopeVersion, device.branchId, { dv: device.id, cd: id, m: 'c', hours: this.config.CARD_SESSION_HOURS });
    return { token, ctx, shift: ok.shift, greeting: ok.name };
  }

  /** Bugünün (ve dünden taşan) yayımlanmış çalışma vardiyaları; şu anki pencere ve sıradaki */
  async shiftNow(tx: Tx, employeeId: string, branchId: string, today: string) {
    const rows = await tx.workShift.findMany({ where: { employeeId, branchId, kind: 'WORK', workDate: { gte: dateOf(core.addDaysIso(today, -1)), lte: dateOf(today) } }, orderBy: { startsAt: 'asc' } });
    const pub = new Set((await tx.scheduleWeek.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.weekId))] }, status: 'PUBLISHED' }, select: { id: true } })).map((w) => w.id));
    const list = rows.filter((r) => pub.has(r.weekId) && r.startsAt && r.endsAt).map((r) => ({ startsAt: r.startsAt!.toISOString().slice(0, 16), endsAt: r.endsAt!.toISOString().slice(0, 16), day: fmtDate(r.workDate)! }));
    const now = core.localNowIso(this.config.APP_TIMEZONE);
    const cur = core.withinShiftWindow(list, now);
    const todays = list.filter((r) => r.day === today || r.endsAt.slice(0, 10) === today);
    const next = todays.find((r) => r.startsAt > now) ?? null;
    return { current: cur ? { start: cur.startsAt, end: cur.endsAt } : null, next: next ? { start: next.startsAt, end: next.endsAt } : null, anyToday: todays.length > 0 };
  }

  /** Oturumdaki şube personeli kendi kartının PIN'ini değiştirir (mevcut PIN gerekir) */
  async changePin(ctx: AuthContext, currentPin: string, newPin: string) {
    const problem = core.pinProblem(newPin);
    if (problem) throw new DomainError(problem, 'PIN_WEAK');
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.staffLoginCard.findFirst({ where: { userId: ctx.userId, status: 'ACTIVE' } });
      if (!c || !c.pinHash) throw new DomainError('Etkin bir giriş kartınız veya PIN’iniz yok', 'NO_CARD', 404);
      if (c.lockedUntil && c.lockedUntil > new Date()) throw new DomainError('Kart kilitli. Merkez yöneticisine başvurun.', 'CARD_LOCKED', 423);
      if (!(await verifySecret(currentPin, c.pinHash))) {
        const failed = c.failedCount + 1;
        const lockMin = core.cardLockMinutes(failed);
        await tx.staffLoginCard.update({ where: { id: c.id }, data: { failedCount: failed, ...(lockMin ? { lockedUntil: new Date(Date.now() + lockMin * 60_000), lockCount: { increment: 1 } } : {}) } });
        return { ok: false as const, left: core.attemptsLeft(failed) };
      }
      if (await verifySecret(newPin, c.pinHash)) throw new DomainError('Yeni PIN eskisiyle aynı olamaz', 'PIN_SAME');
      await tx.staffLoginCard.update({ where: { id: c.id }, data: { pinHash: await hashSecret(newPin), pinSetAt: new Date(), failedCount: 0 } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.pin_changed', entity: 'staff_login_card', entityId: c.id } });
      return { ok: true as const };
    }).then((r) => {
      if (!r.ok) throw new DomainError(`Mevcut PIN hatalı. Kalan deneme: ${r.left}.`, 'PIN_WRONG', 401);
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ geçiş anahtarı (WebAuthn)

  private rp() {
    const origin = this.config.WEBAUTHN_ORIGIN ?? this.config.PUBLIC_URL ?? (this.config.NODE_ENV === 'production' ? null : 'http://localhost:3000');
    if (!origin) throw new ServiceUnavailableException({ message: 'Geçiş anahtarı için sunucu adresi tanımlı değil', code: 'PASSKEY_NOT_CONFIGURED' });
    const url = new URL(origin);
    return { origin: url.origin, rpID: this.config.WEBAUTHN_RP_ID ?? url.hostname };
  }

  private putChallenge(c: Challenge): string {
    const now = Date.now();
    if (this.challenges.size > 5000) for (const [k, v] of this.challenges) if (v.until < now) this.challenges.delete(k);
    if (this.challenges.size > 5000) throw new HttpException({ message: 'Sunucu yoğun. Biraz sonra tekrar deneyin.', code: 'RATE_LIMIT' }, HttpStatus.TOO_MANY_REQUESTS);
    const id = randomUUID();
    this.challenges.set(id, c);
    return id;
  }

  /** Meydan okuma tek kullanımlıktır */
  private takeChallenge(id: string | undefined, userId?: string): string {
    const c = id ? this.challenges.get(id) : undefined;
    if (id) this.challenges.delete(id);
    if (!c || c.until < Date.now() || (userId && c.userId !== userId)) throw new UnauthorizedException({ message: 'Geçiş anahtarı isteğinin süresi doldu. Tekrar deneyin.', code: 'PASSKEY_CHALLENGE' });
    return c.challenge;
  }

  async registrationOptions(ctx: AuthContext) {
    this.enabled();
    // Ortak şube cihazına kişisel geçiş anahtarı eklenmez (bir sonraki kişi o anahtarla giremesin)
    if (ctx.deviceId) throw new DomainError('Ortak şube cihazına geçiş anahtarı eklenmez. Kendi telefonunuzdan ekleyin.', 'SHARED_DEVICE', 403);
    const rp = this.rp();
    const existing = await this.db.tx(ctx, (tx) => tx.passkeyCredential.findMany({ where: { userId: ctx.userId, revokedAt: null }, select: { credentialId: true, transports: true } }));
    if (existing.length >= 10) throw new DomainError('En çok 10 geçiş anahtarı tanımlanabilir. Kullanmadığınızı kaldırın.', 'PASSKEY_LIMIT');
    const options = await generateRegistrationOptions({
      rpName: 'Dijitai Finans',
      rpID: rp.rpID,
      userID: new TextEncoder().encode(ctx.userId),
      userName: ctx.name,
      userDisplayName: ctx.name,
      attestationType: 'none',
      excludeCredentials: existing.map((e) => ({ id: e.credentialId, transports: e.transports as AuthenticatorTransport[] })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      timeout: 120_000,
    });
    const id = this.putChallenge({ challenge: options.challenge, until: Date.now() + 5 * 60_000, userId: ctx.userId });
    return { options, challengeId: id };
  }

  async register(ctx: AuthContext, challengeId: string, response: RegistrationResponseJSON, label: string) {
    this.enabled();
    const rp = this.rp();
    const expectedChallenge = this.takeChallenge(challengeId, ctx.userId);
    let v;
    try {
      v = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: true });
    } catch {
      throw new DomainError('Geçiş anahtarı doğrulanamadı. Tekrar deneyin.', 'PASSKEY_INVALID', 400);
    }
    if (!v.verified || !v.registrationInfo) throw new DomainError('Geçiş anahtarı doğrulanamadı. Tekrar deneyin.', 'PASSKEY_INVALID', 400);
    const info = v.registrationInfo;
    return this.db.tx(ctx, async (tx) => {
      const p = await tx.passkeyCredential.create({
        data: { tenantId: ctx.tenantId, userId: ctx.userId, credentialId: info.credential.id, publicKey: Buffer.from(info.credential.publicKey), counter: BigInt(info.credential.counter), transports: (response.response.transports ?? []).slice(0, 8), deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp, label },
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'passkey.register', entity: 'passkey_credential', entityId: p.id, data: { label } } });
      return { id: p.id, label: p.label };
    });
  }

  async authenticationOptions() {
    this.enabled();
    const rp = this.rp();
    const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required', timeout: 120_000 });
    return { options, challengeId: this.putChallenge({ challenge: options.challenge, until: Date.now() + 5 * 60_000 }) };
  }

  async passkeyLogin(challengeId: string | undefined, response: AuthenticationResponseJSON, deviceSecret: string | undefined, durationMs?: number) {
    this.enabled();
    const rp = this.rp();
    const expectedChallenge = this.takeChallenge(challengeId);
    const credId = typeof response?.id === 'string' && response.id.length <= 1024 ? response.id : '';
    const rows = credId ? await this.db.client.$queryRaw<{ id: string; tenantId: string; userId: string }[]>`SELECT * FROM passkey_lookup(${credId})` : [];
    const hit = rows[0];
    if (!hit) throw new UnauthorizedException({ message: 'Bu geçiş anahtarı tanınmadı veya kaldırıldı. Kullanıcı adı ve parolayla giriş yapın.', code: 'PASSKEY_UNKNOWN' });
    const verified = await this.db.tx({ tenantId: hit.tenantId, userId: hit.userId }, async (tx) => {
      const p = await tx.passkeyCredential.findUnique({ where: { id: hit.id } });
      if (!p || p.revokedAt) return false;
      try {
        const v = await verifyAuthenticationResponse({
          response,
          expectedChallenge,
          expectedOrigin: rp.origin,
          expectedRPID: rp.rpID,
          requireUserVerification: true,
          credential: { id: p.credentialId, publicKey: new Uint8Array(p.publicKey), counter: Number(p.counter), transports: p.transports as AuthenticatorTransport[] },
        });
        if (!v.verified) return false;
        await tx.passkeyCredential.update({ where: { id: p.id }, data: { counter: BigInt(v.authenticationInfo.newCounter), lastUsedAt: new Date() } });
        return true;
      } catch {
        return false;
      }
    });
    if (!verified) {
      await this.auth.recordLogin({ tenantId: hit.tenantId, userId: hit.userId, method: 'PASSKEY', result: 'FAIL', reason: 'PASSKEY_INVALID' });
      throw new UnauthorizedException({ message: 'Geçiş anahtarı doğrulanamadı. Tekrar deneyin.', code: 'PASSKEY_INVALID' });
    }
    const u = await this.auth.userForSession(hit.tenantId, hit.userId);
    if (!u || u.status !== 'ACTIVE') {
      await this.auth.recordLogin({ tenantId: hit.tenantId, userId: hit.userId, method: 'PASSKEY', result: 'FAIL', reason: 'ACCOUNT_DISABLED' });
      throw new UnauthorizedException({ message: 'Hesap kapalı. Merkez yöneticisine başvurun.', code: 'ACCOUNT_DISABLED' });
    }
    let br: string | undefined;
    let dv: string | undefined;
    if (u.role === 'BRANCH_STAFF') {
      const device = await this.auth.lookupDevice(deviceSecret);
      try {
        const r = await this.auth.branchForLogin(u.tenantId, u.id, undefined, device);
        br = r.branchId;
        dv = r.deviceId;
      } catch (e) {
        await this.auth.recordLogin({ tenantId: u.tenantId, userId: u.id, method: 'PASSKEY', result: 'FAIL', reason: 'QR_REQUIRED', deviceId: device?.id ?? null, branchId: device?.branchId ?? null });
        throw e;
      }
    }
    const ctx = await this.auth.loadContext(u.tenantId, u.id, u.scopeVersion, br, dv, undefined, 'k');
    await this.auth.recordLogin({ tenantId: u.tenantId, userId: u.id, branchId: br ?? null, deviceId: dv ?? null, method: 'PASSKEY', result: 'OK', durationMs });
    return { token: this.auth.issue(u.tenantId, u.id, u.scopeVersion, br, { ...(dv ? { dv } : {}), m: 'k' }), ctx };
  }

  async listPasskeys(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) =>
      (await tx.passkeyCredential.findMany({ where: { userId: ctx.userId, revokedAt: null }, orderBy: { createdAt: 'asc' } })).map((p) => ({ id: p.id, label: p.label, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null, synced: p.backedUp })),
    );
  }

  async removePasskey(ctx: AuthContext, id: string) {
    return this.db.tx(ctx, async (tx) => {
      const p = await tx.passkeyCredential.findUnique({ where: { id } });
      if (!p || p.userId !== ctx.userId || p.revokedAt) throw new DomainError('Geçiş anahtarı bulunamadı', 'NOT_FOUND', 404);
      await tx.passkeyCredential.update({ where: { id }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'passkey.remove', entity: 'passkey_credential', entityId: id } });
      return { ok: true };
    });
  }
}

/** "Ayşe Yılmaz" → "Ayşe Y." (okutma ekranında tam ad gösterilmez) */
export function shortName(full: string): string {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts[0]} ${parts[parts.length - 1][0].toLocaleUpperCase('tr-TR')}.`;
}

function fmtTime(d: Date, tz: string) {
  return new Intl.DateTimeFormat('tr-TR', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(d);
}
