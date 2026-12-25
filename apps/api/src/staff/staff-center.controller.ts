import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, hasPermission, inScope } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { branchHours, businessOfBranch } from '../branchops/common';
import { StaffService } from './staff.service';
import { NeedDto } from './staff-branch.controller';
import { hashPassword } from '../auth/password';
import { syncQuickLoginForEmployee } from '../auth/quick-login.service';
import { randomBytes } from 'node:crypto';
import { assertCanGrant, assertRoleAllows, branchStaffRules, createInvite, PermissionEnum } from '../users/users.controller';
import { assertQuota } from '../common/quota';

const RoleDto = z.object({ name: z.string().trim().min(2, 'Görev adı en az 2 karakter').max(60), active: z.boolean().optional(), sortOrder: z.number().int().min(0).max(9999).optional() }).strict();
const CardDto = z
  .object({
    branchId: uuid.nullable().optional(),
    jobRoleId: uuid.nullable().optional(),
    extraRoleIds: z.array(uuid).max(10).optional(),
    department: z.string().trim().max(60).nullable().optional(),
    /** Paket 09.32: departman kataloğundan seçim (unvan ve sistem yetkisinden bağımsız) */
    departmentId: uuid.nullable().optional(),
    managerId: uuid.nullable().optional(),
    startDate: isoDate.nullable().optional(),
    endDate: isoDate.nullable().optional(),
    active: z.boolean().optional(),
    weeklyTargetMinutes: z.number().int().min(0).max(4200).nullable().optional(),
    defaultTemplateId: uuid.nullable().optional(),
    offDayPrefs: z.array(z.number().int().min(1).max(7)).max(7).optional(),
    /** Sistem erişimi: var olan kullanıcı hesabına bağla (kart hesap açmaz). null = bağlantıyı kaldır. */
    userId: uuid.nullable().optional(),
    /** Şube, görev veya departman değişikliğinin geçerli olduğu tarih ve gerekçesi (tarihçeye yazılır) */
    effectiveFrom: isoDate.optional(),
    reason: z.string().trim().max(200).optional(),
  })
  .strict();
const AdisyonRoleDto = z.object({ branchId: uuid, role: z.enum(['mudur', 'kasiyer', 'garson']).nullable() }).strict();
const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** Paket 09.19: personel kartından hesap açma. Patron hesabı buradan açılmaz. Parola yerine tek kullanımlık davet önerilir. */
const AccountDto = z
  .object({
    email: z.string().trim().email('Geçerli bir e-posta girin'),
    role: z.enum(['BRANCH_STAFF', 'FINANCE_STAFF', 'CENTER_ADMIN']),
    branchManager: z.boolean().optional(),
    /** Paket 09.30: kasa vardiyası, gün sonu ve nakit işlemleri (şube personeli) */
    cashAccess: z.boolean().optional(),
    permissions: z.array(PermissionEnum).default([]),
    /** Şube personelinde boşsa kartın ana şubesi; merkez rollerinde işletme/şube kapsamı (merkez yöneticisinde boş = tümü) */
    scopes: z.array(z.object({ businessId: uuid.optional(), branchId: uuid.optional() })).max(50).optional(),
    mode: z.enum(['INVITE', 'PASSWORD']).default('INVITE'),
    password: z.string().min(10, 'Parola en az 10 karakter').max(200).optional(),
  })
  .strict();

/**
 * Paket 09.8, 09.11, 09.12 merkez tarafı: görev tanımları, personel kartının operasyon alanları ve tarihçesi,
 * Kim Nerede, puantaj ve merkez kontrolü. Maaş alanları burada yoktur (yalnız mevcut bordro uçlarında, bordro izniyle).
 */
@Controller('personel')
export class StaffCenterController {
  constructor(
    private readonly db: PrismaService,
    private readonly staff: StaffService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Kart düzenleme: merkez yöneticisi veya bordro izni olan finans çalışanı */
  private canEditCard(ctx: AuthContext) {
    if (ctx.role !== 'CENTER_ADMIN' && !hasPermission(ctx, 'payroll')) throw new ForbiddenException({ message: 'Personel kartını düzenleme yetkiniz yok', code: 'FORBIDDEN' });
  }

  private async emp(tx: Tx, ctx: AuthContext, id: string) {
    const e = await tx.employee.findUnique({ where: { id } });
    if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Personel bulunamadı', code: 'NOT_FOUND' });
    return e;
  }

  @CenterStaff()
  @Get('gorevler')
  roles(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const roles = await this.staff.jobRoles(tx, ctx.tenantId, true);
      const used = await tx.employee.groupBy({ by: ['jobRoleId'], where: { active: true, jobRoleId: { not: null } }, _count: { _all: true } });
      const templates = await this.staff.templates(tx, ctx.tenantId, '00000000-0000-0000-0000-000000000000');
      const departments = (await tx.department.findMany({ where: { active: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { name: true } })).map((d) => d.name);
      return { items: roles.map((r) => ({ ...r, employees: used.find((u) => u.jobRoleId === r.id)?._count._all ?? 0 })), templates, departments };
    });
  }

  @Roles('CENTER_ADMIN')
  @HttpCode(201)
  @Post('gorevler')
  createRole(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = RoleDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.staff.ensureDefaults(tx, ctx.tenantId);
      try {
        const r = await tx.jobRole.create({ data: { tenantId: ctx.tenantId, name: d.name, active: d.active ?? true, sortOrder: d.sortOrder ?? 900 } });
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'job_role.create', entity: 'job_role', entityId: r.id, data: { name: d.name } } });
        return { id: r.id };
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new DomainError('Bu adla bir görev zaten var', 'ROLE_EXISTS', 409);
        throw e;
      }
    });
  }

  @Roles('CENTER_ADMIN')
  @Put('gorevler/:id')
  updateRole(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = RoleDto.partial().parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!(await tx.jobRole.findUnique({ where: { id } }))) throw new NotFoundException({ message: 'Görev bulunamadı', code: 'NOT_FOUND' });
      try {
        await tx.jobRole.update({ where: { id }, data: d });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new DomainError('Bu adla bir görev zaten var', 'ROLE_EXISTS', 409);
        throw e;
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'job_role.update', entity: 'job_role', entityId: id, data: { fields: Object.keys(d) } } });
      return { ok: true };
    });
  }

  /** Kartın operasyon alanları (maaş yok). Şube/görev/departman değişikliği tarihçeye yazılır. */
  @CenterStaff()
  @Put(':id/kart')
  card(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = CardDto.parse(body);
    this.canEditCard(ctx);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.emp(tx, ctx, id);
      const eff = d.effectiveFrom ?? core.todayInTz();
      if (d.branchId) {
        if (!inScope(ctx.scope, e.businessId, d.branchId)) throw new DomainError('Kapsam dışı şube', 'OUT_OF_SCOPE', 403);
        if ((await businessOfBranch(tx, d.branchId, eff)) !== e.businessId) throw new DomainError('Şube o tarihte personelin işvereni olan işletmeye bağlı değil. İşveren değişikliği için çıkış verip yeni kart açın.', 'BRANCH_BUSINESS_MISMATCH');
      }
      const roleIds = [d.jobRoleId, ...(d.extraRoleIds ?? [])].filter(Boolean) as string[];
      if (roleIds.length && (await tx.jobRole.count({ where: { id: { in: roleIds } } })) !== new Set(roleIds).size) throw new DomainError('Görevi listeden seçin', 'INVALID_REFERENCE');
      if (d.managerId) {
        if (d.managerId === id) throw new DomainError('Personel kendi yöneticisi olamaz', 'SELF_MANAGER');
        if (!(await tx.employee.findUnique({ where: { id: d.managerId } }))) throw new DomainError('Yöneticiyi listeden seçin', 'INVALID_REFERENCE');
      }
      if (d.defaultTemplateId && !(await tx.shiftTemplate.findUnique({ where: { id: d.defaultTemplateId } }))) throw new DomainError('Vardiya şablonunu listeden seçin', 'INVALID_REFERENCE');
      if (d.userId) {
        const u = await tx.user.findUnique({ where: { id: d.userId }, select: { id: true, role: true, status: true } });
        if (!u || u.role === 'OWNER') throw new DomainError('Bağlanacak kullanıcı bulunamadı (patron hesabı personel kartına bağlanmaz)', 'INVALID_REFERENCE');
        const other = await tx.employee.findFirst({ where: { userId: d.userId, id: { not: id } }, select: { fullName: true } });
        if (other) throw new DomainError(`Bu kullanıcı zaten ${other.fullName} kartına bağlı`, 'USER_LINKED', 409);
      }
      const dep = await this.staff.resolveDepartment(tx, ctx.tenantId, d);
      const start = d.startDate === undefined ? fmtDate(e.startDate) : d.startDate;
      const end = d.endDate === undefined ? fmtDate(e.endDate) : d.endDate;
      if (start && end && end < start) throw new DomainError('Çıkış tarihi giriş tarihinden önce olamaz', 'DATES');
      const after = await tx.employee.update({
        where: { id },
        data: {
          branchId: d.branchId,
          jobRoleId: d.jobRoleId,
          extraRoleIds: d.extraRoleIds ? [...new Set(d.extraRoleIds.filter((x) => x !== (d.jobRoleId ?? e.jobRoleId)))] : undefined,
          department: dep ? dep.department : undefined,
          departmentId: dep ? dep.departmentId : undefined,
          managerId: d.managerId,
          startDate: d.startDate === undefined ? undefined : d.startDate ? dateOf(d.startDate) : null,
          endDate: d.endDate === undefined ? undefined : d.endDate ? dateOf(d.endDate) : null,
          active: d.active ?? (d.endDate ? false : undefined),
          weeklyTargetMinutes: d.weeklyTargetMinutes,
          defaultTemplateId: d.defaultTemplateId,
          offDayPrefs: d.offDayPrefs ? [...new Set(d.offDayPrefs)].sort() : undefined,
          userId: d.userId,
        },
      });
      // Paket 09.23: ayrılan personel, hesap veya şube değişikliğinde hızlı giriş uyumu
      await syncQuickLoginForEmployee(tx, ctx.tenantId, e, after, ctx.userId);
      if (e.branchId !== after.branchId || e.jobRoleId !== after.jobRoleId || (e.department ?? null) !== (after.department ?? null)) {
        await tx.employeeAssignment.create({ data: { tenantId: ctx.tenantId, employeeId: id, effectiveFrom: dateOf(eff), businessId: after.businessId, branchId: after.branchId, jobRoleId: after.jobRoleId, department: after.department, reason: d.reason || null, changedById: ctx.userId } });
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'employee.card', entity: 'employee', entityId: id, data: { fields: Object.keys(d) } } });
      return { ok: true };
    });
  }

  /**
   * Paket 09.19: personel kartından aynı işlemde kullanıcı hesabı. Yalnız "Kullanıcı yönetimi" izni olan merkez yöneticisi.
   * Kartta bağlı hesap varsa veya e-posta kullanılıyorsa reddedilir (mükerrer hesap yok; var olan hesap "bağla" ile eklenir).
   * Davet: tek kullanımlık, 72 saat geçerli bağlantı; kullanıcı kendi parolasını belirler. Bağlantı yalnız bu yanıtta döner.
   */
  @Roles('CENTER_ADMIN')
  @HttpCode(201)
  @Post(':id/kullanici')
  account(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = AccountDto.parse(body);
    if (!hasPermission(ctx, 'manage_users')) throw new ForbiddenException({ message: 'Kullanıcı yönetimi izni gerekir', code: 'PERMISSION_REQUIRED' });
    if (d.mode === 'PASSWORD' && !d.password) throw new DomainError('Geçici parola girin ya da davet bağlantısı seçin', 'PASSWORD_REQUIRED');
    if (d.mode === 'INVITE' && d.password) throw new DomainError('Davet seçildiğinde parola girilmez; kullanıcı kendi parolasını belirler', 'PASSWORD_NOT_ALLOWED');
    return this.db.tx(ctx, async (tx) => {
      const e = await this.emp(tx, ctx, id);
      if (!e.active) throw new DomainError('Pasif personel için hesap açılmaz', 'INACTIVE');
      if (e.userId) throw new DomainError('Bu personel kartının zaten bir kullanıcı hesabı var', 'CARD_HAS_USER', 409);
      const email = d.email.toLowerCase();
      const taken = await tx.user.findUnique({ where: { email }, select: { id: true } });
      if (taken) throw new DomainError('Bu e-posta ile bir hesap zaten var. Yeni hesap yerine "Var olan hesaba bağla" seçeneğini kullanın.', 'EMAIL_TAKEN', 409);
      let permissions = d.permissions;
      let scopes = d.scopes ?? [];
      if (d.role === 'BRANCH_STAFF') {
        if (!scopes.length) {
          if (!e.branchId) throw new DomainError('Kartta ana şube yok; şube kapsamını seçin', 'BRANCH_SCOPE_REQUIRED');
          scopes = [{ branchId: e.branchId }];
        }
        permissions = [...(d.branchManager ? (['branch_manager'] as const) : []), ...(d.cashAccess ? (['branch_cash'] as const) : [])];
        if (d.permissions.length && d.permissions.some((x) => x !== 'branch_manager' && x !== 'branch_cash')) throw new DomainError('Şube personeline merkez işlem izni verilemez', 'BRANCH_NO_PERMISSIONS');
        branchStaffRules(permissions, scopes);
      } else if (d.branchManager || d.cashAccess || permissions.includes('branch_manager') || permissions.includes('branch_cash')) {
        throw new DomainError('Şube yöneticisi profili yalnız şube personeline verilir', 'BRANCH_MANAGER_ROLE');
      } else if (d.role === 'FINANCE_STAFF' && !scopes.length) {
        throw new DomainError('Finans çalışanı için işletme veya şube kapsamı seçin', 'SCOPE_REQUIRED');
      }
      assertCanGrant(ctx, permissions);
      assertRoleAllows(d.role, permissions);
      // Kapsam, açan yöneticinin kapsamını aşamaz
      for (const sc of scopes) {
        if (sc.branchId && !(await tx.branch.findUnique({ where: { id: sc.branchId } }))) throw new DomainError('Şube bulunamadı', 'INVALID_REFERENCE');
        if (sc.businessId && !(await tx.business.findUnique({ where: { id: sc.businessId } }))) throw new DomainError('İşletme bulunamadı', 'INVALID_REFERENCE');
        const biz = sc.businessId ?? (sc.branchId ? await businessOfBranch(tx, sc.branchId, core.todayInTz()) : null);
        if (!ctx.scope.all && !(biz && inScope(ctx.scope, biz, sc.branchId ?? null))) throw new DomainError('Kendi kapsamınız dışındaki işletme veya şube için hesap açamazsınız', 'OUT_OF_SCOPE', 403);
      }
      if (d.role === 'CENTER_ADMIN' && !ctx.scope.all) throw new DomainError('Sınırlı kapsamlı yönetici, merkez yöneticisi hesabı açamaz', 'OUT_OF_SCOPE', 403);
      const passwordHash = await hashPassword(d.mode === 'PASSWORD' ? d.password! : randomBytes(32).toString('base64url'));
      await assertQuota(tx, 'activeUser');
      const u = await tx.user.create({ data: { tenantId: ctx.tenantId, email, name: e.fullName, role: d.role, passwordHash, permissions, scopes: { create: scopes.map((x) => ({ businessId: x.businessId ?? null, branchId: x.branchId ?? null })) } } });
      await tx.employee.update({ where: { id }, data: { userId: u.id } });
      const invite = d.mode === 'INVITE' ? await createInvite(tx, ctx, u.id) : null;
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'user.create_from_card', entity: 'user', entityId: u.id, data: { employeeId: id, role: d.role, scopes: scopes.length, mode: d.mode } } });
      return { userId: u.id, email, role: d.role, invite };
    });
  }

  /** Davet bağlantısını yeniler (eskiler geçersizleşir). Hesap kullanılmaya başlandıysa parola sıfırlama için de kullanılabilir. */
  @Roles('CENTER_ADMIN')
  @HttpCode(201)
  @Post(':id/davet')
  reinvite(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    if (!hasPermission(ctx, 'manage_users')) throw new ForbiddenException({ message: 'Kullanıcı yönetimi izni gerekir', code: 'PERMISSION_REQUIRED' });
    return this.db.tx(ctx, async (tx) => {
      const e = await this.emp(tx, ctx, id);
      if (!e.userId) throw new DomainError('Kartın bağlı hesabı yok', 'NO_USER');
      const u = await tx.user.findUnique({ where: { id: e.userId } });
      if (!u || u.status !== 'ACTIVE') throw new DomainError('Hesap kapalı', 'ACCOUNT_DISABLED');
      const invite = await createInvite(tx, ctx, u.id);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'user.reinvite', entity: 'user', entityId: u.id, data: { employeeId: id } } });
      return { invite };
    });
  }

  // ------------------------------------------------------------ Adisyon rolü (Dijitai Pass sözleşmesi v2)

  /** İşverenin etkin şubeleri ve kişinin o şubelerdeki Adisyon rolü. Rol seçilmemişse kişi Adisyon'a giremez. */
  @Roles('CENTER_ADMIN')
  @Get(':id/adisyon-rol')
  adisyonRoles(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.emp(tx, ctx, id);
      const today = dateOf(core.todayInTz());
      const links = await tx.branchAssignment.findMany({ where: { businessId: e.businessId, validFrom: { lte: today }, OR: [{ validTo: null }, { validTo: { gte: today } }] }, select: { branchId: true } });
      const rows = await tx.employeeAdisyonRole.findMany({ where: { employeeId: id } });
      const roleOf = new Map(rows.map((r) => [r.branchId, r.role]));
      const branches = await tx.branch.findMany({ where: { OR: [{ id: { in: links.map((l) => l.branchId) }, active: true }, { id: { in: rows.filter((r) => r.role).map((r) => r.branchId) } }] }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
      const items = branches
        .filter((b) => inScope(ctx.scope, e.businessId, b.id))
        .map((b) => ({ branchId: b.id, branch: b.name, home: b.id === e.branchId, role: roleOf.get(b.id) ?? null }))
        .sort((a, b) => Number(b.home) - Number(a.home));
      return { items, canManage: hasPermission(ctx, 'manage_users') };
    });
  }

  /** Adisyon'da yetki verdiği için yalnız kullanıcı yönetimi izni olan merkez yöneticisi değiştirir. */
  @Roles('CENTER_ADMIN')
  @Put(':id/adisyon-rol')
  setAdisyonRole(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = AdisyonRoleDto.parse(body);
    if (!hasPermission(ctx, 'manage_users')) throw new ForbiddenException({ message: 'Kullanıcı yönetimi izni gerekir', code: 'PERMISSION_REQUIRED' });
    return this.db.tx(ctx, async (tx) => {
      const e = await this.emp(tx, ctx, id);
      if (!inScope(ctx.scope, e.businessId, d.branchId)) throw new DomainError('Kapsam dışı şube', 'OUT_OF_SCOPE', 403);
      const key = { tenantId_employeeId_branchId: { tenantId: ctx.tenantId, employeeId: id, branchId: d.branchId } };
      const old = await tx.employeeAdisyonRole.findUnique({ where: key });
      // Rol kaldırma her zaman mümkün; rol verme yalnız etkin kişi ve işverenin güncel şubesi için
      if (d.role) {
        if (!e.active) throw new DomainError('Pasif personele Adisyon rolü verilmez', 'INACTIVE');
        const br = await tx.branch.findUnique({ where: { id: d.branchId }, select: { active: true } });
        if (!br?.active || (await businessOfBranch(tx, d.branchId, core.todayInTz())) !== e.businessId) throw new DomainError('Şubeyi personelin işverenine bağlı etkin şubelerden seçin', 'INVALID_REFERENCE');
      } else if (!old) return { ok: true };
      if (old && old.role === d.role) return { ok: true };
      await tx.employeeAdisyonRole.upsert({ where: key, create: { tenantId: ctx.tenantId, employeeId: id, branchId: d.branchId, role: d.role, updatedById: ctx.userId }, update: { role: d.role, updatedById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'employee.adisyon_role', entity: 'employee', entityId: id, data: { branchId: d.branchId, role: d.role, previous: old?.role ?? null } } });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ 09.18 personel ihtiyacı (merkez)

  private async branchInScope(tx: Tx, ctx: AuthContext, branchId: string) {
    const biz = await businessOfBranch(tx, branchId, core.todayInTz());
    if (!biz || !inScope(ctx.scope, biz, branchId)) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
  }

  @CenterStaff()
  @Get('ihtiyac')
  needs(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ branchId: uuid }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      await this.branchInScope(tx, ctx, f.branchId);
      return { items: await this.staff.needs(tx, f.branchId), jobRoles: (await this.staff.jobRoles(tx, ctx.tenantId)).map((r) => ({ id: r.id, name: r.name })) };
    });
  }

  @Roles('CENTER_ADMIN')
  @HttpCode(200)
  @Post('ihtiyac')
  saveNeed(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const { branchId, ...d } = NeedDto.extend({ branchId: uuid }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.branchInScope(tx, ctx, branchId);
      return this.staff.saveNeed(tx, ctx, branchId, d);
    });
  }

  @Roles('CENTER_ADMIN')
  @HttpCode(200)
  @Post('ihtiyac/:id/kaldir')
  removeNeed(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const n = await tx.staffingNeed.findUnique({ where: { id } });
      if (!n) throw new NotFoundException({ message: 'İhtiyaç tanımı bulunamadı', code: 'NOT_FOUND' });
      await this.branchInScope(tx, ctx, n.branchId);
      return this.staff.removeNeed(tx, ctx, n.branchId, id);
    });
  }

  /** Kartın operasyon görünümü ve şube/görev tarihçesi. Ücret tarihçesi ayrı uçta (bordro izni). */
  @CenterStaff()
  @Get(':id/kart')
  cardView(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.emp(tx, ctx, id);
      const roles = await this.staff.jobRoles(tx, ctx.tenantId, true);
      const hist = await tx.employeeAssignment.findMany({ where: { employeeId: id }, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] });
      const brs = new Map((await tx.branch.findMany({ select: { id: true, name: true } })).map((b) => [b.id, b.name]));
      const user = e.userId ? await tx.user.findUnique({ where: { id: e.userId }, select: { id: true, name: true, role: true, status: true, permissions: true } }) : null;
      const mgr = e.managerId ? await tx.employee.findUnique({ where: { id: e.managerId }, select: { fullName: true } }) : null;
      return {
        id: e.id,
        fullName: e.fullName,
        businessId: e.businessId,
        branchId: e.branchId,
        branch: e.branchId ? (brs.get(e.branchId) ?? null) : null,
        jobRoleId: e.jobRoleId,
        jobRole: roles.find((r) => r.id === e.jobRoleId)?.name ?? null,
        extraRoleIds: e.extraRoleIds,
        department: e.department,
        managerId: e.managerId,
        manager: mgr?.fullName ?? null,
        startDate: fmtDate(e.startDate),
        endDate: fmtDate(e.endDate),
        active: e.active,
        weeklyTargetMinutes: e.weeklyTargetMinutes,
        defaultTemplateId: e.defaultTemplateId,
        offDayPrefs: e.offDayPrefs,
        access: user ? { userId: user.id, name: user.name, role: user.role, status: user.status, permissions: user.permissions } : null,
        history: hist.map((h) => ({ effectiveFrom: fmtDate(h.effectiveFrom), branch: h.branchId ? (brs.get(h.branchId) ?? '—') : 'Merkez', jobRole: roles.find((r) => r.id === h.jobRoleId)?.name ?? null, department: h.department, reason: h.reason, at: h.createdAt.toISOString() })),
        canSeePay: hasPermission(ctx, 'payroll'),
      };
    });
  }

  @CenterStaff()
  @Get('kim-nerede')
  whoIsWhere(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z
      .object({ tarih: isoDate.optional(), saat: hm.optional(), businessId: uuid.optional(), branchId: uuid.optional(), employeeId: uuid.optional(), jobRoleId: uuid.optional(), department: z.string().max(60).optional(), durum: z.enum(['PLANNED_NOW', 'PLANNED_LATER', 'PLANNED_DONE', 'NOT_PLANNED', 'LEAVE', 'UNCONFIRMED', 'TEMPORARY']).optional() })
      .parse(q);
    const now = core.localParts(new Date(), this.config.APP_TIMEZONE);
    const date = f.tarih ?? now.date;
    const time = f.saat ?? (date === now.date ? `${String(Math.floor(now.minute / 60)).padStart(2, '0')}:${String(now.minute % 60).padStart(2, '0')}` : null);
    return this.db.tx(ctx, async (tx) => this.staff.whoIsWhere(tx, ctx, { date, time, businessId: f.businessId, branchId: f.branchId, employeeId: f.employeeId, jobRoleId: f.jobRoleId, department: f.department, status: f.durum }, (b) => branchHours(tx, b)));
  }

  /** Haftalık/aylık puantaj. Bordro hareketi ve yasal fazla mesai hesabı yok; "hedef üstü" yalnız bilgi. */
  @CenterStaff()
  @Get('puantaj')
  timesheet(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ donem: z.enum(['hafta', 'ay']).default('hafta'), tarih: isoDate.optional(), branchId: uuid.optional(), businessId: uuid.optional() }).parse(q);
    const today = core.todayInTz();
    const base = f.tarih ?? today;
    const from = f.donem === 'hafta' ? core.weekStartOf(base) : `${base.slice(0, 7)}-01`;
    const to = f.donem === 'hafta' ? core.addDaysIso(from, 6) : new Date(Date.UTC(+base.slice(0, 4), +base.slice(5, 7), 0)).toISOString().slice(0, 10);
    return this.db.tx(ctx, async (tx) => {
      const emps = (await tx.employee.findMany({ where: { ...(f.businessId ? { businessId: f.businessId } : {}), ...(f.branchId ? { branchId: f.branchId } : {}) }, select: { id: true, businessId: true, branchId: true } })).filter((e) => inScope(ctx.scope, e.businessId, e.branchId));
      return { period: f.donem, ...(await this.staff.timesheetReport(tx, from, to, emps.map((e) => e.id))) };
    });
  }

  /** Merkez kontrolü: şubenin bildirdiği çalışma kayıtlarını kontrol edildi işaretle (değer değiştirmez) */
  @CenterStaff()
  @HttpCode(200)
  @Post('puantaj/kontrol')
  check(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = z.object({ from: isoDate, to: isoDate, branchId: uuid.optional() }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const emps = (await tx.employee.findMany({ where: d.branchId ? { branchId: d.branchId } : {}, select: { id: true, businessId: true, branchId: true } })).filter((e) => inScope(ctx.scope, e.businessId, e.branchId));
      const r = await tx.workRecord.updateMany({ where: { employeeId: { in: emps.map((e) => e.id) }, workDate: { gte: dateOf(d.from), lte: dateOf(d.to) }, centerCheckedAt: null, OR: [{ status: { in: ['ABSENT', 'LEAVE'] } }, { actualEnd: { not: null } }] }, data: { centerCheckedAt: new Date(), centerCheckedById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'work_record.check', entity: 'work_record', entityId: null, data: { from: d.from, to: d.to, count: r.count } } });
      return { checked: r.count };
    });
  }

  /** Merkez: bir şubenin haftalık programı (salt okunur; düzenleme şube yöneticisindedir) */
  @CenterStaff()
  @Get('vardiya')
  week(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ branchId: uuid, hafta: isoDate.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const b = await tx.branch.findUnique({ where: { id: f.branchId }, select: { id: true, name: true } });
      const biz = b ? await businessOfBranch(tx, b.id, core.todayInTz()) : null;
      if (!b || !biz || !inScope(ctx.scope, biz, b.id)) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
      const v = await this.staff.weekView(tx, ctx.tenantId, b.id, core.weekStartOf(f.hafta ?? core.todayInTz()));
      return { branch: b, ...v, shifts: v.shifts.map((s) => ({ ...s, editable: false })) };
    });
  }
}
