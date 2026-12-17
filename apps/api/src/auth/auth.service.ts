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

  async login(email: string, password: string, ip: string, linkToken?: string): Promise<{ token: string; ctx: AuthContext }> {
    const key = `${email.toLowerCase()}|${ip}`;
    this.throttle(key);
    const u = await this.db.findUserForLogin(email);
    const ok = await verifyPassword(password, u?.passwordHash ?? DUMMY_HASH);
    if (!u || !ok) this.fail(key);
    if (u.status !== 'ACTIVE') throw new UnauthorizedException({ message: 'Hesap kapalı. Merkez yöneticisine başvurun.', code: 'ACCOUNT_DISABLED' });
    let br: string | undefined;
    if (u.role === 'BRANCH_STAFF') br = await this.branchForLogin(u.tenantId, u.id, linkToken);
    const ctx = await this.loadContext(u.tenantId, u.id, u.scopeVersion, br);
    this.attempts.delete(key);
    const token = jwt.sign({ sub: u.id, tid: u.tenantId, sv: u.scopeVersion, ...(br ? { br } : {}) } satisfies TokenPayload, this.config.JWT_SECRET, {
      expiresIn: `${this.config.SESSION_HOURS}h`,
      algorithm: 'HS256',
    });
    return { token, ctx };
  }

  /**
   * Şube personeli girişinde şube: QR bağlantısı verildiyse o şube (kullanıcının kapsamında olmalı); yoksa tek şubesi.
   * Şube ayarında "QR zorunlu" ise bağlantısız giriş reddedilir.
   */
  private async branchForLogin(tenantId: string, userId: string, linkToken?: string): Promise<string | undefined> {
    const link = linkToken ? await this.lookupLink(linkToken) : null;
    if (linkToken && (!link || !link.valid || link.tenantId !== tenantId)) throw new UnauthorizedException({ message: 'Şube giriş bağlantısı geçersiz veya süresi dolmuş. Merkezden yeni bağlantı isteyin.', code: 'LINK_INVALID' });
    return this.db.tx({ tenantId, userId }, async (tx) => {
      const scopes = await tx.userScope.findMany({ where: { userId }, select: { branchId: true } });
      const mine = scopes.map((s) => s.branchId).filter(Boolean) as string[];
      if (link) {
        if (!mine.includes(link.branchId)) throw new UnauthorizedException({ message: 'Bu şubede çalışma yetkiniz yok. Merkez yöneticisine başvurun.', code: 'BRANCH_NOT_ALLOWED' });
        await tx.branchAccessLink.update({ where: { id: link.id }, data: { lastUsedAt: new Date(), useCount: { increment: 1 } } });
        return link.branchId;
      }
      const settings = await tx.branchSetting.findMany({ where: { branchId: { in: mine } }, select: { branchId: true, requireQr: true } });
      const open = mine.filter((b) => !settings.find((x) => x.branchId === b)?.requireQr);
      if (!open.length) throw new UnauthorizedException({ message: 'Bu şubeye giriş, şubedeki QR bağlantısıyla yapılır.', code: 'QR_REQUIRED' });
      return open.length === 1 ? open[0] : undefined;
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
    return this.loadContext(p.tid, p.sub, p.sv, p.br);
  }

  private async loadContext(tenantId: string, userId: string, expectedVersion: number, br?: string): Promise<AuthContext> {
    return this.db.tx({ tenantId, userId }, async (tx) => {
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
        return { userId: u.id, tenantId, role, name: u.name, permissions, scope: { all: false, businessIds: [], branchIds: active ? [active] : branchIds }, branchId: active };
      }
      const permissions = Array.from(new Set([...ROLE_DEFAULT_PERMISSIONS[role], ...(role === 'OWNER' ? [] : (u.permissions as Permission[]))]));
      return { userId: u.id, tenantId, role, name: u.name, permissions, scope: { all, businessIds, branchIds } };
    });
  }
}
