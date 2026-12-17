import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AuthContext, Permission, Role } from './context';

export const PUBLIC_KEY = 'public';
export const ROLES_KEY = 'roles';
export const PERMS_KEY = 'perms';
export const LOCKED_OK_KEY = 'lockedOk';

/** Kimlik doğrulama gerektirmeyen uç */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Ucun izin verdiği roller. Dekoratörsüz uçlar varsayılan olarak reddedilir. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const RequirePermission = (...p: Permission[]) => SetMetadata(PERMS_KEY, p);
/** Paket 09.23: ekran kilitliyken de çağrılabilen uç (kilit açma, çıkış, oturum durumu) */
export const AllowLocked = () => SetMetadata(LOCKED_OK_KEY, true);
/** Merkez ekibi (yönetici + finans çalışanı) */
export const CenterStaff = () => Roles('CENTER_ADMIN', 'FINANCE_STAFF');

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => ctx.switchToHttp().getRequest().auth);
