import { Prisma } from '../generated/prisma/client';

export type Role = 'CENTER_ADMIN' | 'FINANCE_STAFF' | 'OWNER';
export type Permission = 'approve' | 'payroll' | 'import' | 'period_close' | 'manage_users' | 'documents';

export interface Scope {
  /** Tüm grup (yalnız kapsam kaydı olmayan merkez yöneticisi) */
  all: boolean;
  businessIds: string[];
  branchIds: string[];
}

export interface AuthContext {
  userId: string;
  tenantId: string;
  role: Role;
  name: string;
  permissions: Permission[];
  scope: Scope;
}

/** Rol varsayılan izinleri. Patron rolüne hiçbir işlem izni otomatik verilmez. */
export const ROLE_DEFAULT_PERMISSIONS: Record<Role, Permission[]> = {
  CENTER_ADMIN: ['approve', 'payroll', 'import', 'period_close', 'manage_users', 'documents'],
  FINANCE_STAFF: ['import'],
  OWNER: [],
};

export function hasPermission(ctx: AuthContext, p: Permission): boolean {
  if (ctx.role === 'OWNER') return false;
  return ctx.permissions.includes(p);
}

/** journal_line (veya businessId/branchId içeren tablo) için kapsam filtresi */
export function scopeFilter(scope: Scope, alias = 'l'): Prisma.Sql {
  if (scope.all) return Prisma.sql`TRUE`;
  const biz = Prisma.raw(`${alias}."businessId"`);
  const br = Prisma.raw(`${alias}."branchId"`);
  return Prisma.sql`(${biz} = ANY(${scope.businessIds}::uuid[]) OR ${br} = ANY(${scope.branchIds}::uuid[]))`;
}

export function canSeeBusiness(scope: Scope, businessId: string): boolean {
  return scope.all || scope.businessIds.includes(businessId);
}

/** İşletme veya şube düzeyinde yazma/okuma kontrolü */
export function inScope(scope: Scope, businessId: string, branchId?: string | null): boolean {
  if (scope.all || scope.businessIds.includes(businessId)) return true;
  return !!branchId && scope.branchIds.includes(branchId);
}
