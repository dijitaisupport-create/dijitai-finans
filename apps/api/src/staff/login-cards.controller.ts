import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { isoDate, uuid } from '../common/validate';
import { Auth, Roles } from '../auth/decorators';
import { AuthContext, hasPermission, inScope } from '../auth/context';
import { endSessionsTx, linkHash, loginEventData } from '../auth/auth.service';
import { ACTIVATION_DAYS, hashSecret, newCardSecrets, shortName } from '../auth/quick-login.service';
import { AppConfig, CONFIG } from '../config';
import { businessOfBranch } from '../branchops/common';
import { NfcService } from '../shipments/nfc.service';

const IssueDto = z.object({ employeeIds: z.array(uuid).min(1, 'En az bir personel seçin').max(100) }).strict();
const RevokeDto = z.object({ reason: z.enum(['LOST', 'MANUAL']), note: z.string().trim().max(300).optional() }).strict();
const DeviceDto = z.object({ branchId: uuid, label: z.string().trim().min(2, 'Cihaz adı en az 2 karakter').max(60) }).strict();
const BranchQuickDto = z
  .object({
    quickLoginEnabled: z.boolean(),
    cardShiftOnly: z.boolean(),
    terminalLockMinutes: z.number().int().min(1, 'Kilit süresi en az 1 dakika').max(30, 'Kilit süresi en çok 30 dakika'),
    terminalCloseMinutes: z.number().int().min(5, 'Kapanış süresi en az 5 dakika').max(240, 'Kapanış süresi en çok 240 dakika'),
  })
  .strict()
  .refine((d) => d.terminalCloseMinutes > d.terminalLockMinutes, { message: 'Oturum kapanış süresi kilit süresinden uzun olmalı', path: ['terminalCloseMinutes'] });
const MovesQ = z.object({
  period: z.enum(['today', 'week', 'month', 'custom']).default('today'),
  from: isoDate.optional(),
  to: isoDate.optional(),
  businessId: uuid.optional(),
  branchId: uuid.optional(),
  employeeId: uuid.optional(),
  cardId: uuid.optional(),
  deviceId: uuid.optional(),
  method: z.enum(['CARD', 'PASSKEY', 'PASSWORD']).optional(),
  result: z.enum(['OK', 'FAIL']).optional(),
});

const PAIR_MINUTES = 15;

export const REASON_LABEL: Record<string, string> = {
  PASSWORD_WRONG: 'Parola hatalı',
  PASSWORD_LOCKED: 'Çok fazla hatalı parola (geçici kilit)',
  PIN_WRONG: 'PIN hatalı',
  RESUME_PIN_WRONG: 'Kilit açmada PIN hatalı',
  PIN_CHANGE_WRONG: 'PIN değiştirmede mevcut PIN hatalı',
  ACTIVATION_WRONG: 'Etkinleştirme kodu hatalı',
  ACTIVATION_EXPIRED: 'Etkinleştirme süresi dolmuş kart',
  CARD_UNKNOWN: 'Tanınmayan kart',
  OTHER_TENANT: 'Başka müşterinin kartı',
  CARD_REVOKED: 'İptal edilmiş kart',
  CARD_SUSPENDED: 'Askıdaki kart',
  CARD_ROLE: 'Kart şube personeline ait değil',
  EMPLOYEE_INACTIVE: 'Personel kaydı etkin değil',
  ACCOUNT_DISABLED: 'Hesap kapalı',
  BRANCH_NOT_ALLOWED: 'Başka şubenin cihazı veya kapsam dışı',
  BRANCH_REQUIRED: 'Şube seçilemedi',
  SHIFT_REQUIRED: 'Vardiya dışında kartla giriş',
  PASSKEY_INVALID: 'Geçiş anahtarı doğrulanamadı',
  STEP_UP_FAILED: 'Yönetici doğrulaması başarısız',
  CANCELLED: 'Vazgeçildi',
  EXPIRED: 'Süresi doldu',
  RESCANNED: 'Kart yeniden okutuldu',
  CARD_FAIL_LIMIT: 'Kart deneme sınırına ulaştı',
  DEVICE_FAIL_LIMIT: 'Cihaz deneme sınırına ulaştı',
  IDLE: 'Hareketsizlik',
  MANUAL: 'Elle',
  LOGOUT: 'Çıkış',
  FAIL_LIMIT: 'Deneme sınırı',
  DEVICE_REVOKED: 'Cihaz yetkisi kaldırıldı',
  PIN_RESET: 'PIN sıfırlandı',
  ADMIN_END: 'Yönetici kapattı',
  CARD_REPEATED_LOCK: 'Kartta tekrarlanan kilit',
  DEVICE_REPEATED_LOCK: 'Cihazda tekrarlanan kilit',
  CARD_ISSUE: 'Kart üretildi',
  CARD_RENEW: 'Kart yenilendi',
  PASS_ASSIGN: 'Dijitai Pass atandı',
  PASS_RETURN: 'Dijitai Pass teslim alındı',
  CARD_SUSPEND: 'Kart askıya alındı',
  CARD_RESUME: 'Kart yeniden etkinleştirildi',
  CARD_REVOKE: 'Kart iptal edildi',
  CARD_REVOKE_LOST: 'Kart kayıp olarak iptal edildi',
  CARD_REVOKE_LEFT: 'Personel ayrıldı, kart iptal',
  CARD_PIN_RESET: 'PIN sıfırlama başlatıldı',
  CARD_UNLOCK: 'Kart kilidi açıldı',
  SESSIONS_END: 'Oturumlar kapatıldı',
  DEVICE_CREATE: 'Cihaz eklendi',
  DEVICE_REPAIR: 'Cihaz yeniden eşleştirme',
  DEVICE_REVOKE: 'Cihaz yetkisi kaldırıldı',
  DEVICE_UNLOCK: 'Cihaz kilidi açıldı',
  BRANCH_SETTING: 'Şube hızlı giriş ayarı',
};
const REVOKE_LABEL: Record<string, string> = { LOST: 'Kayıp', REPLACED: 'Yenilendi', LEFT: 'Personel ayrıldı', MANUAL: 'Elle iptal', RETURNED: 'Kart teslim alındı' };
const PASS_STATUS_LABEL: Record<string, string> = { IN_STOCK: 'Boşta', ASSIGNED: 'Kişide', LOST: 'Kayıp', RETIRED: 'Kullanım dışı' };

export const KIND_LABEL: Record<string, string> = {
  SCAN_ACCEPTED: 'Uygulamada okutma',
  SCAN_REJECTED: 'Reddedilen kart',
  VERIFY_FAIL: 'Başarısız doğrulama',
  LOGIN_OK: 'Başarılı giriş',
  LOGIN_FAIL: 'Başarısız giriş',
  ABANDONED: 'Yarım kalan',
  LOCKED: 'Deneme sınırı',
  SCREEN_LOCK: 'Ekran kilidi',
  RESUME: 'Kilit açıldı',
  STEP_UP: 'Yönetici doğrulaması',
  LOGOUT: 'Çıkış',
  SESSION_END: 'Oturum kapandı',
  ADMIN: 'Yetkili işlemi',
  ALERT: 'Uyarı',
};
const METHOD_LABEL: Record<string, string> = { CARD: 'Kart + PIN', PASSKEY: 'Geçiş anahtarı', PASSWORD: 'Parola' };

/**
 * Paket 09.23 merkez › Hızlı giriş: kişisel giriş kartları (üretme, yazdırma için tek seferlik kart içeriği, askıya
 * alma, iptal, yenileme, PIN sıfırlama, kilit açma, oturumları kapatma), yetkili şube cihazları, şube ayarları ve giriş
 * hareketleri. Yalnız kullanıcı yönetimi izinli merkez yöneticisi. Kart içeriği, etkinleştirme kodu ve eşleştirme
 * bağlantısı yalnız üretildiği yanıtta bir kez döner; PIN hiçbir yanıtta yoktur.
 */
@Controller()
@Roles('CENTER_ADMIN')
export class LoginCardsController {
  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly nfc: NfcService,
  ) {}

  private manage(ctx: AuthContext) {
    if (!hasPermission(ctx, 'manage_users')) throw new ForbiddenException({ message: 'Hızlı giriş yönetimi kullanıcı yönetimi izni gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'manage_users' } });
  }

  private today() {
    return core.todayInTz(this.config.APP_TIMEZONE);
  }

  private async branchesInScope(tx: Tx, ctx: AuthContext) {
    const out: { id: string; name: string; businessId: string }[] = [];
    for (const b of await tx.branch.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } })) {
      const biz = await businessOfBranch(tx, b.id, this.today());
      if (biz && inScope(ctx.scope, biz, b.id)) out.push({ ...b, businessId: biz });
    }
    return out;
  }

  private async ownBranch(tx: Tx, ctx: AuthContext, branchId: string) {
    const b = await tx.branch.findUnique({ where: { id: branchId } });
    const biz = b ? await businessOfBranch(tx, b.id, this.today()) : null;
    if (!b || !biz || !inScope(ctx.scope, biz, b.id)) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
    return b;
  }

  private async ownCard(tx: Tx, ctx: AuthContext, id: string) {
    const c = await tx.staffLoginCard.findUnique({ where: { id } });
    const e = c ? await tx.employee.findUnique({ where: { id: c.employeeId } }) : null;
    if (!c || !e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Kart bulunamadı', code: 'NOT_FOUND' });
    return { card: c, employee: e };
  }

  private async ownDevice(tx: Tx, ctx: AuthContext, id: string) {
    const dev = await tx.branchDevice.findUnique({ where: { id } });
    if (!dev) throw new NotFoundException({ message: 'Cihaz bulunamadı', code: 'NOT_FOUND' });
    const b = await this.ownBranch(tx, ctx, dev.branchId);
    return { dev, branch: b };
  }

  private url(path: string) {
    return `${this.config.PUBLIC_URL ?? ''}${path}`;
  }

  private admin(tx: Tx, ctx: AuthContext, reason: string, x: { cardId?: string | null; userId?: string | null; employeeId?: string | null; deviceId?: string | null; branchId?: string | null } = {}) {
    return tx.loginEvent.create({ data: loginEventData({ tenantId: ctx.tenantId, kind: 'ADMIN', reason, actorId: ctx.userId, ...x }) });
  }

  private cardView(c: { id: string; cardNo: string; status: string; pinHash: string | null; activationExpiresAt: Date | null; lockedUntil: Date | null; lastUsedAt: Date | null; useCount: number; createdAt: Date; revokedAt: Date | null; revokeReason: string | null; suspendedAt: Date | null }) {
    const now = new Date();
    const state = core.cardState(c, now);
    return {
      id: c.id,
      card: core.maskCardNo(c.cardNo),
      state,
      stateLabel: core.CARD_STATE_LABEL[state],
      activationExpiresAt: state === 'AWAITING_ACTIVATION' ? (c.activationExpiresAt?.toISOString() ?? null) : null,
      lockedUntil: c.lockedUntil && c.lockedUntil > now ? c.lockedUntil.toISOString() : null,
      lastUsedAt: c.lastUsedAt?.toISOString() ?? null,
      useCount: c.useCount,
      issuedAt: c.createdAt.toISOString(),
      suspendedAt: c.suspendedAt?.toISOString() ?? null,
      revokedAt: c.revokedAt?.toISOString() ?? null,
      revokeReason: c.revokeReason,
    };
  }

  /** Kart üretilebilir mi? Yalnız etkin bir şube personeli giriş hesabına bağlı, etkin personel */
  private eligibility(e: { active: boolean; userId: string | null; branchId: string | null }, u: { role: string; status: string } | undefined | null) {
    if (!e.active) return 'EMPLOYEE_INACTIVE' as const;
    if (!e.userId || !u) return 'NEEDS_ACCOUNT' as const;
    if (u.role !== 'BRANCH_STAFF') return 'NOT_BRANCH_STAFF' as const;
    if (u.status !== 'ACTIVE') return 'ACCOUNT_DISABLED' as const;
    return 'OK' as const;
  }

  // ------------------------------------------------------------ kartlar

  /** Kart listesi: kapsamdaki etkin personel, hesap durumu ve kart durumu. Kart içeriği veya PIN hiçbir zaman dönmez. */
  @Get('giris-kartlari')
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const branches = await this.branchesInScope(tx, ctx);
      const brName = new Map(branches.map((b) => [b.id, b.name]));
      const emps = (await tx.employee.findMany({ where: { active: true }, select: { id: true, fullName: true, businessId: true, branchId: true, jobRoleId: true, userId: true, active: true }, orderBy: { fullName: 'asc' } })).filter((e) => inScope(ctx.scope, e.businessId, e.branchId));
      const roles = new Map((await tx.jobRole.findMany({ select: { id: true, name: true } })).map((r) => [r.id, r.name]));
      const users = new Map((await tx.user.findMany({ where: { id: { in: emps.map((e) => e.userId).filter(Boolean) as string[] } }, select: { id: true, role: true, status: true } })).map((u) => [u.id, u]));
      const cards = await tx.staffLoginCard.findMany({ where: { employeeId: { in: emps.map((e) => e.id) } }, orderBy: { createdAt: 'desc' } });
      const people = emps.map((e) => {
        const u = e.userId ? users.get(e.userId) : undefined;
        const mine = cards.filter((c) => c.employeeId === e.id);
        const live = mine.find((x) => x.status !== 'REVOKED') ?? null;
        const last = live ?? mine[0] ?? null;
        return {
          employeeId: e.id,
          name: e.fullName,
          branchId: e.branchId,
          branchName: e.branchId ? (brName.get(e.branchId) ?? null) : null,
          jobRole: e.jobRoleId ? (roles.get(e.jobRoleId) ?? null) : null,
          eligible: this.eligibility(e, u),
          card: last ? this.cardView(last) : null,
          hasLiveCard: !!live,
          previousCards: mine.filter((x) => x.id !== last?.id).length,
        };
      });
      const devices = await this.devicesOf(tx, branches);
      const settings = await tx.branchSetting.findMany({ where: { branchId: { in: branches.map((b) => b.id) } }, select: { branchId: true, quickLoginEnabled: true, cardShiftOnly: true, terminalLockMinutes: true, terminalCloseMinutes: true } });
      const count = (s: core.CardState) => people.filter((p) => p.hasLiveCard && p.card?.state === s).length;
      return {
        people,
        branches: branches.map((b) => {
          const s = settings.find((x) => x.branchId === b.id);
          return { id: b.id, name: b.name, businessId: b.businessId, quickLoginEnabled: s?.quickLoginEnabled ?? false, cardShiftOnly: s?.cardShiftOnly ?? false, terminalLockMinutes: s?.terminalLockMinutes ?? 2, terminalCloseMinutes: s?.terminalCloseMinutes ?? 15, devices: devices.filter((d) => d.branchId === b.id && d.status === 'ACTIVE').length };
        }),
        devices,
        canManage: hasPermission(ctx, 'manage_users'),
        summary: {
          active: count('ACTIVE'),
          awaitingActivation: count('AWAITING_ACTIVATION'),
          suspended: count('SUSPENDED'),
          expired: count('EXPIRED'),
          locked: people.filter((p) => p.hasLiveCard && p.card?.lockedUntil).length,
          withoutCard: people.filter((p) => !p.hasLiveCard && p.eligible === 'OK').length,
          needsAccount: people.filter((p) => p.eligible === 'NEEDS_ACCOUNT').length,
        },
      };
    });
  }

  /** Personel kartındaki "Hızlı giriş" bölümü: kart geçmişi ve son hareketler (yalnız durum ve zaman) */
  @Get('giris-kartlari/personel/:employeeId')
  forEmployee(@Auth() ctx: AuthContext, @Param('employeeId') employeeId: string) {
    uuid.parse(employeeId);
    return this.db.tx(ctx, async (tx) => {
      const e = await tx.employee.findUnique({ where: { id: employeeId } });
      if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
      const u = e.userId ? await tx.user.findUnique({ where: { id: e.userId }, select: { role: true, status: true } }) : null;
      const cards = (await tx.staffLoginCard.findMany({ where: { employeeId }, orderBy: { createdAt: 'desc' } })).map((c) => this.cardView(c));
      const events = e.userId ? await tx.loginEvent.findMany({ where: { userId: e.userId, kind: { in: ['LOGIN_OK', 'VERIFY_FAIL', 'SCAN_REJECTED', 'LOCKED', 'LOGIN_FAIL'] } }, orderBy: { at: 'desc' }, take: 10 }) : [];
      return {
        eligible: this.eligibility(e, u),
        canManage: hasPermission(ctx, 'manage_users'),
        cards,
        recent: events.map((r) => ({ at: r.at.toISOString(), kind: r.kind, kindLabel: KIND_LABEL[r.kind], methodLabel: r.method ? METHOD_LABEL[r.method] : null, reason: r.reason ? (REASON_LABEL[r.reason] ?? r.reason) : null, withinShift: r.withinShift })),
      };
    });
  }

  /** Yeni kart satırı + yazdırma verisi (kart içeriği ve etkinleştirme kodu yalnız bu yanıtta) */
  private async createCard(tx: Tx, ctx: AuthContext, e: { id: string; fullName: string; userId: string }) {
    let s = newCardSecrets();
    for (let i = 0; i < 5 && (await tx.staffLoginCard.findFirst({ where: { cardNo: s.cardNo }, select: { id: true } })); i++) s = newCardSecrets();
    const expires = new Date(Date.now() + ACTIVATION_DAYS * 86400_000);
    const c = await tx.staffLoginCard.create({ data: { tenantId: ctx.tenantId, employeeId: e.id, userId: e.userId, cardNo: s.cardNo, tokenHash: linkHash(s.payload), activationHash: await hashSecret(s.activationCode), activationExpiresAt: expires, issuedById: ctx.userId } });
    return { cardId: c.id, employeeId: e.id, name: e.fullName, displayName: shortName(e.fullName), card: core.maskCardNo(s.cardNo), cardNo: s.cardNo, qr: s.payload, activationCode: s.activationCode, activationExpiresAt: expires.toISOString() };
  }

  /**
   * Toplu kart üretme (yazdırma için). Yalnız etkin bir şube personeli giriş hesabına bağlı personel; kart hesap veya izin
   * açmaz. Geçerli kartı olan personel atlanır (yeniden basım için "Kartı yenile": eski kart iptal edilir).
   */
  @Post('giris-kartlari/uret')
  @HttpCode(201)
  issue(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.manage(ctx);
    const d = IssueDto.parse(body);
    return this.db.tx(
      ctx,
      async (tx) => {
        const issued = [];
        const skipped: { employeeId: string; name: string | null; reason: string }[] = [];
        for (const id of [...new Set(d.employeeIds)]) {
          const e = await tx.employee.findUnique({ where: { id } });
          if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) {
            skipped.push({ employeeId: id, name: null, reason: 'Personel bulunamadı' });
            continue;
          }
          const u = e.userId ? await tx.user.findUnique({ where: { id: e.userId }, select: { role: true, status: true } }) : null;
          const el = this.eligibility(e, u);
          if (el !== 'OK') {
            skipped.push({ employeeId: id, name: e.fullName, reason: el === 'NEEDS_ACCOUNT' ? 'Etkin giriş hesabı yok. Önce personel kartından "Sisteme giriş yetkisi ver" ile hesap açın.' : el === 'NOT_BRANCH_STAFF' ? 'Kart yalnız şube personeli hesabına verilir (merkez, finans ve patron hesapları kartla açılamaz)' : el === 'ACCOUNT_DISABLED' ? 'Giriş hesabı kapalı' : 'Personel kaydı pasif' });
            continue;
          }
          if (await tx.staffLoginCard.findFirst({ where: { employeeId: id, status: { not: 'REVOKED' } }, select: { id: true } })) {
            skipped.push({ employeeId: id, name: e.fullName, reason: 'Geçerli kartı var. Yeniden basım için "Kartı yenile"yi kullanın (eski kart iptal edilir).' });
            continue;
          }
          const c = await this.createCard(tx, ctx, { id, fullName: e.fullName, userId: e.userId! });
          await this.admin(tx, ctx, 'CARD_ISSUE', { cardId: c.cardId, userId: e.userId, employeeId: id });
          await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.issue', entity: 'staff_login_card', entityId: c.cardId, data: { employeeId: id, cardNo: c.cardNo } } });
          issued.push(c);
        }
        return { issued, skipped };
      },
      { timeoutMs: 60000 },
    );
  }

  /** Kartı yenile: eski kart kalıcı iptal (yenilendi), oturumları kapanır, yeni kart ve etkinleştirme kodu üretilir */
  @Post('giris-kartlari/:id/yenile')
  @HttpCode(201)
  renew(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { card, employee } = await this.ownCard(tx, ctx, id);
      if (card.status === 'REVOKED' && (await tx.staffLoginCard.findFirst({ where: { employeeId: card.employeeId, status: { not: 'REVOKED' } }, select: { id: true } }))) throw new DomainError('Bu personelin geçerli başka bir kartı var', 'CARD_EXISTS', 409);
      const u = employee.userId ? await tx.user.findUnique({ where: { id: employee.userId }, select: { role: true, status: true } }) : null;
      if (this.eligibility(employee, u) !== 'OK' || employee.userId !== card.userId) throw new DomainError('Personelin etkin şube personeli hesabı yok; kart yenilenemez', 'NOT_ELIGIBLE', 409);
      if (card.status !== 'REVOKED') {
        await tx.staffLoginCard.update({ where: { id }, data: { status: 'REVOKED', revokedAt: new Date(), revokedById: ctx.userId, revokeReason: 'REPLACED', suspendedAt: null } });
        await endSessionsTx(tx, { tenantId: ctx.tenantId, cardId: id }, 'CARD_REVOKED', ctx.userId);
      }
      const c = await this.createCard(tx, ctx, { id: employee.id, fullName: employee.fullName, userId: employee.userId! });
      await this.admin(tx, ctx, 'CARD_RENEW', { cardId: c.cardId, userId: employee.userId, employeeId: employee.id });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.renew', entity: 'staff_login_card', entityId: c.cardId, data: { previous: id } } });
      return { issued: [c], skipped: [] };
    });
  }

  /** Tek dokunuşla askıya alma (kayıp şüphesi): kart oturumları hemen kapanır; geri alınabilir */
  @Post('giris-kartlari/:id/askiya-al')
  @HttpCode(200)
  suspend(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      // Askıya alma kayıp kart için acil işlemdir: kapsamdaki merkez yöneticisi yapabilir
      const { card } = await this.ownCard(tx, ctx, id);
      if (card.status !== 'ACTIVE') throw new DomainError('Yalnız aktif kart askıya alınır', 'CARD_NOT_ACTIVE', 409);
      await tx.staffLoginCard.update({ where: { id }, data: { status: 'SUSPENDED', suspendedAt: new Date() } });
      const ended = await endSessionsTx(tx, { tenantId: ctx.tenantId, cardId: id }, 'CARD_REVOKED', ctx.userId);
      await tx.quickLoginRequest.updateMany({ where: { cardId: id, status: 'PENDING' }, data: { status: 'ABANDONED', finishedAt: new Date() } });
      await this.admin(tx, ctx, 'CARD_SUSPEND', { cardId: id, userId: card.userId, employeeId: card.employeeId });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.suspend', entity: 'staff_login_card', entityId: id, data: { endedSessions: ended } } });
      return { ok: true, endedSessions: ended };
    });
  }

  @Post('giris-kartlari/:id/devam-ettir')
  @HttpCode(200)
  unsuspend(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { card } = await this.ownCard(tx, ctx, id);
      if (card.status !== 'SUSPENDED') throw new DomainError('Kart askıda değil', 'CARD_NOT_SUSPENDED', 409);
      await tx.staffLoginCard.update({ where: { id }, data: { status: 'ACTIVE', suspendedAt: null, failResetAt: new Date(), lockedUntil: null } });
      await this.admin(tx, ctx, 'CARD_RESUME', { cardId: id, userId: card.userId, employeeId: card.employeeId });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.resume', entity: 'staff_login_card', entityId: id } });
      return { ok: true };
    });
  }

  /** Kalıcı iptal (kayıp veya diğer). İptal edilen kart tekrar etkinleştirilemez; geçmiş korunur. */
  @Post('giris-kartlari/:id/iptal')
  @HttpCode(200)
  revoke(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    this.manage(ctx);
    uuid.parse(id);
    const d = RevokeDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const { card } = await this.ownCard(tx, ctx, id);
      if (card.status === 'REVOKED') throw new DomainError('Kart zaten iptal edilmiş', 'CARD_REVOKED', 409);
      await tx.staffLoginCard.update({ where: { id }, data: { status: 'REVOKED', revokedAt: new Date(), revokedById: ctx.userId, revokeReason: d.reason, revokeNote: d.note ?? null, suspendedAt: null } });
      const ended = await endSessionsTx(tx, { tenantId: ctx.tenantId, cardId: id }, 'CARD_REVOKED', ctx.userId);
      await tx.quickLoginRequest.updateMany({ where: { cardId: id, status: 'PENDING' }, data: { status: 'ABANDONED', finishedAt: new Date() } });
      await this.admin(tx, ctx, d.reason === 'LOST' ? 'CARD_REVOKE_LOST' : 'CARD_REVOKE', { cardId: id, userId: card.userId, employeeId: card.employeeId });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: d.reason === 'LOST' ? 'login_card.lost' : 'login_card.revoke', entity: 'staff_login_card', entityId: id, data: { endedSessions: ended } } });
      return { ok: true, endedSessions: ended };
    });
  }

  // ------------------------------------------------------------ Dijitai Pass (ara paket 09.26)

  /**
   * Fiziksel kart envanteri. Görünen seri numarası (DP-000001) erişim anahtarı değildir; kimlik ve yetki her atamada
   * yeni üretilen gizli kart tanımlayıcısından (QR) ve bağımsız PIN sürecinden gelir. Kartın ön yüzünde yalnız işletme
   * adı ve rengi, arka yüzünde "Dijitai Pass", seri numarası ve yenilenebilir QR alanı bulunur (ad, fotoğraf, görev,
   * şube, yetki, PIN veya etkinleştirme kodu yok).
   */
  @Get('dijitai-pass')
  passList(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const branches = await this.branchesInScope(tx, ctx);
      const bizIds = [...new Set(branches.map((b) => b.businessId))];
      const businesses = (await tx.business.findMany({ where: { active: true }, select: { id: true, name: true, shortName: true, passColor: true, passTextColor: true, passLogoAt: true }, orderBy: { name: 'asc' } })).filter((b) => ctx.scope.all || ctx.scope.businessIds.includes(b.id) || bizIds.includes(b.id));
      const passes = await tx.passCard.findMany({ where: { businessId: { in: businesses.map((b) => b.id) } }, orderBy: { serialNo: 'asc' } });
      const cards = await tx.staffLoginCard.findMany({ where: { passCardId: { in: passes.map((p) => p.id) } }, orderBy: { createdAt: 'asc' } });
      const emps = new Map((await tx.employee.findMany({ where: { id: { in: [...new Set(cards.map((c) => c.employeeId))] } }, select: { id: true, fullName: true, businessId: true, branchId: true } })).map((e) => [e.id, e]));
      const bname = new Map(branches.map((b) => [b.id, b.name]));
      const visibleName = (id: string) => {
        const e = emps.get(id);
        return e && inScope(ctx.scope, e.businessId, e.branchId) ? e.fullName : 'Kapsam dışı personel';
      };
      return {
        canManage: hasPermission(ctx, 'manage_users'),
        businesses: businesses.map((b) => ({ id: b.id, name: b.shortName || b.name, passColor: b.passColor, passTextColor: b.passTextColor, logo: b.passLogoAt ? `/api/dijitai-pass/isletme/${b.id}/logo?v=${b.passLogoAt.getTime()}` : null })),
        nfcSimulator: this.nfc.simulator(),
        readers: (await tx.branchDevice.findMany({ where: { branchId: { in: branches.map((b) => b.id) }, nfcReader: true, revokedAt: null, secretHash: { not: null } }, select: { id: true, label: true, nfcReaderLabel: true, branchId: true } })).map((d) => ({ id: d.id, label: d.nfcReaderLabel || d.label, branchName: bname.get(d.branchId) ?? '' })),
        passes: passes.map((p) => {
          const mine = cards.filter((c) => c.passCardId === p.id);
          const live = mine.find((c) => c.status !== 'REVOKED') ?? null;
          return {
            id: p.id,
            serialNo: p.serialNo,
            businessId: p.businessId,
            kind: p.kind,
            kindLabel: p.kind === 'NFC' ? 'NFC kart' : 'QR kart',
            chip: p.kind === 'NFC' ? { enrolled: !!p.chipEnrolledAt, mode: p.chipAuth, modeLabel: p.chipAuth === 'SIMULATED' ? 'Simülasyon (gerçek kart değil)' : p.chipAuth === 'NTAG424_SUN' ? 'NTAG 424 DNA' : 'Tanımlanmadı', enrolledAt: p.chipEnrolledAt?.toISOString() ?? null } : null,
            status: p.status,
            statusLabel: PASS_STATUS_LABEL[p.status] ?? p.status,
            holder: live ? { employeeId: live.employeeId, name: visibleName(live.employeeId), branchName: bname.get(emps.get(live.employeeId)?.branchId ?? '') ?? null, card: this.cardView(live) } : null,
            history: mine.map((c) => ({ employeeName: visibleName(c.employeeId), from: c.createdAt.toISOString(), to: c.revokedAt?.toISOString() ?? null, endLabel: c.revokeReason ? (REVOKE_LABEL[c.revokeReason] ?? c.revokeReason) : null })).reverse(),
          };
        }),
      };
    });
  }

  @Post('dijitai-pass/uret')
  @HttpCode(201)
  passCreate(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.manage(ctx);
    const d = z.object({ businessId: uuid, count: z.number().int().min(1, 'En az 1 kart').max(200, 'Tek seferde en çok 200 kart'), kind: z.enum(['QR', 'NFC']).default('QR') }).strict().parse(body);
    const prefix = d.kind === 'NFC' ? 'DN-' : 'DP-';
    return this.db.tx(ctx, async (tx) => {
      if (!ctx.scope.all && !ctx.scope.businessIds.includes(d.businessId)) throw new NotFoundException({ message: 'İşletme bulunamadı', code: 'NOT_FOUND' });
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pass:${ctx.tenantId}`}))`;
      const last = await tx.passCard.findFirst({ where: { kind: d.kind }, orderBy: { serialNo: 'desc' }, select: { serialNo: true } });
      let n = last ? Number(last.serialNo.slice(3)) : 0;
      const serials: string[] = [];
      for (let i = 0; i < d.count; i++) serials.push(`${prefix}${String(++n).padStart(6, '0')}`);
      await tx.passCard.createMany({ data: serials.map((serialNo) => ({ tenantId: ctx.tenantId, businessId: d.businessId, serialNo, kind: d.kind, createdById: ctx.userId })) });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'pass_card.create', entity: 'business', entityId: d.businessId, data: { count: d.count, kind: d.kind, from: serials[0], to: serials[serials.length - 1] } } });
      return { serials, kind: d.kind };
    });
  }

  private async ownPass(tx: Tx, ctx: AuthContext, id: string) {
    const p = await tx.passCard.findUnique({ where: { id } });
    if (!p || !(ctx.scope.all || ctx.scope.businessIds.includes(p.businessId) || (await this.branchesInScope(tx, ctx)).some((b) => b.businessId === p.businessId))) throw new NotFoundException({ message: 'Kart bulunamadı', code: 'NOT_FOUND' });
    return p;
  }

  /**
   * Atama: kişi başına tek geçerli kart. Kişinin önceki geçerli kartı "yenilendi" olarak iptal edilir. Yeni gizli
   * kart tanımlayıcısı ve tek kullanımlık etkinleştirme kodu üretilir; QR'ın kartın arka yüzüne yeniden basılması gerekir.
   */
  @Post('dijitai-pass/:id/ata')
  @HttpCode(201)
  passAssign(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    this.manage(ctx);
    uuid.parse(id);
    const { employeeId } = z.object({ employeeId: uuid }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const p = await this.ownPass(tx, ctx, id);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pass:${id}`}))`;
      if (p.status !== 'IN_STOCK') throw new DomainError(p.status === 'ASSIGNED' ? 'Kart başka bir kişide. Önce "Kartı teslim al" ile iade alın.' : 'Kayıp veya kullanım dışı kart atanamaz', 'PASS_STATE', 409);
      const e = await tx.employee.findUnique({ where: { id: employeeId } });
      if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
      if (e.businessId !== p.businessId) throw new DomainError('Kart başka işletmenin envanterinde', 'PASS_BUSINESS', 409);
      const u = e.userId ? await tx.user.findUnique({ where: { id: e.userId }, select: { role: true, status: true } }) : null;
      const el = this.eligibility(e, u);
      if (el !== 'OK') throw new DomainError(el === 'NEEDS_ACCOUNT' ? 'Etkin giriş hesabı yok. Önce personel kartından "Sisteme giriş yetkisi ver" ile hesap açın.' : 'Kart yalnız etkin şube personeli hesabına verilir', 'NOT_ELIGIBLE', 409);
      let replaced: string | null = null;
      const prev = await tx.staffLoginCard.findFirst({ where: { employeeId, status: { not: 'REVOKED' } } });
      if (prev) {
        await tx.staffLoginCard.update({ where: { id: prev.id }, data: { status: 'REVOKED', revokedAt: new Date(), revokedById: ctx.userId, revokeReason: 'REPLACED', suspendedAt: null } });
        await endSessionsTx(tx, { tenantId: ctx.tenantId, cardId: prev.id }, 'CARD_REVOKED', ctx.userId);
        await tx.quickLoginRequest.updateMany({ where: { cardId: prev.id, status: 'PENDING' }, data: { status: 'ABANDONED', finishedAt: new Date() } });
        if (prev.passCardId) await tx.passCard.update({ where: { id: prev.passCardId }, data: { status: 'IN_STOCK', updatedAt: new Date() } });
        replaced = core.maskCardNo(prev.cardNo);
      }
      const c = await this.createCard(tx, ctx, { id: e.id, fullName: e.fullName, userId: e.userId! });
      await tx.staffLoginCard.update({ where: { id: c.cardId }, data: { passCardId: p.id } });
      await tx.passCard.update({ where: { id: p.id }, data: { status: 'ASSIGNED', updatedAt: new Date() } });
      await this.admin(tx, ctx, 'PASS_ASSIGN', { cardId: c.cardId, userId: e.userId, employeeId: e.id });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'pass_card.assign', entity: 'pass_card', entityId: p.id, data: { employeeId: e.id, cardId: c.cardId, replaced } } });
      return { ...c, serialNo: p.serialNo, replaced };
    });
  }

  /**
   * Teslim al (iade) veya kayıp: kişinin bağlantısı biter, kart oturumları ve bekleyen etkinleştirmeleri kapanır, eski
   * QR artık reddedilir. Geçmiş hareketler önceki kişinin geçmişinde kalır. Kayıp kart yeniden atanamaz.
   */
  @Post('dijitai-pass/:id/iade')
  @HttpCode(200)
  passReturn(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const { reason } = z.object({ reason: z.enum(['RETURNED', 'LOST', 'RETIRED']) }).strict().parse(body);
    if (reason !== 'LOST') this.manage(ctx);
    return this.db.tx(ctx, async (tx) => {
      const p = await this.ownPass(tx, ctx, id);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pass:${id}`}))`;
      if (p.status === 'LOST' || p.status === 'RETIRED') throw new DomainError('Kart zaten kullanım dışı', 'PASS_STATE', 409);
      const live = await tx.staffLoginCard.findFirst({ where: { passCardId: id, status: { not: 'REVOKED' } } });
      let ended = 0;
      if (live) {
        await tx.staffLoginCard.update({ where: { id: live.id }, data: { status: 'REVOKED', revokedAt: new Date(), revokedById: ctx.userId, revokeReason: reason === 'LOST' ? 'LOST' : 'RETURNED', suspendedAt: null, activationHash: null } });
        ended = await endSessionsTx(tx, { tenantId: ctx.tenantId, cardId: live.id }, 'CARD_REVOKED', ctx.userId);
        await tx.quickLoginRequest.updateMany({ where: { cardId: live.id, status: 'PENDING' }, data: { status: 'ABANDONED', finishedAt: new Date() } });
        await this.admin(tx, ctx, reason === 'LOST' ? 'CARD_REVOKE_LOST' : 'PASS_RETURN', { cardId: live.id, userId: live.userId, employeeId: live.employeeId });
      }
      const status = reason === 'RETURNED' ? 'IN_STOCK' : reason === 'LOST' ? 'LOST' : 'RETIRED';
      await tx.passCard.update({ where: { id }, data: { status, updatedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: `pass_card.${reason.toLowerCase()}`, entity: 'pass_card', entityId: id, data: { cardId: live?.id ?? null, endedSessions: ended } } });
      return { ok: true, status, endedSessions: ended };
    });
  }

  @Put('dijitai-pass/isletme/:businessId/renk')
  passColor(@Auth() ctx: AuthContext, @Param('businessId') businessId: string, @Body() body: unknown) {
    this.manage(ctx);
    uuid.parse(businessId);
    const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Renk #RRGGBB biçiminde olmalı').nullable();
    const d = z.object({ color: hex, textColor: hex.optional() }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      if ((!ctx.scope.all && !ctx.scope.businessIds.includes(businessId)) || !(await tx.business.findFirst({ where: { id: businessId }, select: { id: true } }))) throw new NotFoundException({ message: 'İşletme bulunamadı', code: 'NOT_FOUND' });
      const textColor = d.textColor === undefined ? undefined : d.textColor;
      if (d.color && textColor && core.contrastRatio(d.color, textColor) < 4.5) throw new DomainError(`Yazı rengi zemin üzerinde okunmuyor (kontrast ${core.contrastRatio(d.color, textColor).toFixed(1)}:1, en az 4,5:1)`, 'LOW_CONTRAST');
      await tx.business.update({ where: { id: businessId }, data: { passColor: d.color, ...(textColor !== undefined ? { passTextColor: textColor } : {}) } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'business.pass_color', entity: 'business', entityId: businessId, data: { color: d.color, textColor: textColor ?? null } } });
      return { ok: true };
    });
  }

  /** İşletme logosu (kartın ön yüzü): PNG, JPEG veya WebP, en çok 256 KB. SVG kabul edilmez (betik taşıyabilir). */
  @Put('dijitai-pass/isletme/:businessId/logo')
  @UseInterceptors(FileInterceptor('logo', { limits: { fileSize: core.PASS_LOGO_MAX_BYTES } }))
  passLogo(@Auth() ctx: AuthContext, @Param('businessId') businessId: string, @UploadedFile() file: Express.Multer.File | undefined) {
    this.manage(ctx);
    uuid.parse(businessId);
    if (!file) throw new DomainError('Logo dosyası seçin', 'FILE_REQUIRED');
    const type = core.logoImageType(file.buffer);
    if (!type) throw new DomainError('Logo PNG, JPEG veya WebP olmalı (SVG kabul edilmez)', 'FILE_TYPE');
    if (file.size > core.PASS_LOGO_MAX_BYTES) throw new DomainError('Logo en çok 256 KB olabilir', 'FILE_TOO_LARGE');
    return this.db.tx(ctx, async (tx) => {
      if ((!ctx.scope.all && !ctx.scope.businessIds.includes(businessId)) || !(await tx.business.findFirst({ where: { id: businessId }, select: { id: true } }))) throw new NotFoundException({ message: 'İşletme bulunamadı', code: 'NOT_FOUND' });
      const at = new Date();
      await tx.business.update({ where: { id: businessId }, data: { passLogo: new Uint8Array(file.buffer), passLogoType: type, passLogoAt: at } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'business.pass_logo', entity: 'business', entityId: businessId, data: { bytes: file.size, type } } });
      return { ok: true, logo: `/api/dijitai-pass/isletme/${businessId}/logo?v=${at.getTime()}` };
    });
  }

  @Delete('dijitai-pass/isletme/:businessId/logo')
  passLogoRemove(@Auth() ctx: AuthContext, @Param('businessId') businessId: string) {
    this.manage(ctx);
    uuid.parse(businessId);
    return this.db.tx(ctx, async (tx) => {
      if ((!ctx.scope.all && !ctx.scope.businessIds.includes(businessId)) || !(await tx.business.findFirst({ where: { id: businessId }, select: { id: true } }))) throw new NotFoundException({ message: 'İşletme bulunamadı', code: 'NOT_FOUND' });
      await tx.business.update({ where: { id: businessId }, data: { passLogo: null, passLogoType: null, passLogoAt: null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'business.pass_logo_remove', entity: 'business', entityId: businessId } });
      return { ok: true };
    });
  }

  @Get('dijitai-pass/isletme/:businessId/logo')
  async passLogoGet(@Auth() ctx: AuthContext, @Param('businessId') businessId: string, @Res() res: Response) {
    uuid.parse(businessId);
    const b = await this.db.tx(ctx, async (tx) => {
      const branches = await this.branchesInScope(tx, ctx);
      if (!(ctx.scope.all || ctx.scope.businessIds.includes(businessId) || branches.some((x) => x.businessId === businessId))) return null;
      return tx.business.findUnique({ where: { id: businessId }, select: { passLogo: true, passLogoType: true } });
    });
    if (!b?.passLogo || !b.passLogoType) throw new NotFoundException({ message: 'Logo yok', code: 'NOT_FOUND' });
    res.setHeader('Content-Type', b.passLogoType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.end(Buffer.from(b.passLogo));
  }

  // ------------------------------------------------------------ NFC (Paket 09.30)

  /** NFC kartı okuyucu cihazda tanımla (simülasyon dışında: gerçek doğrulayıcı hazır değil) */
  @Post('dijitai-pass/:id/nfc-tanimla')
  @HttpCode(200)
  passEnroll(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    this.manage(ctx);
    uuid.parse(id);
    const { deviceId } = z.object({ deviceId: uuid }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const p = await this.ownPass(tx, ctx, id);
      const { dev } = await this.ownDevice(tx, ctx, deviceId);
      return this.nfc.enroll(tx, ctx, p, dev);
    });
  }

  /** Yalnız geliştirme/test: kartın bir sonraki okumasını üretir (gerçek ortamda kapalı) */
  @Post('dijitai-pass/:id/nfc-simule')
  @HttpCode(200)
  passSimulate(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    if (!this.nfc.simulator()) throw new NotFoundException({ message: 'Bulunamadı', code: 'NOT_FOUND' });
    return this.db.tx(ctx, async (tx) => this.nfc.simulateTap(ctx.tenantId, await this.ownPass(tx, ctx, id)));
  }

  @Get('dijitai-pass/:id/okumalar')
  passReads(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      await this.ownPass(tx, ctx, id);
      return this.nfc.history(tx, id);
    });
  }

  /** Şube cihazına NFC okuyucu yetkisi ver / kaldır */
  @Put('sube-cihazlari/:id/nfc')
  deviceNfc(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    this.manage(ctx);
    uuid.parse(id);
    const d = z.object({ reader: z.boolean(), label: z.string().trim().min(2).max(60).nullable().optional() }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const { dev } = await this.ownDevice(tx, ctx, id);
      if (d.reader && (dev.revokedAt || !dev.secretHash)) throw new DomainError('Yalnız eşleştirilmiş, etkin cihaz NFC okuyucu olabilir', 'DEVICE_STATE', 409);
      await tx.branchDevice.update({ where: { id }, data: { nfcReader: d.reader, nfcReaderLabel: d.reader ? (d.label ?? null) : null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: d.reader ? 'branch_device.nfc_on' : 'branch_device.nfc_off', entity: 'branch_device', entityId: id, data: { branchId: dev.branchId } } });
      return { ok: true };
    });
  }

  /** PIN sıfırlama: PIN silinir, kart oturumları kapanır, yeni tek kullanımlık etkinleştirme kodu (yalnız bu yanıtta) */
  @Post('giris-kartlari/:id/pin-sifirla')
  @HttpCode(200)
  resetPin(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { card, employee } = await this.ownCard(tx, ctx, id);
      if (card.status !== 'ACTIVE') throw new DomainError('Yalnız aktif kartın PIN’i sıfırlanır', 'CARD_NOT_ACTIVE', 409);
      const code = core.activationCodeFrom(randomBytes(4));
      const expires = new Date(Date.now() + ACTIVATION_DAYS * 86400_000);
      await tx.staffLoginCard.update({ where: { id }, data: { pinHash: null, pinSetAt: null, activationHash: await hashSecret(code), activationExpiresAt: expires, lockedUntil: null, failResetAt: new Date() } });
      const ended = await endSessionsTx(tx, { tenantId: ctx.tenantId, cardId: id }, 'PIN_RESET', ctx.userId);
      await tx.quickLoginRequest.updateMany({ where: { cardId: id, status: 'PENDING' }, data: { status: 'ABANDONED', finishedAt: new Date() } });
      await this.admin(tx, ctx, 'CARD_PIN_RESET', { cardId: id, userId: card.userId, employeeId: card.employeeId });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.pin_reset', entity: 'staff_login_card', entityId: id } });
      return { cardId: id, employeeId: employee.id, name: employee.fullName, displayName: shortName(employee.fullName), card: core.maskCardNo(card.cardNo), activationCode: code, activationExpiresAt: expires.toISOString(), endedSessions: ended };
    });
  }

  @Post('giris-kartlari/:id/kilidi-ac')
  @HttpCode(200)
  unlock(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { card } = await this.ownCard(tx, ctx, id);
      if (card.status === 'REVOKED') throw new DomainError('İptal edilmiş kartın kilidi açılmaz', 'CARD_REVOKED', 409);
      await tx.staffLoginCard.update({ where: { id }, data: { lockedUntil: null, failResetAt: new Date() } });
      await this.admin(tx, ctx, 'CARD_UNLOCK', { cardId: id, userId: card.userId, employeeId: card.employeeId });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.unlock', entity: 'staff_login_card', entityId: id } });
      return { ok: true };
    });
  }

  /** Kartla açılmış tüm oturumları kapat (kart geçerli kalır) */
  @Post('giris-kartlari/:id/oturumlari-kapat')
  @HttpCode(200)
  endCardSessions(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { card } = await this.ownCard(tx, ctx, id);
      const ended = await endSessionsTx(tx, { tenantId: ctx.tenantId, cardId: id }, 'ADMIN_END', ctx.userId);
      await this.admin(tx, ctx, 'SESSIONS_END', { cardId: id, userId: card.userId, employeeId: card.employeeId });
      return { ok: true, endedSessions: ended };
    });
  }

  // ------------------------------------------------------------ yetkili şube cihazları

  private async devicesOf(tx: Tx, branches: { id: string; name: string }[]) {
    const now = new Date();
    const rows = await tx.branchDevice.findMany({ where: { branchId: { in: branches.map((b) => b.id) } }, orderBy: [{ revokedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }] });
    return rows.map((d) => ({
      id: d.id,
      branchId: d.branchId,
      branchName: branches.find((b) => b.id === d.branchId)?.name ?? '',
      label: d.label,
      platform: d.platform,
      status: (d.revokedAt ? 'REVOKED' : d.secretHash ? 'ACTIVE' : d.pairExpiresAt && d.pairExpiresAt > now ? 'PAIRING' : 'PAIR_EXPIRED') as 'REVOKED' | 'ACTIVE' | 'PAIRING' | 'PAIR_EXPIRED',
      pairExpiresAt: d.pairExpiresAt?.toISOString() ?? null,
      pairedAt: d.pairedAt?.toISOString() ?? null,
      lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
      lockedUntil: d.lockedUntil && d.lockedUntil > now ? d.lockedUntil.toISOString() : null,
      revokedAt: d.revokedAt?.toISOString() ?? null,
      nfcReader: d.nfcReader,
      nfcReaderLabel: d.nfcReaderLabel,
    }));
  }

  /** Yeni cihaz: 15 dakikalık tek kullanımlık eşleştirme bağlantısı (cihazda açılır, cihaz anahtarını kendisi üretir) */
  @Post('sube-cihazlari')
  @HttpCode(201)
  createDevice(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.manage(ctx);
    const d = DeviceDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.ownBranch(tx, ctx, d.branchId);
      const token = randomBytes(32).toString('base64url');
      const expires = new Date(Date.now() + PAIR_MINUTES * 60_000);
      const dev = await tx.branchDevice.create({ data: { tenantId: ctx.tenantId, branchId: b.id, label: d.label, pairHash: linkHash(token), pairExpiresAt: expires, createdById: ctx.userId } });
      await this.admin(tx, ctx, 'DEVICE_CREATE', { deviceId: dev.id, branchId: b.id });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_device.create', entity: 'branch_device', entityId: dev.id, data: { branchId: b.id, label: d.label } } });
      return { id: dev.id, branchName: b.name, label: d.label, path: `/sube/cihaz#e=${token}`, url: this.url(`/sube/cihaz#e=${token}`), expiresAt: expires.toISOString() };
    });
  }

  /** Yeniden eşleştirme: eski cihaz anahtarı ve oturumları hemen düşer, yeni 15 dakikalık bağlantı üretilir */
  @Post('sube-cihazlari/:id/yeniden-eslestir')
  @HttpCode(200)
  repair(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { dev, branch: b } = await this.ownDevice(tx, ctx, id);
      if (dev.revokedAt) throw new DomainError('Yetkisi kaldırılmış cihaz yeniden eşleştirilmez; yeni cihaz ekleyin', 'DEVICE_REVOKED', 409);
      const token = randomBytes(32).toString('base64url');
      const expires = new Date(Date.now() + PAIR_MINUTES * 60_000);
      await tx.branchDevice.update({ where: { id }, data: { secretHash: null, publicKey: null, pairHash: linkHash(token), pairExpiresAt: expires, pairedAt: null } });
      await endSessionsTx(tx, { tenantId: ctx.tenantId, deviceId: id }, 'DEVICE_REVOKED', ctx.userId);
      await tx.quickLoginRequest.updateMany({ where: { deviceId: id, status: 'PENDING' }, data: { status: 'ABANDONED', finishedAt: new Date() } });
      await this.admin(tx, ctx, 'DEVICE_REPAIR', { deviceId: id, branchId: dev.branchId });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_device.repair', entity: 'branch_device', entityId: id } });
      return { id, branchName: b.name, label: dev.label, path: `/sube/cihaz#e=${token}`, url: this.url(`/sube/cihaz#e=${token}`), expiresAt: expires.toISOString() };
    });
  }

  /** Cihaz iptali: cihazdaki açık oturumlar ve bekleyen kart okutmaları hemen kapanır */
  @Post('sube-cihazlari/:id/iptal')
  @HttpCode(200)
  revokeDevice(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { dev } = await this.ownDevice(tx, ctx, id);
      if (!dev.revokedAt) await tx.branchDevice.update({ where: { id }, data: { revokedAt: new Date(), revokedById: ctx.userId, pairHash: null, pairExpiresAt: null } });
      const ended = await endSessionsTx(tx, { tenantId: ctx.tenantId, deviceId: id }, 'DEVICE_REVOKED', ctx.userId);
      await tx.quickLoginRequest.updateMany({ where: { deviceId: id, status: 'PENDING' }, data: { status: 'ABANDONED', finishedAt: new Date() } });
      await this.admin(tx, ctx, 'DEVICE_REVOKE', { deviceId: id, branchId: dev.branchId });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_device.revoke', entity: 'branch_device', entityId: id, data: { endedSessions: ended } } });
      return { ok: true, endedSessions: ended };
    });
  }

  @Post('sube-cihazlari/:id/kilidi-ac')
  @HttpCode(200)
  unlockDevice(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { dev } = await this.ownDevice(tx, ctx, id);
      await tx.branchDevice.update({ where: { id }, data: { lockedUntil: null, failResetAt: new Date() } });
      await this.admin(tx, ctx, 'DEVICE_UNLOCK', { deviceId: id, branchId: dev.branchId });
      return { ok: true };
    });
  }

  /** Şube hızlı giriş ayarı: özellik anahtarı (varsayılan kapalı), vardiya zorunluluğu, ortak cihaz kilit/kapanış süreleri */
  @Put('sube-ayarlari/:branchId/hizli-giris')
  branchQuick(@Auth() ctx: AuthContext, @Param('branchId') branchId: string, @Body() body: unknown) {
    this.manage(ctx);
    uuid.parse(branchId);
    const d = BranchQuickDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.ownBranch(tx, ctx, branchId);
      await tx.branchSetting.upsert({ where: { tenantId_branchId: { tenantId: ctx.tenantId, branchId } }, create: { tenantId: ctx.tenantId, branchId, ...d, updatedById: ctx.userId }, update: { ...d, updatedById: ctx.userId, updatedAt: new Date() } });
      await this.admin(tx, ctx, 'BRANCH_SETTING', { branchId });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_setting.quick_login', entity: 'branch', entityId: branchId, data: d } });
      return { ok: true, ...d };
    });
  }

  // ------------------------------------------------------------ giriş hareketleri

  /**
   * Merkez › Giriş hareketleri. Sayaçlar sunucudaki kayıtlardan hesaplanır (09.23 §3). Kapsamdaki şubeler ve kapsamdaki
   * kişiler; şubesiz merkez girişleri yalnız kapsamı tüm grup olan yöneticiye görünür. Dış telefon kamerasıyla yapılan
   * taramalar ölçülemez. IP, cihaz çerezi, PIN, kart içeriği veya belirteç hiçbir yanıtta yoktur. Dışa aktarım yoktur.
   */
  @Get('giris-hareketleri')
  movements(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    this.manage(ctx);
    const f = MovesQ.parse(q);
    const today = this.today();
    let from = today;
    let to = today;
    if (f.period === 'week') from = core.addDaysIso(today, -(((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7)));
    if (f.period === 'month') from = `${today.slice(0, 8)}01`;
    if (f.period === 'custom') {
      from = f.from ?? today;
      to = f.to ?? today;
    }
    if (from > to) throw new DomainError('Başlangıç bitişten sonra olamaz', 'INVALID_RANGE');
    if (core.addDaysIso(from, 366) < to) throw new DomainError('En çok 1 yıllık aralık seçilebilir', 'INVALID_RANGE');
    const tz = this.config.APP_TIMEZONE;
    const start = zonedStart(from, tz);
    const end = zonedStart(core.addDaysIso(to, 1), tz);
    return this.db.tx(ctx, async (tx) => {
      const branches = await this.branchesInScope(tx, ctx);
      let ids = branches.map((b) => b.id);
      if (f.businessId) ids = branches.filter((b) => b.businessId === f.businessId).map((b) => b.id);
      if (f.branchId) {
        if (!ids.includes(f.branchId)) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
        ids = [f.branchId];
      }
      const withNull = !f.branchId && !f.businessId && ctx.scope.all;
      let userFilter: string | undefined;
      if (f.employeeId) {
        const e = await tx.employee.findUnique({ where: { id: f.employeeId }, select: { userId: true, businessId: true, branchId: true } });
        if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
        userFilter = e.userId ?? '00000000-0000-0000-0000-000000000000';
      }
      const branchWhere = withNull ? { OR: [{ branchId: { in: ids } }, { branchId: null }] } : { branchId: { in: ids } };
      const common = { ...(userFilter ? { userId: userFilter } : {}), ...(f.cardId ? { cardId: f.cardId } : {}), ...(f.deviceId ? { deviceId: f.deviceId } : {}) };
      const methodOk = (m: string | null) => !f.method || m === f.method;
      const requests = await tx.quickLoginRequest.findMany({ where: { createdAt: { gte: start, lt: end }, ...branchWhere, ...common }, select: { id: true, userId: true, status: true, expiresAt: true, mode: true, cardId: true, deviceId: true, branchId: true } });
      const reqs = requests.filter((r) => methodOk(r.mode === 'PASSKEY' ? 'PASSKEY' : 'CARD')) as core.MovementRequest[];
      // Yöntem süzgeci seçiliyse yöntemsiz (yönetici) olaylar listeden çıkar
      const events = (await tx.loginEvent.findMany({ where: { at: { gte: start, lt: end }, ...branchWhere, ...common }, orderBy: { at: 'desc' } })).filter((e) => methodOk(e.method));
      const sessions = (await tx.loginSession.findMany({ where: { createdAt: { gte: start, lt: end }, ...branchWhere, ...common }, select: { id: true, userId: true, method: true, requestId: true, createdAt: true, cardId: true, deviceId: true, branchId: true } })).filter((s) => methodOk(s.method));
      const failKinds = new Set(['VERIFY_FAIL', 'SCAN_REJECTED', 'LOGIN_FAIL', 'ABANDONED', 'LOCKED']);
      const okKinds = new Set(['LOGIN_OK', 'SCAN_ACCEPTED', 'RESUME', 'STEP_UP']);
      const evFiltered = f.result ? events.filter((e) => (f.result === 'OK' ? okKinds.has(e.kind) : failKinds.has(e.kind))) : events;
      const m = core.loginMovements({
        requests: f.result === 'FAIL' ? reqs.filter((r) => core.isAbandoned(r)) : f.result === 'OK' ? reqs.filter((r) => r.status === 'DONE') : reqs,
        events: evFiltered,
        sessions: f.result === 'FAIL' ? [] : sessions.map((s) => ({ userId: s.userId, cardId: s.cardId, deviceId: s.deviceId, branchId: s.branchId, method: s.method as core.LoginMethod, fromCard: !!s.requestId, createdAt: s.createdAt })),
      });
      // İsimler yalnız kapsamdaki kişiler için
      const userIds = [...new Set([...m.people.map((p) => p.userId), ...events.map((e) => e.userId), ...events.map((e) => e.actorId)].filter(Boolean) as string[])];
      const users = new Map((await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const emps = new Map((await tx.employee.findMany({ where: { userId: { in: userIds } }, select: { id: true, userId: true, fullName: true, branchId: true, businessId: true } })).filter((e) => inScope(ctx.scope, e.businessId, e.branchId)).map((e) => [e.userId!, e]));
      const devIds = [...new Set([...events.map((e) => e.deviceId), ...sessions.map((x) => x.deviceId)].filter(Boolean) as string[])];
      const devices = new Map((await tx.branchDevice.findMany({ where: { id: { in: devIds } }, select: { id: true, label: true } })).map((d) => [d.id, d.label]));
      // Kart özeti: kapsamdaki kişilerin, dönem başından önce iptal edilmemiş kartları + dönemde hareketi olan kartlar
      const activeCardIds = new Set([...m.cards.map((c) => c.cardId), ...events.map((e) => e.cardId)].filter(Boolean) as string[]);
      const scopeEmployees = await tx.employee.findMany({ where: { ...(f.employeeId ? { id: f.employeeId } : {}), ...(withNull ? {} : { branchId: { in: ids } }) }, select: { id: true, fullName: true, branchId: true, businessId: true } });
      const empInScope = new Map(scopeEmployees.filter((e) => inScope(ctx.scope, e.businessId, e.branchId) && (withNull || (e.branchId && ids.includes(e.branchId)))).map((e) => [e.id, e]));
      const cardRows = (
        await tx.staffLoginCard.findMany({
          where: { OR: [{ id: { in: [...activeCardIds] } }, { employeeId: { in: [...empInScope.keys()] }, OR: [{ revokedAt: null }, { revokedAt: { gte: start } }], createdAt: { lt: end } }], ...(f.cardId ? { id: f.cardId } : {}) },
          orderBy: { createdAt: 'desc' },
        })
      ).filter((c) => empInScope.has(c.employeeId));
      const cardNos = new Map(cardRows.map((c) => [c.id, core.maskCardNo(c.cardNo)]));
      const lifecycle = cardRows.length
        ? await tx.loginEvent.findMany({ where: { kind: 'ADMIN', cardId: { in: cardRows.map((c) => c.id) } }, orderBy: { at: 'desc' }, take: 500, select: { cardId: true, reason: true, actorId: true, at: true } })
        : [];
      const lcActors = new Map((await tx.user.findMany({ where: { id: { in: [...new Set(lifecycle.map((x) => x.actorId).filter(Boolean) as string[])] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const cardStat = new Map(m.cards.map((c) => [c.cardId, c]));
      const brName = new Map(branches.map((b) => [b.id, b.name]));
      const view = (e: (typeof events)[number]) => ({
        at: e.at.toISOString(),
        kind: e.kind,
        kindLabel: KIND_LABEL[e.kind] ?? e.kind,
        method: e.method,
        methodLabel: e.method ? METHOD_LABEL[e.method] : null,
        reason: e.reason ? (REASON_LABEL[e.reason] ?? e.reason) : null,
        name: e.userId ? (emps.get(e.userId)?.fullName ?? users.get(e.userId) ?? null) : null,
        actor: e.actorId ? (users.get(e.actorId) ?? null) : null,
        branchName: e.branchId ? (brName.get(e.branchId) ?? null) : null,
        device: e.deviceId ? (devices.get(e.deviceId) ?? null) : null,
        card: e.cardId ? (cardNos.get(e.cardId) ?? null) : null,
        withinShift: e.withinShift,
      });
      // Ara paket 09.25: telefonla başlatılan mesai ayrı sayılır (kart okutma veya oturum mesai açmaz)
      const clocks = await tx.clockEvent.groupBy({ by: ['userId'], where: { at: { gte: start, lt: end }, action: 'START', result: 'OK', ...(userFilter ? { userId: userFilter } : {}), ...(f.branchId || f.businessId ? { branchId: { in: ids } } : {}) }, _count: { _all: true } });
      const adminKinds = new Set(['ADMIN', 'LOCKED', 'ALERT', 'RESUME', 'STEP_UP', 'LOGOUT', 'SESSION_END', 'SCREEN_LOCK']);
      return {
        period: f.period,
        from,
        to,
        counters: m.counters,
        clockIns: clocks.filter((c) => emps.has(c.userId) || ctx.scope.all).reduce((a, c) => a + c._count._all, 0),
        counterNotes: {
          clockIns: 'Kişisel telefondan konum kontrolüyle başlatılan mesai. Kart okutma, oturum açma ve kasa vardiyası mesai sayılmaz.',
          scans: 'Uygulamada okutma: sunucunun kabul ettiği tekil tarama. Sıradan telefon kamerasıyla yapılan dış taramalar ölçülemez.',
          cardLogins: 'Kart sonrası PIN veya geçiş anahtarıyla açılan yeni oturum (kilit açma ve yenileme hariç).',
          failedVerifications: 'Her hatalı PIN, etkinleştirme kodu veya geçiş anahtarı denemesi.',
          abandoned: 'Doğrulama tamamlanmadan vazgeçilen, süresi dolan veya yeniden okutulan tarama.',
          rejectedCards: 'İptal, askı, yanlış şube, yetkisiz cihaz veya kapsam dışı kart. Tanınmayan kartlar kişiye bağlanmaz.',
          allLogins: 'Kart, geçiş anahtarı ve parola ile açılan tekil oturumlar (her oturum tek yönteme yazılır).',
        },
        byMethod: m.byMethod.map((x) => ({ ...x, label: METHOD_LABEL[x.method] })),
        passwordlessShare: m.passwordlessShare,
        cardMedianMs: m.cardMedianMs,
        cardTimed: m.cardTimed,
        lockouts: m.lockouts,
        failReasons: m.failReasons.map((r) => ({ ...r, label: REASON_LABEL[r.reason] ?? r.reason })),
        people: m.people
          .filter((p) => emps.has(p.userId) || ctx.scope.all)
          .map(({ deviceIds, lastBranchId, lastDeviceId, ...p }) => ({
            ...p,
            name: emps.get(p.userId)?.fullName ?? users.get(p.userId) ?? '—',
            employeeId: emps.get(p.userId)?.id ?? null,
            branchName: emps.get(p.userId)?.branchId ? (brName.get(emps.get(p.userId)!.branchId!) ?? null) : null,
            lastBranchName: lastBranchId ? (brName.get(lastBranchId) ?? null) : null,
            lastDevice: lastDeviceId ? (devices.get(lastDeviceId) ?? null) : null,
            devicesUsed: deviceIds.map((d) => devices.get(d)).filter(Boolean) as string[],
            clockIns: clocks.find((c) => c.userId === p.userId)?._count._all ?? 0,
          }))
          .sort((a, b) => (b.lastLoginAt ?? '').localeCompare(a.lastLoginAt ?? '') || a.name.localeCompare(b.name, 'tr')),
        cards: cardRows.map((c) => {
          const st = cardStat.get(c.id);
          const v = this.cardView(c);
          return {
            id: c.id,
            card: v.card,
            state: v.state,
            stateLabel: v.stateLabel,
            name: empInScope.get(c.employeeId)?.fullName ?? '—',
            employeeId: c.employeeId,
            issuedAt: v.issuedAt,
            revokedAt: v.revokedAt,
            revokeReasonLabel: c.revokeReason ? (REVOKE_LABEL[c.revokeReason] ?? c.revokeReason) : null,
            scans: st?.scans ?? 0,
            cardLogins: st?.cardLogins ?? 0,
            failed: st?.failed ?? 0,
            wrongPin: st?.wrongPin ?? 0,
            rejected: st?.rejected ?? 0,
            lastLoginAt: st?.lastLoginAt ?? null,
            lastBranchName: st?.lastBranchId ? (brName.get(st.lastBranchId) ?? null) : null,
            lastDevice: st?.lastDeviceId ? (devices.get(st.lastDeviceId) ?? null) : null,
            history: lifecycle.filter((x) => x.cardId === c.id).slice(0, 20).map((x) => ({ at: x.at.toISOString(), label: x.reason ? (REASON_LABEL[x.reason] ?? x.reason) : 'Yetkili işlemi', actor: x.actorId ? (lcActors.get(x.actorId) ?? null) : null })),
          };
        }),
        suspicious: m.suspicious.slice(0, 100).map((x) => ({ rule: x.rule, ruleLabel: core.SUSPICIOUS_RULES[x.rule], ...view(x.event) })),
        suspiciousRules: core.SUSPICIOUS_RULES,
        adminActions: events.filter((e) => adminKinds.has(e.kind)).slice(0, 100).map(view),
        events: evFiltered.slice(0, 100).map(view),
        filters: {
          businesses: (await tx.business.findMany({ where: { id: { in: [...new Set(branches.map((b) => b.businessId))] } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })).map((b) => ({ id: b.id, name: b.name })),
          branches: branches.map((b) => ({ id: b.id, name: b.name, businessId: b.businessId })),
        },
      };
    });
  }
}

/** Yerel günün başlangıcı (saat dilimine göre) → UTC an */
function zonedStart(isoDay: string, tz: string): Date {
  const guess = new Date(`${isoDay}T00:00:00Z`);
  const local = core.localNowIso(tz, guess);
  const diffMin = (new Date(`${local}:00Z`).getTime() - guess.getTime()) / 60_000;
  return new Date(guess.getTime() - diffMin * 60_000);
}
