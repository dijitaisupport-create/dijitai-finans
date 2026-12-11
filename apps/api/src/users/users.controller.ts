import { Body, Controller, Get, NotFoundException, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { uuid } from '../common/validate';
import { Auth, Roles, RequirePermission } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { hashPassword } from '../auth/password';

const ScopeEntry = z.object({ businessId: uuid.optional(), branchId: uuid.optional() }).refine((v) => v.businessId || v.branchId, 'İşletme veya şube seçin');
const PermissionEnum = z.enum(['approve', 'payroll', 'import', 'period_close', 'manage_users']);
const CreateDto = z.object({
  email: z.string().email(),
  name: z.string().trim().min(2).max(80),
  role: z.enum(['CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER']),
  password: z.string().min(10, 'Parola en az 10 karakter'),
  permissions: z.array(PermissionEnum).default([]),
  scopes: z.array(ScopeEntry).default([]),
});
const UpdateDto = z.object({ permissions: z.array(PermissionEnum).optional(), scopes: z.array(ScopeEntry).optional(), status: z.enum(['ACTIVE', 'DISABLED']).optional() });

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
    return this.db.tx(ctx, async (tx) => {
      const passwordHash = await hashPassword(dto.password);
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
      if (dto.scopes) {
        await tx.userScope.deleteMany({ where: { userId: id } });
        await tx.userScope.createMany({ data: dto.scopes.map((s) => ({ tenantId: ctx.tenantId, userId: id, businessId: s.businessId ?? null, branchId: s.branchId ?? null })) });
      }
      await tx.user.update({ where: { id }, data: { permissions: dto.permissions ?? undefined, status: dto.status ?? undefined, scopeVersion: { increment: 1 } } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'user.update', entity: 'user', entityId: id, data: dto } });
      return { ok: true };
    });
  }
}
