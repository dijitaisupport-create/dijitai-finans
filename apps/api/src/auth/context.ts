import { Prisma } from '../generated/prisma/client';

export type Role = 'CENTER_ADMIN' | 'FINANCE_STAFF' | 'OWNER' | 'BRANCH_STAFF';
export type Permission = 'approve' | 'payroll' | 'import' | 'period_close' | 'manage_users' | 'documents' | 'informal_cash' | 'partners' | 'branch_manager' | 'branch_cash';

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
  /** Şube personelinin oturumdaki şubesi (QR bağlantısından veya tek şubesinden) */
  branchId?: string | null;
  /** Paket 09.23: oturumun açılış yolu (kart, geçiş anahtarı, parola) ve yetkili şube cihazı */
  via?: 'PASSWORD' | 'CARD' | 'PASSKEY';
  deviceId?: string | null;
  /** Paket 09.23: oturum kaydı, ekran kilidi ve kart oturumunda yönetici ek doğrulaması */
  sessionId?: string | null;
  locked?: boolean;
  stepUpAvailable?: boolean;
}

/** Rol varsayılan izinleri. Patron rolüne hiçbir işlem izni otomatik verilmez. */
export const ROLE_DEFAULT_PERMISSIONS: Record<Role, Permission[]> = {
  CENTER_ADMIN: ['approve', 'payroll', 'import', 'period_close', 'manage_users', 'documents', 'informal_cash', 'partners'],
  FINANCE_STAFF: ['import'],
  OWNER: [],
  BRANCH_STAFF: [],
};

/**
 * Paket 09.9: Şube Yöneticisi yetki profili (şube personeli + kendi şubesinin ekibi, vardiyası, çalışma kayıtları).
 * Maaş, başka şube, kullanıcı yetkisi, merkez onayı ve kendi masrafını kesinleştirme bu profile dahil değildir.
 */
/** Paket 09.30: kasa vardiyası, gün sonu, kasa devri, nakit teslimi ve kasadan masraf yalnız kasa yetkili şube personelinde */
export function hasBranchCash(ctx: Pick<AuthContext, 'role' | 'permissions'>): boolean {
  return ctx.role === 'BRANCH_STAFF' && ctx.permissions.includes('branch_cash');
}

export function isBranchManager(ctx: Pick<AuthContext, 'role' | 'permissions'>): boolean {
  return ctx.role === 'BRANCH_STAFF' && ctx.permissions.includes('branch_manager');
}

export function hasPermission(ctx: AuthContext, p: Permission): boolean {
  if (ctx.role === 'OWNER' || ctx.role === 'BRANCH_STAFF') return false;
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

/** Belgesiz (faturasız) kasaların defteri, hareket ayrıntısı ve kaydı ayrı izin ister. Toplam rakamlar herkes için aynıdır. */
export function canSeeInformal(ctx: Pick<AuthContext, 'role'> & { permissions?: Permission[] }): boolean {
  return ctx.role !== 'OWNER' && ctx.role !== 'BRANCH_STAFF' && !!ctx.permissions?.includes('informal_cash');
}

/** İzin yoksa belgesiz kasaya dokunan kayıtları listeden çıkaran koşul (journal takma adı) */
export function informalFilter(ctx: AuthContext, journalAlias = 'j'): Prisma.Sql {
  if (canSeeInformal(ctx)) return Prisma.sql`TRUE`;
  const j = Prisma.raw(`${journalAlias}.id`);
  return Prisma.sql`NOT EXISTS (SELECT 1 FROM journal_line ix JOIN money_account ia ON ia.id = ix."moneyAccountId" AND ia."tenantId" = ix."tenantId" WHERE ix."journalId" = ${j} AND ia.informal)`;
}
