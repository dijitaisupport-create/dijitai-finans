import { Body, Controller, Get, NotFoundException, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { uuid } from '../common/validate';
import { Auth, Roles, RequirePermission } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { hashPassword } from '../auth/password';
import { endSessionsTx } from '../auth/auth.service';
import { closeQuickLoginForEmployee } from '../auth/quick-login.service';
import { randomBytes } from 'node:crypto';
import { linkHash } from '../auth/auth.service';
import { assertQuota } from '../common/quota';

const ScopeEntry = z.object({ businessId: uuid.optional(), branchId: uuid.optional() }).refine((v) => v.businessId || v.branchId, 'İşletme veya şube seçin');
export const PermissionEnum = z.enum(['approve', 'payroll', 'import', 'period_close', 'manage_users', 'documents', 'informal_cash', 'partners', 'branch_manager', 'branch_cash']);
const CreateDto = z.object({
  email: z.string().email(),
  name: z.string().trim().min(2).max(80),
  role: z.enum(['CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER', 'BRANCH_STAFF']),
  password: z.string().min(10, 'Parola en az 10 karakter'),
  permissions: z.array(PermissionEnum).default([]),
  scopes: z.array(ScopeEntry).default([]),
});
const UpdateDto = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  role: z.enum(['CENTER_ADMIN', 'FINANCE_STAFF']).optional(),
  permissions: z.array(PermissionEnum).optional(),
  scopes: z.array(ScopeEntry).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
});
/** Şube personeli: yalnız şube kapsamı (en az bir şube); merkez işlem izni verilmez, yalnız "Şube yöneticisi" profili */
export function branchStaffRules(permissions: string[], scopes: { businessId?: string; branchId?: string }[]) {
  if (permissions.some((p) => p !== 'branch_manager' && p !== 'branch_cash')) throw new DomainError('Şube personeline merkez işlem izni verilemez', 'BRANCH_NO_PERMISSIONS');
  if (!scopes.length || scopes.some((s) => !s.branchId || s.businessId)) throw new DomainError('Şube personeli için yalnız şube seçin (en az bir şube)', 'BRANCH_SCOPE_REQUIRED');
}
/**
 * Pilot kuralı (21.12.2026): kasa vardiyası açma ve kasa teslim alma (branch_cash), şube yönetimi (branch_manager),
 * masraf onaylama ve finansal işlem kesinleştirme (approve) ile kullanıcı yönetimi (manage_users) yalnız merkez
 * yöneticisi tarafından verilir. Yeni hesaplarda bu izinler varsayılan olarak kapalıdır; var olan hesaplar değişmez.
 */
export const SENSITIVE_PERMISSIONS = ['branch_cash', 'branch_manager', 'approve', 'manage_users'] as const;
export function assertCanGrant(ctx: Pick<AuthContext, 'role'>, next: readonly string[], before: readonly string[] = []) {
  const added = next.filter((p) => !before.includes(p) && (SENSITIVE_PERMISSIONS as readonly string[]).includes(p));
  if (added.length && ctx.role !== 'CENTER_ADMIN') throw new DomainError('Kasa, şube yönetimi, onay ve kullanıcı yönetimi izinlerini yalnız merkez yöneticisi verebilir', 'GRANT_ADMIN_ONLY', 403);
}
export function assertRoleAllows(role: string, permissions: readonly string[]) {
  if (role === 'FINANCE_STAFF' && permissions.includes('manage_users')) throw new DomainError('Finans çalışanına kullanıcı yönetimi izni verilemez', 'FINANCE_NO_MANAGE_USERS');
}
const LimitDto = z.object({ limit: z.union([z.null(), z.string().trim().regex(/^\d{1,15}(\.\d{1,2})?$/, 'Limit tutarını sayı olarak girin (ör. 25000)')]) });
const PasswordDto = z.object({ password: z.string().min(10, 'Parola en az 10 karakter').max(200) });

/** Kullanıcı ve yetki yönetimi. Kapsam/izin değişince scopeVersion artar ve eski oturumlar düşer. */
@Controller('kullanicilar')
export class UsersController {
  constructor(private readonly db: PrismaService) {}

  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) =>
      (await tx.user.findMany({ include: { scopes: true }, orderBy: { name: 'asc' } })).map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        status: u.status,
        permissions: u.permissions,
        approvalLimit: u.approvalLimit == null ? null : u.approvalLimit.toFixed(2),
        scopes: u.scopes.map((s) => ({ businessId: s.businessId, branchId: s.branchId })),
      })),
    );
  }

  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @Post()
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = CreateDto.parse(body);
    if (dto.role === 'OWNER' && dto.permissions.length) throw new DomainError('Patron rolüne işlem izni verilemez', 'OWNER_NO_PERMISSIONS');
    assertCanGrant(ctx, dto.permissions);
    assertRoleAllows(dto.role, dto.permissions);
    if (dto.role === 'BRANCH_STAFF') branchStaffRules(dto.permissions, dto.scopes);
    else if (dto.permissions.includes('branch_manager') || dto.permissions.includes('branch_cash')) throw new DomainError('Şube yöneticisi profili yalnız şube personeline verilir', 'BRANCH_MANAGER_ROLE');
    return this.db.tx(ctx, async (tx) => {
      await this.checkScopes(tx, dto.scopes);
      if (await tx.user.findUnique({ where: { email: dto.email.toLowerCase() }, select: { id: true } })) throw new DomainError('Bu e-posta ile bir hesap zaten var', 'EMAIL_TAKEN', 409);
      const passwordHash = await hashPassword(dto.password);
      await assertQuota(tx, 'activeUser');
      const u = await tx.user.create({ data: { tenantId: ctx.tenantId, email: dto.email.toLowerCase(), name: dto.name, role: dto.role, passwordHash, permissions: dto.permissions, scopes: { create: dto.scopes.map((s) => ({ businessId: s.businessId ?? null, branchId: s.branchId ?? null })) } } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'user.create', entity: 'user', entityId: u.id, data: { role: dto.role, scopes: dto.scopes.length } } });
      return { id: u.id, active: dto.role === 'CENTER_ADMIN' || dto.scopes.length > 0 };
    });
  }

  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @Put(':id')
  update(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = UpdateDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const u = await tx.user.findUnique({ where: { id } });
      if (!u) throw new NotFoundException({ message: 'Kullanıcı bulunamadı', code: 'NOT_FOUND' });
      if (u.role === 'OWNER' && dto.permissions?.length) throw new DomainError('Patron rolüne işlem izni verilemez', 'OWNER_NO_PERMISSIONS');
      if (dto.role && u.role === 'OWNER') throw new DomainError('Patron hesabının rolü değiştirilemez; gerekirse yeni hesap açın', 'OWNER_ROLE_FIXED');
      if (dto.role && u.role === 'BRANCH_STAFF') throw new DomainError('Şube personeli hesabının rolü değiştirilemez; gerekirse yeni hesap açın', 'BRANCH_ROLE_FIXED');
      if (u.role === 'BRANCH_STAFF') branchStaffRules(dto.permissions ?? [], dto.scopes ?? [{ branchId: 'x' }]);
      else if (dto.permissions?.includes('branch_manager') || dto.permissions?.includes('branch_cash')) throw new DomainError('Şube yöneticisi profili yalnız şube personeline verilir', 'BRANCH_MANAGER_ROLE');
      if (dto.permissions) assertCanGrant(ctx, dto.permissions, u.permissions);
      assertRoleAllows(dto.role ?? u.role, dto.permissions ?? u.permissions);
      if (dto.scopes) await this.checkScopes(tx, dto.scopes);
      // Kendini kilitleme ve son yöneticiyi kaybetme koruması (merkez yöneticisi rol gereği tüm izinlere sahiptir)
      const stillAdmin = (dto.role ?? u.role) === 'CENTER_ADMIN' && (dto.status ?? u.status) === 'ACTIVE';
      if (id === ctx.userId && !stillAdmin) throw new DomainError('Kendi yönetici rolünüzü kaldıramaz veya hesabınızı kapatamazsınız', 'SELF_LOCKOUT');
      if (!stillAdmin && u.role === 'CENTER_ADMIN' && u.status === 'ACTIVE') {
        const others = await tx.user.count({ where: { id: { not: id }, role: 'CENTER_ADMIN', status: 'ACTIVE' } });
        if (!others) throw new DomainError('En az bir etkin merkez yöneticisi kalmalı', 'LAST_ADMIN');
      }
      if (dto.scopes) {
        await tx.userScope.deleteMany({ where: { userId: id } });
        await tx.userScope.createMany({ data: dto.scopes.map((s) => ({ tenantId: ctx.tenantId, userId: id, businessId: s.businessId ?? null, branchId: s.branchId ?? null })) });
      }
      if (dto.status === 'ACTIVE' && u.status !== 'ACTIVE') await assertQuota(tx, 'activeUser');
      await tx.user.update({ where: { id }, data: { name: dto.name, role: dto.role, permissions: dto.permissions ?? undefined, status: dto.status ?? undefined, scopeVersion: { increment: 1 } } });
      // Paket 09.23: yetki değişikliği açık oturumları sunucuda da kapatır; kapatılan hesap veya
      // şube personeli dışına çıkan rol için hızlı giriş kartı kalıcı iptal edilir.
      await endSessionsTx(tx, { tenantId: ctx.tenantId, userId: id }, 'ROLE_CHANGED', ctx.userId);
      if ((dto.status ?? u.status) !== 'ACTIVE' || (dto.role ?? u.role) !== 'BRANCH_STAFF') {
        const emp = await tx.employee.findFirst({ where: { userId: id }, select: { id: true } });
        if (emp) await closeQuickLoginForEmployee(tx, ctx.tenantId, emp.id, ctx.userId, 'MANUAL');
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'user.update', entity: 'user', entityId: id, data: dto } });
      return { ok: true };
    });
  }

  /** Yönetici geçici parola belirler; kullanıcının açık oturumları kapanır. Parola günlüklere yazılmaz. */
  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @Put(':id/parola')
  resetPassword(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const { password } = PasswordDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const u = await tx.user.findUnique({ where: { id } });
      if (!u) throw new NotFoundException({ message: 'Kullanıcı bulunamadı', code: 'NOT_FOUND' });
      await tx.user.update({ where: { id }, data: { passwordHash: await hashPassword(password), scopeVersion: { increment: 1 } } });
      await endSessionsTx(tx, { tenantId: ctx.tenantId, userId: id }, 'PASSWORD_RESET', ctx.userId);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'user.password_reset', entity: 'user', entityId: id } });
      return { ok: true };
    });
  }

  /** F10: tutar bazlı onay limiti. null = sınırsız. Limit her işlemde kullanıcı kaydından okunur; oturum düşürmeye gerek yok. */
  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @Put(':id/onay-limiti')
  setApprovalLimit(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const { limit } = LimitDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const u = await tx.user.findUnique({ where: { id } });
      if (!u) throw new NotFoundException({ message: 'Kullanıcı bulunamadı', code: 'NOT_FOUND' });
      if (u.role === 'OWNER') throw new DomainError('Patron hesabı işlem onaylamaz; onay limiti verilmez', 'OWNER_NO_PERMISSIONS');
      const before = u.approvalLimit == null ? null : u.approvalLimit.toFixed(2);
      const after = limit == null ? null : Number(limit).toFixed(2);
      await tx.user.update({ where: { id }, data: { approvalLimit: after } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'user.approval_limit', entity: 'user', entityId: id, data: { before, after } } });
      return { id, approvalLimit: after };
    });
  }

  private async checkScopes(tx: Tx, scopes: { businessId?: string; branchId?: string }[]) {
    const bIds = scopes.map((s) => s.businessId).filter(Boolean) as string[];
    const brIds = scopes.map((s) => s.branchId).filter(Boolean) as string[];
    if (bIds.length && (await tx.business.count({ where: { id: { in: bIds } } })) !== new Set(bIds).size) throw new DomainError('İşletme bulunamadı', 'INVALID_REFERENCE');
    if (brIds.length && (await tx.branch.count({ where: { id: { in: brIds } } })) !== new Set(brIds).size) throw new DomainError('Şube bulunamadı', 'INVALID_REFERENCE');
  }
}

/** Paket 09.19: tek kullanımlık hesap daveti (72 saat). Belirteç yalnız özetle saklanır; bağlantı bir kez döner. */
export async function createInvite(tx: Tx, ctx: AuthContext, userId: string) {
  await tx.userInvite.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 72 * 3600_000);
  await tx.userInvite.create({ data: { tenantId: ctx.tenantId, userId, tokenHash: linkHash(token), expiresAt, createdById: ctx.userId } });
  return { path: `/davet/${token}`, expiresAt: expiresAt.toISOString() };
}
