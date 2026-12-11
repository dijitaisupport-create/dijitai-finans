import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AuthContext, Permission, Role } from './context';

export const PUBLIC_KEY = 'public';
export const ROLES_KEY = 'roles';
export const PERMS_KEY = 'perms';

/** Kimlik doğrulama gerektirmeyen uç */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Ucun izin verdiği roller. Dekoratörsüz uçlar varsayılan olarak reddedilir. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const RequirePermission = (...p: Permission[]) => SetMetadata(PERMS_KEY, p);
/** Merkez ekibi (yönetici + finans çalışanı) */
export const CenterStaff = () => Roles('CENTER_ADMIN', 'FINANCE_STAFF');

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => ctx.switchToHttp().getRequest().auth);
