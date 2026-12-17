import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { isoDate, uuid } from '../common/validate';
import { Prisma } from '../generated/prisma/client';
import { Auth, Roles } from '../auth/decorators';
import { AuthContext, hasPermission, inScope } from '../auth/context';
import { linkHash } from '../auth/auth.service';
import { hashSecret, newCardSecrets } from '../auth/quick-login.service';
import { hashPassword } from '../auth/password';
import { AppConfig, CONFIG } from '../config';
import { businessOfBranch } from '../branchops/common';

const IssueDto = z.object({ employeeIds: z.array(uuid).min(1, 'En az bir personel seçin').max(100), createAccount: z.boolean().default(false) }).strict();
const RevokeDto = z.object({ status: z.enum(['REVOKED', 'LOST']), note: z.string().trim().max(300).optional() }).strict();
const DeviceDto = z.object({ branchId: uuid, label: z.string().trim().min(2, 'Cihaz adı en az 2 karakter').max(60) }).strict();
const PolicyDto = z.object({ cardShiftOnly: z.boolean() }).strict();
const StatsQ = z.object({ from: isoDate.optional(), to: isoDate.optional(), branchId: uuid.optional() });

const ACTIVATION_DAYS = 14;
const PAIR_MINUTES = 15;

export const STATUS_LABEL: Record<string, string> = { ACTIVE: 'Etkin', REVOKED: 'İptal edildi', LOST: 'Kayıp', REPLACED: 'Yenisiyle değiştirildi' };
export const REASON_LABEL: Record<string, string> = {
  PASSWORD_WRONG: 'Parola hatalı',
  PIN_WRONG: 'PIN hatalı',
  ACTIVATION_WRONG: 'Etkinleştirme kodu hatalı',
  ACTIVATION_EXPIRED: 'Etkinleştirme kodunun süresi dolmuş',
  ACTIVATION_REQUIRED: 'Etkinleştirme bekleniyor',
  PIN_WEAK: 'Zayıf PIN seçildi',
  PIN_REQUIRED: 'PIN girilmedi',
  CARD_LOCKED: 'Kart kilitliyken denendi',
  CARD_LOCKED_NOW: 'Kart kilitlendi',
  CARD_UNKNOWN: 'Tanınmayan kart',
  CARD_REVOKED: 'İptal edilmiş kart',
  CARD_LOST: 'Kayıp bildirilmiş kart',
  CARD_ROLE: 'Kart şube personeline ait değil',
  EMPLOYEE_INACTIVE: 'Personel kaydı etkin değil',
  ACCOUNT_DISABLED: 'Hesap kapalı',
  BRANCH_NOT_ALLOWED: 'Başka şubenin cihazı',
  SHIFT_REQUIRED: 'Vardiya dışında kartla giriş',
  PASSKEY_INVALID: 'Geçiş anahtarı doğrulanamadı',
  QR_REQUIRED: 'Şube bağlantısı veya yetkili cihaz gerekli',
};
const METHOD_LABEL: Record<string, string> = { CARD: 'Kart + PIN', PASSKEY: 'Geçiş anahtarı', PASSWORD: 'Parola' };

/**
 * Paket 09.23 merkez: kişisel giriş kartları (üretme, yazdırma için tek seferlik belirteç, iptal, kayıp, PIN sıfırlama,
 * kilit açma), yetkili şube cihazları ve giriş istatistikleri. Kart üretme ve cihaz yetkilendirme kullanıcı yönetimi
 * iznindedir (merkez yöneticisi). Belirteç, etkinleştirme kodu ve eşleştirme bağlantısı yalnız bir kez döner.
 */
@Controller()
@Roles('CENTER_ADMIN')
export class LoginCardsController {
  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private manage(ctx: AuthContext) {
    if (!hasPermission(ctx, 'manage_users')) throw new ForbiddenException({ message: 'Giriş kartı ve cihaz yönetimi kullanıcı yönetimi izni gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'manage_users' } });
  }

  private today() {
    return core.todayInTz(this.config.APP_TIMEZONE);
  }

  private async branchesInScope(tx: Tx, ctx: AuthContext) {
    const out: { id: string; name: string }[] = [];
    for (const b of await tx.branch.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } })) {
      const biz = await businessOfBranch(tx, b.id, this.today());
      if (biz && inScope(ctx.scope, biz, b.id)) out.push(b);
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

  private url(path: string) {
    return `${this.config.PUBLIC_URL ?? ''}${path}`;
  }

  // ------------------------------------------------------------ kartlar

  /** Kart listesi: kapsamdaki etkin personel, hesap durumu ve kart durumu. Belirteç veya PIN hiçbir zaman dönmez. */
  @Get('giris-kartlari')
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const branches = await this.branchesInScope(tx, ctx);
      const brName = new Map(branches.map((b) => [b.id, b.name]));
      const emps = (await tx.employee.findMany({ where: { active: true }, select: { id: true, fullName: true, businessId: true, branchId: true, jobRoleId: true, userId: true }, orderBy: { fullName: 'asc' } })).filter((e) => inScope(ctx.scope, e.businessId, e.branchId));
      const roles = new Map((await tx.jobRole.findMany({ select: { id: true, name: true } })).map((r) => [r.id, r.name]));
      const users = new Map((await tx.user.findMany({ where: { id: { in: emps.map((e) => e.userId).filter(Boolean) as string[] } }, select: { id: true, role: true, status: true } })).map((u) => [u.id, u]));
      const cards = await tx.staffLoginCard.findMany({ where: { employeeId: { in: emps.map((e) => e.id) } }, orderBy: { createdAt: 'desc' } });
      const now = new Date();
      const people = emps.map((e) => {
        const u = e.userId ? users.get(e.userId) : undefined;
        const mine = cards.filter((c) => c.employeeId === e.id);
        const c = mine.find((x) => x.status === 'ACTIVE') ?? null;
        const last = c ?? mine[0] ?? null;
        const eligible = !u ? (e.branchId ? 'NEEDS_ACCOUNT' : 'NO_BRANCH') : u.role !== 'BRANCH_STAFF' ? 'NOT_BRANCH_STAFF' : u.status !== 'ACTIVE' ? 'ACCOUNT_DISABLED' : 'OK';
        return {
          employeeId: e.id,
          name: e.fullName,
          branchId: e.branchId,
          branchName: e.branchId ? (brName.get(e.branchId) ?? null) : null,
          jobRole: e.jobRoleId ? (roles.get(e.jobRoleId) ?? null) : null,
          eligible,
          card: last
            ? {
                id: last.id,
                cardNo: last.cardNo,
                status: last.status,
                statusLabel: STATUS_LABEL[last.status],
                needsActivation: last.status === 'ACTIVE' && !last.pinHash,
                activationExpired: last.status === 'ACTIVE' && !last.pinHash && (!last.activationExpiresAt || last.activationExpiresAt < now),
                lockedUntil: last.lockedUntil && last.lockedUntil > now ? last.lockedUntil.toISOString() : null,
                lastUsedAt: last.lastUsedAt?.toISOString() ?? null,
                useCount: last.useCount,
                issuedAt: last.createdAt.toISOString(),
                revokedAt: last.revokedAt?.toISOString() ?? null,
              }
            : null,
          previousCards: mine.filter((x) => x.id !== last?.id).length,
        };
      });
      const devices = await this.devicesOf(tx, branches);
      const settings = await tx.branchSetting.findMany({ where: { branchId: { in: branches.map((b) => b.id) } }, select: { branchId: true, cardShiftOnly: true } });
      return {
        people,
        branches: branches.map((b) => ({ ...b, cardShiftOnly: settings.find((s) => s.branchId === b.id)?.cardShiftOnly ?? false, devices: devices.filter((d) => d.branchId === b.id).length })),
        devices,
        canManage: hasPermission(ctx, 'manage_users'),
        summary: {
          active: people.filter((p) => p.card?.status === 'ACTIVE').length,
          awaitingActivation: people.filter((p) => p.card?.needsActivation).length,
          locked: people.filter((p) => p.card?.lockedUntil).length,
          withoutCard: people.filter((p) => p.card?.status !== 'ACTIVE').length,
          needsAccount: people.filter((p) => p.eligible === 'NEEDS_ACCOUNT').length,
        },
      };
    });
  }

  /** Personel kartındaki "Giriş kartı" bölümü: kart geçmişi ve son girişler (yalnız durum ve zaman) */
  @Get('giris-kartlari/personel/:employeeId')
  forEmployee(@Auth() ctx: AuthContext, @Param('employeeId') employeeId: string) {
    uuid.parse(employeeId);
    return this.db.tx(ctx, async (tx) => {
      const e = await tx.employee.findUnique({ where: { id: employeeId } });
      if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
      const u = e.userId ? await tx.user.findUnique({ where: { id: e.userId }, select: { role: true, status: true } }) : null;
      const now = new Date();
      const cards = (await tx.staffLoginCard.findMany({ where: { employeeId }, orderBy: { createdAt: 'desc' } })).map((c) => ({
        id: c.id,
        cardNo: c.cardNo,
        status: c.status,
        statusLabel: STATUS_LABEL[c.status],
        needsActivation: c.status === 'ACTIVE' && !c.pinHash,
        lockedUntil: c.lockedUntil && c.lockedUntil > now ? c.lockedUntil.toISOString() : null,
        issuedAt: c.createdAt.toISOString(),
        lastUsedAt: c.lastUsedAt?.toISOString() ?? null,
        useCount: c.useCount,
        revokedAt: c.revokedAt?.toISOString() ?? null,
      }));
      const events = e.userId ? await tx.loginEvent.findMany({ where: { userId: e.userId }, orderBy: { at: 'desc' }, take: 10 }) : [];
      return {
        eligible: !u ? (e.branchId ? 'NEEDS_ACCOUNT' : 'NO_BRANCH') : u.role !== 'BRANCH_STAFF' ? 'NOT_BRANCH_STAFF' : u.status !== 'ACTIVE' ? 'ACCOUNT_DISABLED' : 'OK',
        canManage: hasPermission(ctx, 'manage_users'),
        cards,
        recent: events.map((r) => ({ at: r.at.toISOString(), methodLabel: METHOD_LABEL[r.method], result: r.result, reason: r.reason ? (REASON_LABEL[r.reason] ?? r.reason) : null, withinShift: r.withinShift })),
      };
    });
  }

  /**
   * Toplu kart üretme (yazdırma için). Etkin kart varsa "yenisiyle değiştirildi" olur ve eski kartla açılmış oturumlar
   * kapanır. Hesabı olmayan personel için `createAccount` ile yalnız kartla giriş yapabilen şube personeli hesabı açılır
   * (ana şube kapsamı, izin yok, e-posta yok). Belirteçler ve etkinleştirme kodları yalnız bu yanıtta bulunur.
   */
  @Post('giris-kartlari/uret')
  @HttpCode(201)
  issue(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.manage(ctx);
    const d = IssueDto.parse(body);
    return this.db.tx(
      ctx,
      async (tx) => {
        const branches = new Map((await this.branchesInScope(tx, ctx)).map((b) => [b.id, b.name]));
        const roles = new Map((await tx.jobRole.findMany({ select: { id: true, name: true } })).map((r) => [r.id, r.name]));
        const issued = [];
        const skipped: { employeeId: string; name: string | null; reason: string }[] = [];
        for (const id of [...new Set(d.employeeIds)]) {
          const e = await tx.employee.findUnique({ where: { id } });
          if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) {
            skipped.push({ employeeId: id, name: null, reason: 'Personel bulunamadı' });
            continue;
          }
          if (!e.active) {
            skipped.push({ employeeId: id, name: e.fullName, reason: 'Personel kaydı pasif' });
            continue;
          }
          let userId = e.userId;
          if (userId) {
            const u = await tx.user.findUnique({ where: { id: userId }, select: { role: true, status: true } });
            if (!u || u.role !== 'BRANCH_STAFF') {
              skipped.push({ employeeId: id, name: e.fullName, reason: 'Kart yalnız şube personeli hesabına verilir' });
              continue;
            }
            if (u.status !== 'ACTIVE') {
              skipped.push({ employeeId: id, name: e.fullName, reason: 'Kullanıcı hesabı kapalı' });
              continue;
            }
          } else {
            if (!d.createAccount) {
              skipped.push({ employeeId: id, name: e.fullName, reason: 'Sistem hesabı yok ("hesap aç" seçeneğini işaretleyin)' });
              continue;
            }
            if (!e.branchId || !branches.has(e.branchId)) {
              skipped.push({ employeeId: id, name: e.fullName, reason: 'Kartta ana şube yok veya şube kapsamınız dışında' });
              continue;
            }
            // E-postasız, yalnız kartla (ve sonradan geçiş anahtarıyla) giriş yapabilen hesap. .invalid alan adı yönlendirilemez.
            const u = await tx.user.create({ data: { tenantId: ctx.tenantId, email: `kart-${randomBytes(9).toString('hex')}@kart.invalid`, name: e.fullName, role: 'BRANCH_STAFF', passwordHash: await hashPassword(randomBytes(32).toString('base64url')), permissions: [], scopes: { create: [{ branchId: e.branchId }] } } });
            await tx.employee.update({ where: { id }, data: { userId: u.id } });
            await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'user.create_card_only', entity: 'user', entityId: u.id, data: { employeeId: id } } });
            userId = u.id;
          }
          const replaced = await tx.staffLoginCard.updateMany({ where: { employeeId: id, status: 'ACTIVE' }, data: { status: 'REPLACED', revokedAt: new Date(), revokedById: ctx.userId } });
          let s = newCardSecrets();
          for (let i = 0; i < 5 && (await tx.staffLoginCard.findFirst({ where: { cardNo: s.cardNo }, select: { id: true } })); i++) s = newCardSecrets();
          const expires = new Date(Date.now() + ACTIVATION_DAYS * 86400_000);
          const c = await tx.staffLoginCard.create({ data: { tenantId: ctx.tenantId, employeeId: id, userId: userId!, cardNo: s.cardNo, tokenHash: linkHash(s.token), activationHash: await hashSecret(s.activationCode), activationExpiresAt: expires, issuedById: ctx.userId } });
          await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.issue', entity: 'staff_login_card', entityId: c.id, data: { employeeId: id, cardNo: s.cardNo, replaced: replaced.count } } });
          issued.push({
            cardId: c.id,
            employeeId: id,
            name: e.fullName,
            branchName: e.branchId ? (branches.get(e.branchId) ?? null) : null,
            jobRole: e.jobRoleId ? (roles.get(e.jobRoleId) ?? null) : null,
            cardNo: s.cardNo,
            path: `/sube/kart#k=${s.token}`,
            url: this.url(`/sube/kart#k=${s.token}`),
            activationCode: s.activationCode,
            activationExpiresAt: expires.toISOString(),
            replaced: replaced.count > 0,
          });
        }
        return { issued, skipped };
      },
      { timeoutMs: 60000 },
    );
  }

  @Post('giris-kartlari/:id/iptal')
  @HttpCode(200)
  revoke(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    this.manage(ctx);
    uuid.parse(id);
    const d = RevokeDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const { card } = await this.ownCard(tx, ctx, id);
      if (card.status !== 'ACTIVE') throw new DomainError('Kart zaten etkin değil', 'CARD_NOT_ACTIVE', 409);
      await tx.staffLoginCard.update({ where: { id }, data: { status: d.status, revokedAt: new Date(), revokedById: ctx.userId, revokeNote: d.note ?? null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: d.status === 'LOST' ? 'login_card.lost' : 'login_card.revoke', entity: 'staff_login_card', entityId: id } });
      return { ok: true, status: d.status, statusLabel: STATUS_LABEL[d.status] };
    });
  }

  /** PIN sıfırlama: PIN silinir, yeni tek kullanımlık etkinleştirme kodu üretilir (yalnız bu yanıtta) */
  @Post('giris-kartlari/:id/pin-sifirla')
  @HttpCode(200)
  resetPin(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { card, employee } = await this.ownCard(tx, ctx, id);
      if (card.status !== 'ACTIVE') throw new DomainError('İptal edilmiş kartın PIN’i sıfırlanamaz; yeni kart üretin', 'CARD_NOT_ACTIVE', 409);
      const code = core.activationCodeFrom(randomBytes(4));
      const expires = new Date(Date.now() + ACTIVATION_DAYS * 86400_000);
      await tx.staffLoginCard.update({ where: { id }, data: { pinHash: null, pinSetAt: null, activationHash: await hashSecret(code), activationExpiresAt: expires, failedCount: 0, lockedUntil: null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.pin_reset', entity: 'staff_login_card', entityId: id } });
      return { cardNo: card.cardNo, name: employee.fullName, activationCode: code, activationExpiresAt: expires.toISOString() };
    });
  }

  @Post('giris-kartlari/:id/kilidi-ac')
  @HttpCode(200)
  unlock(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const { card } = await this.ownCard(tx, ctx, id);
      if (card.status !== 'ACTIVE') throw new DomainError('Kart etkin değil', 'CARD_NOT_ACTIVE', 409);
      await tx.staffLoginCard.update({ where: { id }, data: { failedCount: 0, lockedUntil: null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.unlock', entity: 'staff_login_card', entityId: id } });
      return { ok: true };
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
      status: d.revokedAt ? 'REVOKED' : d.secretHash ? 'ACTIVE' : d.pairExpiresAt && d.pairExpiresAt > now ? 'PAIRING' : 'PAIR_EXPIRED',
      pairExpiresAt: d.pairExpiresAt?.toISOString() ?? null,
      pairedAt: d.pairedAt?.toISOString() ?? null,
      lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
      revokedAt: d.revokedAt?.toISOString() ?? null,
    }));
  }

  /** Yeni cihaz: 15 dakikalık tek kullanımlık eşleştirme bağlantısı (cihazda açılır) */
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
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_device.create', entity: 'branch_device', entityId: dev.id, data: { branchId: b.id, label: d.label } } });
      return { id: dev.id, branchName: b.name, label: d.label, path: `/sube/cihaz#e=${token}`, url: this.url(`/sube/cihaz#e=${token}`), expiresAt: expires.toISOString() };
    });
  }

  /** Yeniden eşleştirme: eski cihaz yetkisi hemen düşer, yeni 15 dakikalık bağlantı üretilir */
  @Post('sube-cihazlari/:id/yeniden-eslestir')
  @HttpCode(200)
  repair(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const dev = await tx.branchDevice.findUnique({ where: { id } });
      if (!dev) throw new NotFoundException({ message: 'Cihaz bulunamadı', code: 'NOT_FOUND' });
      const b = await this.ownBranch(tx, ctx, dev.branchId);
      if (dev.revokedAt) throw new DomainError('Yetkisi kaldırılmış cihaz yeniden eşleştirilmez; yeni cihaz ekleyin', 'DEVICE_REVOKED', 409);
      const token = randomBytes(32).toString('base64url');
      const expires = new Date(Date.now() + PAIR_MINUTES * 60_000);
      await tx.branchDevice.update({ where: { id }, data: { secretHash: null, pairHash: linkHash(token), pairExpiresAt: expires, pairedAt: null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_device.repair', entity: 'branch_device', entityId: id } });
      return { id, branchName: b.name, label: dev.label, path: `/sube/cihaz#e=${token}`, url: this.url(`/sube/cihaz#e=${token}`), expiresAt: expires.toISOString() };
    });
  }

  @Post('sube-cihazlari/:id/iptal')
  @HttpCode(200)
  revokeDevice(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.manage(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const dev = await tx.branchDevice.findUnique({ where: { id } });
      if (!dev) throw new NotFoundException({ message: 'Cihaz bulunamadı', code: 'NOT_FOUND' });
      await this.ownBranch(tx, ctx, dev.branchId);
      if (!dev.revokedAt) await tx.branchDevice.update({ where: { id }, data: { revokedAt: new Date(), revokedById: ctx.userId, pairHash: null, pairExpiresAt: null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_device.revoke', entity: 'branch_device', entityId: id } });
      return { ok: true };
    });
  }

  /** Şube kart politikası: kartla giriş yalnız vardiya penceresinde */
  @Put('sube-ayarlari/:branchId/kart-politikasi')
  policy(@Auth() ctx: AuthContext, @Param('branchId') branchId: string, @Body() body: unknown) {
    this.manage(ctx);
    uuid.parse(branchId);
    const d = PolicyDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.ownBranch(tx, ctx, branchId);
      await tx.branchSetting.upsert({ where: { tenantId_branchId: { tenantId: ctx.tenantId, branchId } }, create: { tenantId: ctx.tenantId, branchId, cardShiftOnly: d.cardShiftOnly, updatedById: ctx.userId }, update: { cardShiftOnly: d.cardShiftOnly, updatedById: ctx.userId, updatedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_setting.card_policy', entity: 'branch', entityId: branchId, data: d } });
      return { ok: true, cardShiftOnly: d.cardShiftOnly };
    });
  }

  // ------------------------------------------------------------ istatistikler

  /**
   * Giriş istatistikleri (kapsamdaki şubeler ve kapsamdaki kişiler). Şubesiz merkez girişleri yalnız kapsamı tüm grup
   * olan yöneticiye görünür. IP, cihaz çerezi, PIN veya belirteç hiçbir yanıtta yoktur.
   */
  @Get('giris-istatistikleri')
  stats(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = StatsQ.parse(q);
    const to = f.to ?? this.today();
    const from = f.from ?? core.addDaysIso(to, -29);
    if (from > to) throw new DomainError('Başlangıç bitişten sonra olamaz', 'INVALID_RANGE');
    if (core.addDaysIso(from, 366) < to) throw new DomainError('En çok 1 yıllık aralık seçilebilir', 'INVALID_RANGE');
    return this.db.tx(ctx, async (tx) => {
      const branches = await this.branchesInScope(tx, ctx);
      if (f.branchId && !branches.some((b) => b.id === f.branchId)) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
      const ids = f.branchId ? [f.branchId] : branches.map((b) => b.id);
      const rows = await tx.$queryRaw<{ method: core.LoginMethod; result: 'OK' | 'FAIL'; reason: string | null; branchId: string | null; deviceId: string | null; userId: string | null; employeeId: string | null; withinShift: boolean | null; durationMs: number | null; at: Date; day: string }[]>`
        SELECT method, result, reason, "branchId", "deviceId", "userId", "employeeId", "withinShift", "durationMs", at,
               to_char((at AT TIME ZONE 'UTC') AT TIME ZONE ${this.config.APP_TIMEZONE}, 'YYYY-MM-DD') AS day
        FROM login_event
        WHERE (at AT TIME ZONE 'UTC') AT TIME ZONE ${this.config.APP_TIMEZONE} >= ${from}::date
          AND (at AT TIME ZONE 'UTC') AT TIME ZONE ${this.config.APP_TIMEZONE} < (${to}::date + 1)
          AND ("branchId" = ANY(${ids}::uuid[]) ${!f.branchId && ctx.scope.all ? Prisma.sql`OR "branchId" IS NULL` : Prisma.empty})
        ORDER BY at DESC`;
      const s = core.loginStats(rows.map((r) => ({ method: r.method, result: r.result, reason: r.reason, branchId: r.branchId, withinShift: r.withinShift, durationMs: r.durationMs, day: r.day })));
      const brName = new Map(branches.map((b) => [b.id, b.name]));
      const recent = rows.slice(0, 50);
      const users = new Map((await tx.user.findMany({ where: { id: { in: [...new Set(recent.map((r) => r.userId).filter(Boolean) as string[])] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const devices = new Map((await tx.branchDevice.findMany({ where: { id: { in: [...new Set(recent.map((r) => r.deviceId).filter(Boolean) as string[])] } }, select: { id: true, label: true } })).map((d) => [d.id, d.label]));
      const cards = await tx.staffLoginCard.groupBy({ by: ['status'], _count: true, where: { employeeId: { in: (await tx.employee.findMany({ where: { active: true }, select: { id: true, businessId: true, branchId: true } })).filter((e) => inScope(ctx.scope, e.businessId, e.branchId) && (!f.branchId || e.branchId === f.branchId)).map((e) => e.id) } } });
      return {
        from,
        to,
        ...s,
        byMethod: s.byMethod.map((m) => ({ ...m, label: METHOD_LABEL[m.method] })),
        failReasons: s.failReasons.map((r) => ({ ...r, label: REASON_LABEL[r.reason] ?? r.reason })),
        byBranch: s.byBranch.map((b) => ({ ...b, branchName: brName.get(b.branchId) ?? '—' })).sort((a, b) => b.ok - a.ok),
        cards: Object.fromEntries(cards.map((c) => [c.status, c._count])),
        recent: recent.map((r) => ({ at: r.at.toISOString(), method: r.method, methodLabel: METHOD_LABEL[r.method], result: r.result, reason: r.reason ? (REASON_LABEL[r.reason] ?? r.reason) : null, name: r.userId ? (users.get(r.userId) ?? null) : null, branchName: r.branchId ? (brName.get(r.branchId) ?? null) : null, device: r.deviceId ? (devices.get(r.deviceId) ?? null) : null, withinShift: r.withinShift })),
        branches,
      };
    });
  }
}
