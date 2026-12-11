import { Injectable, UnauthorizedException, HttpException, HttpStatus, Inject } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { AppConfig, CONFIG } from '../config';
import { PrismaService } from '../common/prisma.service';
import { AuthContext, Permission, Role, ROLE_DEFAULT_PERMISSIONS } from './context';
import { DUMMY_HASH, verifyPassword } from './password';

interface TokenPayload {
  sub: string;
  tid: string;
  sv: number;
}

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

  async login(email: string, password: string, ip: string): Promise<{ token: string; ctx: AuthContext }> {
    const key = `${email.toLowerCase()}|${ip}`;
    this.throttle(key);
    const u = await this.db.findUserForLogin(email);
    const ok = await verifyPassword(password, u?.passwordHash ?? DUMMY_HASH);
    if (!u || !ok) this.fail(key);
    if (u.status !== 'ACTIVE') throw new UnauthorizedException({ message: 'Hesap kapalı. Merkez yöneticisine başvurun.', code: 'ACCOUNT_DISABLED' });
    const ctx = await this.loadContext(u.tenantId, u.id, u.scopeVersion);
    this.attempts.delete(key);
    const token = jwt.sign({ sub: u.id, tid: u.tenantId, sv: u.scopeVersion } satisfies TokenPayload, this.config.JWT_SECRET, {
      expiresIn: `${this.config.SESSION_HOURS}h`,
      algorithm: 'HS256',
    });
    return { token, ctx };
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
    return this.loadContext(p.tid, p.sub, p.sv);
  }

  private async loadContext(tenantId: string, userId: string, expectedVersion: number): Promise<AuthContext> {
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
      const permissions = Array.from(new Set([...ROLE_DEFAULT_PERMISSIONS[role], ...(role === 'OWNER' ? [] : (u.permissions as Permission[]))]));
      return { userId: u.id, tenantId, role, name: u.name, permissions, scope: { all, businessIds, branchIds } };
    });
  }
}
