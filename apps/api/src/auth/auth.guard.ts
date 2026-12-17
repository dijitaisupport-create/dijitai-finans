import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService, COOKIE_NAME } from './auth.service';
import { LOCKED_OK_KEY, PERMS_KEY, PUBLIC_KEY, ROLES_KEY } from './decorators';
import { hasPermission, Permission, Role } from './context';

/**
 * Varsayılan olarak reddeder: her uç @Public veya @Roles ile açıkça işaretlenmeli.
 * Patron yalnız @Roles('OWNER') içeren özet uçlarına erişebilir.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const req = context.switchToHttp().getRequest();
    const token = req.cookies?.[COOKIE_NAME] ?? (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined);
    req.auth = await this.auth.verify(token, { allowLocked: !!this.reflector.getAllAndOverride<boolean>(LOCKED_OK_KEY, targets) });
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets);
    if (!roles || !roles.includes(req.auth.role)) {
      throw new ForbiddenException({ message: 'Bu sayfa için yetkiniz yok', code: 'FORBIDDEN' });
    }
    const perms = this.reflector.getAllAndOverride<Permission[]>(PERMS_KEY, targets) ?? [];
    for (const p of perms) {
      if (!hasPermission(req.auth, p)) throw new ForbiddenException({ message: 'Bu işlem ayrı izin gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: p } });
    }
    return true;
  }
}
