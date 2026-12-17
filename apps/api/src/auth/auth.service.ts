import { Injectable, UnauthorizedException, HttpException, HttpStatus, Inject } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { createHash } from 'node:crypto';
import { AppConfig, CONFIG } from '../config';
import { PrismaService } from '../common/prisma.service';
import { AuthContext, Permission, Role, ROLE_DEFAULT_PERMISSIONS } from './context';
import { DUMMY_HASH, hashPassword, verifyPassword } from './password';

interface TokenPayload {
  sub: string;
  tid: string;
  sv: number;
  /** Şube personeli: QR bağlantısıyla seçilen şube */
  br?: string;
  /** Paket 09.23: yetkili şube cihazı (iptal edilirse oturum kapanır) */
  dv?: string;
  /** Paket 09.23: kişisel kart (iptal/kayıp olursa oturum kapanır) */
  cd?: string;
  /** Açılış yolu: c kart, k geçiş anahtarı; yoksa parola */
  m?: 'c' | 'k';
}

export interface SessionExtras {
  dv?: string;
  cd?: string;
  m?: 'c' | 'k';
  hours?: number;
}

/** Paket 09.23: giriş olayı (IP, parola, PIN veya belirteç yazılmaz) */
export interface LoginEventInput {
  tenantId: string;
  userId?: string | null;
  employeeId?: string | null;
  branchId?: string | null;
  deviceId?: string | null;
  cardId?: string | null;
  method: 'PASSWORD' | 'CARD' | 'PASSKEY';
  result: 'OK' | 'FAIL';
  reason?: string | null;
  withinShift?: boolean | null;
  durationMs?: number | null;
}

export const DEVICE_COOKIE = 'dfk_cihaz';

export interface DeviceRow {
  id: string;
  tenantId: string;
  branchId: string;
  branchName: string;
  label: string;
  valid: boolean;
}

export const linkHash = (token: string) => createHash('sha256').update(token).digest('hex');

export const COOKIE_NAME = 'dfk_oturum';

@Injectable()
export class AuthService {
  private attempts = new Map<string, { count: number; until: number }>();

  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private throttle(key: string) {
    const a = this.attempts.get(key);
    if (a && a.count >= 5 && a.until > Date.now()) {
      throw new HttpException({ message: 'Çok fazla başarısız deneme. 5 dakika sonra tekrar deneyin.', code: 'RATE_LIMIT' }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private fail(key: string): never {
    const a = this.attempts.get(key);
    const count = a && a.until > Date.now() ? a.count + 1 : 1;
    this.attempts.set(key, { count, until: Date.now() + 5 * 60_000 });
    throw new UnauthorizedException({ message: 'E-posta veya parola hatalı', code: 'INVALID_CREDENTIALS' });
  }

  /** QR bağlantısını doğrular (müşteri bağlamı olmadan, yalnız şube adı ve geçerlilik) */
  async lookupLink(token: string) {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return null;
    const rows = await this.db.client.$queryRaw<{ id: string; tenantId: string; branchId: string; branchName: string; valid: boolean }[]>`SELECT * FROM branch_link_lookup(${linkHash(token)})`;
    return rows[0] ?? null;
  }

  /** Paket 09.19: hesap daveti (müşteri bağlamı olmadan; yalnız ad ve geçerlilik) */
  async lookupInvite(token: string) {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return null;
    const rows = await this.db.client.$queryRaw<{ id: string; tenantId: string; userId: string; userName: string; valid: boolean }[]>`SELECT * FROM user_invite_lookup(${linkHash(token)})`;
    return rows[0] ?? null;
  }

  /** Davetle ilk parola: tek kullanımlık; açık oturumlar kapanır. Parola günlüğe yazılmaz. */
  async acceptInvite(token: string, password: string) {
    const inv = await this.lookupInvite(token);
    if (!inv || !inv.valid) throw new UnauthorizedException({ message: 'Davet bağlantısı geçersiz, kullanılmış veya süresi dolmuş. Merkez yöneticisinden yeni bağlantı isteyin.', code: 'INVITE_INVALID' });
    const passwordHash = await hashPassword(password);
    await this.db.tx({ tenantId: inv.tenantId, userId: inv.userId }, async (tx) => {
      const used = await tx.userInvite.updateMany({ where: { id: inv.id, usedAt: null, revokedAt: null }, data: { usedAt: new Date() } });
      if (!used.count) throw new UnauthorizedException({ message: 'Davet bağlantısı zaten kullanılmış', code: 'INVITE_INVALID' });
      await tx.user.update({ where: { id: inv.userId }, data: { passwordHash, scopeVersion: { increment: 1 } } });
      await tx.auditLog.create({ data: { tenantId: inv.tenantId, userId: inv.userId, action: 'user.invite_accepted', entity: 'user', entityId: inv.userId } });
    });
    return { ok: true };
  }

  /** Paket 09.23: yetkili şube cihazı çerezini doğrular (müşteri bağlamı olmadan; yalnız özet eşleşmesi) */
  async lookupDevice(secret: string | undefined): Promise<DeviceRow | null> {
    if (!secret || !/^[A-Za-z0-9_-]{32,64}$/.test(secret)) return null;
    const rows = await this.db.client.$queryRaw<DeviceRow[]>`SELECT * FROM branch_device_lookup(${linkHash(secret)})`;
    const d = rows[0];
    return d && d.valid ? d : null;
  }

  /** Giriş olayını yazar; hata olursa girişi bozmaz (istatistik ikincildir) */
  async recordLogin(e: LoginEventInput) {
    try {
      await this.db.tx({ tenantId: e.tenantId, userId: e.userId ?? undefined }, (tx) =>
        tx.loginEvent.create({ data: { tenantId: e.tenantId, userId: e.userId ?? null, employeeId: e.employeeId ?? null, branchId: e.branchId ?? null, deviceId: e.deviceId ?? null, cardId: e.cardId ?? null, method: e.method, result: e.result, reason: e.reason ?? null, withinShift: e.withinShift ?? null, durationMs: e.durationMs == null ? null : Math.max(0, Math.min(600000, Math.round(e.durationMs))) } }),
      );
    } catch {
      /* istatistik yazılamadıysa giriş sürer */
    }
  }

  /** Oturum belirteci (yalnız sunucu imzalı JWT; çerezde httpOnly) */
  issue(tenantId: string, userId: string, scopeVersion: number, br: string | undefined, extra: SessionExtras = {}): string {
    const { hours, ...claims } = extra;
    return jwt.sign({ sub: userId, tid: tenantId, sv: scopeVersion, ...(br ? { br } : {}), ...claims } satisfies TokenPayload, this.config.JWT_SECRET, {
      expiresIn: `${hours ?? this.config.SESSION_HOURS}h`,
      algorithm: 'HS256',
    });
  }

  /** Kullanıcının giriş için gereken alanları (müşteri bağlamında) */
  async userForSession(tenantId: string, userId: string) {
    return this.db.tx({ tenantId, userId }, (tx) => tx.user.findUnique({ where: { id: userId }, select: { id: true, tenantId: true, role: true, status: true, scopeVersion: true } }));
  }

  async login(email: string, password: string, ip: string, linkToken?: string, deviceSecret?: string, durationMs?: number): Promise<{ token: string; ctx: AuthContext }> {
    const key = `${email.toLowerCase()}|${ip}`;
    this.throttle(key);
    const u = await this.db.findUserForLogin(email);
    const ok = await verifyPassword(password, u?.passwordHash ?? DUMMY_HASH);
    if (u && !ok) await this.recordLogin({ tenantId: u.tenantId, userId: u.id, method: 'PASSWORD', result: 'FAIL', reason: 'PASSWORD_WRONG' });
    if (!u || !ok) this.fail(key);
    if (u.status !== 'ACTIVE') {
      await this.recordLogin({ tenantId: u.tenantId, userId: u.id, method: 'PASSWORD', result: 'FAIL', reason: 'ACCOUNT_DISABLED' });
      throw new UnauthorizedException({ message: 'Hesap kapalı. Merkez yöneticisine başvurun.', code: 'ACCOUNT_DISABLED' });
    }
    let br: string | undefined;
    let dv: string | undefined;
    if (u.role === 'BRANCH_STAFF') {
      const device = linkToken ? null : await this.lookupDevice(deviceSecret);
      const r = await this.branchForLogin(u.tenantId, u.id, linkToken, device);
      br = r.branchId;
      dv = r.deviceId;
    }
    const ctx = await this.loadContext(u.tenantId, u.id, u.scopeVersion, br, dv);
    this.attempts.delete(key);
    await this.recordLogin({ tenantId: u.tenantId, userId: u.id, branchId: br ?? null, deviceId: dv ?? null, method: 'PASSWORD', result: 'OK', durationMs });
    return { token: this.issue(u.tenantId, u.id, u.scopeVersion, br, dv ? { dv } : {}), ctx };
  }

  /**
   * Şube personeli girişinde şube: QR bağlantısı verildiyse o şube (kullanıcının kapsamında olmalı); yoksa tek şubesi.
   * Şube ayarında "QR zorunlu" ise bağlantısız giriş reddedilir.
   */
  async branchForLogin(tenantId: string, userId: string, linkToken?: string, device?: DeviceRow | null): Promise<{ branchId?: string; deviceId?: string }> {
    const link = linkToken ? await this.lookupLink(linkToken) : null;
    if (linkToken && (!link || !link.valid || link.tenantId !== tenantId)) throw new UnauthorizedException({ message: 'Şube giriş bağlantısı geçersiz veya süresi dolmuş. Merkezden yeni bağlantı isteyin.', code: 'LINK_INVALID' });
    return this.db.tx({ tenantId, userId }, async (tx) => {
      const scopes = await tx.userScope.findMany({ where: { userId }, select: { branchId: true } });
      const mine = scopes.map((s) => s.branchId).filter(Boolean) as string[];
      if (link) {
        if (!mine.includes(link.branchId)) throw new UnauthorizedException({ message: 'Bu şubede çalışma yetkiniz yok. Merkez yöneticisine başvurun.', code: 'BRANCH_NOT_ALLOWED' });
        await tx.branchAccessLink.update({ where: { id: link.id }, data: { lastUsedAt: new Date(), useCount: { increment: 1 } } });
        return { branchId: link.branchId };
      }
      // Paket 09.23: yetkili şube cihazı QR bağlantısı yerine geçer (yalnız aynı müşteri ve kullanıcının kapsamındaki şube)
      if (device && device.tenantId === tenantId && mine.includes(device.branchId)) {
        await tx.branchDevice.update({ where: { id: device.id }, data: { lastSeenAt: new Date() } });
        return { branchId: device.branchId, deviceId: device.id };
      }
      const settings = await tx.branchSetting.findMany({ where: { branchId: { in: mine } }, select: { branchId: true, requireQr: true } });
      const open = mine.filter((b) => !settings.find((x) => x.branchId === b)?.requireQr);
      if (!open.length) throw new UnauthorizedException({ message: 'Bu şubeye giriş, şubedeki QR bağlantısıyla veya yetkili şube cihazından yapılır.', code: 'QR_REQUIRED' });
      return { branchId: open.length === 1 ? open[0] : undefined };
    });
  }

  /** Her istekte kullanıcı, durum ve kapsam sürümü veritabanından doğrulanır */
  async verify(token: string | undefined): Promise<AuthContext> {
    if (!token) throw new UnauthorizedException({ message: 'Oturum gerekli', code: 'UNAUTHORIZED' });
    let p: TokenPayload;
    try {
      p = jwt.verify(token, this.config.JWT_SECRET, { algorithms: ['HS256'] }) as unknown as TokenPayload;
    } catch {
      throw new UnauthorizedException({ message: 'Oturum süresi doldu, tekrar giriş yapın', code: 'SESSION_EXPIRED' });
    }
    return this.loadContext(p.tid, p.sub, p.sv, p.br, p.dv, p.cd, p.m);
  }

  async loadContext(tenantId: string, userId: string, expectedVersion: number, br?: string, dv?: string, cd?: string, m?: 'c' | 'k'): Promise<AuthContext> {
    return this.db.tx({ tenantId, userId }, async (tx) => {
      // Paket 09.23: cihaz veya kart iptal edildiyse bu oturum hemen kapanır
      if (dv) {
        const d = await tx.branchDevice.findUnique({ where: { id: dv }, select: { revokedAt: true, branchId: true, secretHash: true } });
        if (!d || d.revokedAt || !d.secretHash || (br && d.branchId !== br)) throw new UnauthorizedException({ message: 'Şube cihazının yetkisi kaldırıldı. Tekrar giriş yapın.', code: 'DEVICE_REVOKED' });
      }
      if (cd) {
        const c = await tx.staffLoginCard.findUnique({ where: { id: cd }, select: { status: true, userId: true } });
        if (!c || c.status !== 'ACTIVE' || c.userId !== userId) throw new UnauthorizedException({ message: 'Giriş kartı iptal edildi. Merkez yöneticisine başvurun.', code: 'CARD_REVOKED' });
      }
      const via = m === 'c' ? ('CARD' as const) : m === 'k' ? ('PASSKEY' as const) : ('PASSWORD' as const);
      const u = await tx.user.findUnique({ where: { id: userId }, include: { scopes: true } });
      if (!u || u.tenantId !== tenantId || u.status !== 'ACTIVE') {
        throw new UnauthorizedException({ message: 'Hesap kapalı veya bulunamadı', code: 'ACCOUNT_DISABLED' });
      }
      if (u.scopeVersion !== expectedVersion) {
        throw new UnauthorizedException({ message: 'Yetkileriniz değişti, tekrar giriş yapın', code: 'SCOPE_CHANGED' });
      }
      const role = u.role as Role;
      const businessIds = u.scopes.filter((s) => s.businessId && !s.branchId).map((s) => s.businessId!);
      const branchIds = u.scopes.filter((s) => s.branchId).map((s) => s.branchId!);
      const all = role === 'CENTER_ADMIN' && u.scopes.length === 0;
      if (!all && businessIds.length === 0 && branchIds.length === 0) {
        // Kapsamı belirlenmemiş hesap kapalıdır (özellikle Patron)
        throw new UnauthorizedException({ message: 'Hesabınız için görüntüleme kapsamı tanımlanmamış. Merkez yöneticisine başvurun.', code: 'NO_SCOPE' });
      }
      if (role === 'BRANCH_STAFF') {
        // Şube personeli yalnız şube kapsamıyla çalışır; oturum şubesi hâlâ kapsamında olmalı
        if (businessIds.length || !branchIds.length) throw new UnauthorizedException({ message: 'Şube personeli hesabının şube kapsamı geçersiz. Merkez yöneticisine başvurun.', code: 'NO_SCOPE' });
        if (br && !branchIds.includes(br)) throw new UnauthorizedException({ message: 'Yetkileriniz değişti, tekrar giriş yapın', code: 'SCOPE_CHANGED' });
        const active = br ?? (branchIds.length === 1 ? branchIds[0] : null);
        // Paket 09.9: şube personeline yalnız "şube yöneticisi" profili verilebilir (merkez işlem izni verilmez)
        const permissions: Permission[] = (u.permissions as Permission[]).includes('branch_manager') ? ['branch_manager'] : [];
        return { userId: u.id, tenantId, role, name: u.name, permissions, scope: { all: false, businessIds: [], branchIds: active ? [active] : branchIds }, branchId: active, via, deviceId: dv ?? null };
      }
      if (cd) throw new UnauthorizedException({ message: 'Kartla giriş yalnız şube personeli içindir', code: 'CARD_ROLE' });
      const permissions = Array.from(new Set([...ROLE_DEFAULT_PERMISSIONS[role], ...(role === 'OWNER' ? [] : (u.permissions as Permission[]))]));
      return { userId: u.id, tenantId, role, name: u.name, permissions, scope: { all, businessIds, branchIds }, via, deviceId: dv ?? null };
    });
  }
}
