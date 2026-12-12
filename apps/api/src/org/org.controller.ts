import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { money } from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness } from '../auth/context';
import { amount, dateOf, fmtDate, isoDate, uuid } from '../common/validate';

const BusinessDto = z.object({ name: z.string().trim().min(2).max(120), shortName: z.string().trim().min(1).max(30) });
const BranchDto = z.object({ name: z.string().trim().min(2).max(120), code: z.string().trim().min(1).max(20), city: z.string().trim().max(60).optional(), businessId: uuid, validFrom: isoDate });
const AssignDto = z.object({ businessId: uuid, validFrom: isoDate });
const ActivityDto = z.object({ code: z.string().trim().min(2).max(30).regex(/^[A-Z_]+$/, 'Kod büyük harf ve _ içermeli').optional(), name: z.string().trim().min(2).max(60) });
/** Faaliyet adından okunur kod: "Kira geliri" → KIRA_GELIRI */
export function activityCode(name: string): string {
  const map: Record<string, string> = { ç: 'C', ğ: 'G', ı: 'I', i: 'I', ö: 'O', ş: 'S', ü: 'U' };
  const c = name.toLocaleLowerCase('tr-TR').replace(/[çğıiöşü]/g, (ch) => map[ch]).toUpperCase().replace(/[^A-Z]+/g, '_').replace(/^_|_$/g, '').slice(0, 26);
  return c.length >= 2 ? c : 'FAALIYET';
}
const LegalDto = z.object({
  legalName: z.string().trim().max(200).optional(),
  taxIdLast4: z.string().regex(/^\d{4}$/).optional(),
  verificationStatus: z.enum(['UNVERIFIED', 'VERIFIED', 'REJECTED']).default('UNVERIFIED'),
  validFrom: isoDate,
  note: z.string().max(500).optional(),
});
const LeaseDto = z.object({ businessId: uuid, propertyName: z.string().trim().min(2).max(120), lesseeName: z.string().trim().min(2).max(120), activityId: uuid, monthlyRent: amount, dueDay: z.number().int().min(1).max(28).default(5), startDate: isoDate, endDate: isoDate.optional() });

/** Şirket (işletme = yönetim birimi), şube ve faaliyet yönetimi */
@Controller()
export class OrgController {
  constructor(private readonly db: PrismaService) {}

  /** Ekranların seçici verisi: yalnız kullanıcının kapsamındaki işletme/şube/hesaplar */
  @CenterStaff()
  @Get('meta')
  meta(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const [businesses, branches, assignments, activities, accounts, group] = await Promise.all([
        tx.business.findMany({ orderBy: { name: 'asc' } }),
        tx.branch.findMany({ orderBy: { code: 'asc' } }),
        tx.branchAssignment.findMany({ where: { validTo: null } }),
        tx.activity.findMany({ where: { active: true }, orderBy: { name: 'asc' } }),
        tx.moneyAccount.findMany({ where: { active: true }, orderBy: [{ kind: 'asc' }, { name: 'asc' }] }),
        tx.group.findFirst(),
      ]);
      const current = new Map(assignments.map((a) => [a.branchId, a.businessId]));
      const visibleBiz = businesses.filter((b) => canSeeBusiness(ctx.scope, b.id) || branches.some((br) => ctx.scope.branchIds.includes(br.id) && current.get(br.id) === b.id));
      return {
        group: group ? { id: group.id, name: group.name } : null,
        businesses: visibleBiz.map((b) => ({ id: b.id, name: b.name, shortName: b.shortName, currency: b.currency })),
        branches: branches
          .filter((b) => ctx.scope.all || ctx.scope.branchIds.includes(b.id) || ctx.scope.businessIds.includes(current.get(b.id) ?? ''))
          .map((b) => ({ id: b.id, name: b.name, code: b.code, city: b.city, businessId: current.get(b.id) ?? null })),
        activities: activities.map((a) => ({ id: a.id, code: a.code, name: a.name })),
        accounts: accounts
          .filter((a) => ctx.scope.all || ctx.scope.businessIds.includes(a.businessId) || (a.branchId && ctx.scope.branchIds.includes(a.branchId)))
          .map((a) => ({ id: a.id, name: a.name, kind: a.kind, businessId: a.businessId, branchId: a.branchId, currency: a.currency, isAvailable: a.isAvailable, ibanLast4: a.ibanLast4 })),
        permissions: ctx.permissions,
        role: ctx.role,
      };
    });
  }

  @CenterStaff()
  @Get('isletmeler')
  businesses(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const list = await tx.business.findMany({ orderBy: { name: 'asc' } });
      const legal = await tx.legalEntityMapping.findMany({ orderBy: { validFrom: 'desc' } });
      const assignments = await tx.branchAssignment.findMany({ orderBy: { validFrom: 'asc' } });
      const branches = await tx.branch.findMany();
      const emp = await tx.employee.groupBy({ by: ['businessId'], where: { active: true }, _count: { _all: true } });
      return list
        .filter((b) => canSeeBusiness(ctx.scope, b.id))
        .map((b) => {
          const lm = legal.filter((l) => l.businessId === b.id);
          const cur = lm.find((l) => !l.validTo);
          return {
            id: b.id,
            name: b.name,
            shortName: b.shortName,
            currency: b.currency,
            employeeCount: emp.find((e) => e.businessId === b.id)?._count._all ?? 0,
            legal: cur
              ? { status: cur.verificationStatus, legalName: cur.legalName, taxIdLast4: cur.taxIdLast4, validFrom: fmtDate(cur.validFrom), note: cur.note }
              : { status: 'UNVERIFIED', legalName: null, taxIdLast4: null, validFrom: null, note: 'Hukuki kişi eşlemesi yapılmadı' },
            legalHistory: lm.map((l) => ({ status: l.verificationStatus, legalName: l.legalName, validFrom: fmtDate(l.validFrom), validTo: fmtDate(l.validTo) })),
            branches: assignments
              .filter((a) => a.businessId === b.id)
              .map((a) => {
                const br = branches.find((x) => x.id === a.branchId)!;
                return { id: br.id, name: br.name, code: br.code, city: br.city, validFrom: fmtDate(a.validFrom), validTo: fmtDate(a.validTo), current: !a.validTo };
              }),
          };
        });
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('isletmeler')
  createBusiness(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = BusinessDto.parse(body);
    if (!ctx.scope.all) throw new DomainError('Yeni işletme yalnız tüm grup yetkisiyle açılabilir', 'FORBIDDEN', 403);
    return this.db.tx(ctx, async (tx) => {
      const group = await tx.group.findFirstOrThrow();
      const b = await tx.business.create({ data: { tenantId: ctx.tenantId, groupId: group.id, name: dto.name, shortName: dto.shortName } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'business.create', entity: 'business', entityId: b.id } });
      return { id: b.id };
    });
  }

  /** Hukuki kişi eşlemesi: yeni kayıt öncekini kapatır, tarihçe korunur */
  @Roles('CENTER_ADMIN')
  @Post('isletmeler/:id/hukuki-eslesme')
  addLegal(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    const dto = LegalDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, id)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
      const prev = await tx.legalEntityMapping.findFirst({ where: { businessId: id, validTo: null } });
      if (prev) {
        if (dateOf(dto.validFrom) <= prev.validFrom) throw new DomainError('Yeni eşleme önceki eşlemeden sonra başlamalı', 'DATE_ORDER');
        const end = new Date(dateOf(dto.validFrom).getTime() - 86400000);
        await tx.legalEntityMapping.update({ where: { id: prev.id }, data: { validTo: end } });
      }
      const r = await tx.legalEntityMapping.create({ data: { tenantId: ctx.tenantId, businessId: id, ...dto, validFrom: dateOf(dto.validFrom), createdById: ctx.userId } });
      return { id: r.id };
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('subeler')
  createBranch(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = BranchDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const br = await tx.branch.create({ data: { tenantId: ctx.tenantId, name: dto.name, code: dto.code, city: dto.city } });
      await tx.branchAssignment.create({ data: { tenantId: ctx.tenantId, branchId: br.id, businessId: dto.businessId, validFrom: dateOf(dto.validFrom) } });
      return { id: br.id };
    });
  }

  /**
   * Şubeyi başka işletmeye bağla. Mevcut açık bağ bir gün önce kapatılır; çakışan
   * dönemler veritabanındaki exclusion constraint ile reddedilir. Geçmiş bağ korunur.
   */
  @Roles('CENTER_ADMIN')
  @Post('subeler/:id/baglanti')
  assign(@Auth() ctx: AuthContext, @Param('id') branchId: string, @Body() body: unknown) {
    const dto = AssignDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const open = await tx.branchAssignment.findFirst({ where: { branchId, validTo: null } });
      if (open) {
        if (open.businessId === dto.businessId) throw new DomainError('Şube zaten bu işletmeye bağlı', 'NO_CHANGE');
        if (dateOf(dto.validFrom) <= open.validFrom) {
          throw new DomainError('Yeni bağ, mevcut bağın başlangıcından sonra olmalı. Geçmiş dönem değiştirilemez.', 'OVERLAP', 409);
        }
        await tx.branchAssignment.update({ where: { id: open.id }, data: { validTo: new Date(dateOf(dto.validFrom).getTime() - 86400000) } });
      }
      const a = await tx.branchAssignment.create({ data: { tenantId: ctx.tenantId, branchId, businessId: dto.businessId, validFrom: dateOf(dto.validFrom) } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch.assign', entity: 'branch', entityId: branchId, data: dto } });
      return { id: a.id };
    });
  }

  @CenterStaff()
  @Get('faaliyetler')
  activities(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, (tx) => tx.activity.findMany({ orderBy: { name: 'asc' }, select: { id: true, code: true, name: true, active: true } }));
  }

  @Roles('CENTER_ADMIN')
  @Post('faaliyetler')
  createActivity(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = ActivityDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if ((await tx.activity.findMany({ select: { name: true } })).some((a) => activityCode(a.name) === activityCode(dto.name))) throw new DomainError('Bu adla bir faaliyet zaten var', 'DUPLICATE', 409);
      let code = dto.code ?? activityCode(dto.name);
      for (let i = 2; await tx.activity.findFirst({ where: { code } }); i++) code = `${(dto.code ?? activityCode(dto.name)).slice(0, 26)}_${i}`;
      const a = await tx.activity.create({ data: { tenantId: ctx.tenantId, code, name: dto.name } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'activity.create', entity: 'activity', entityId: a.id } });
      return { id: a.id, code };
    });
  }

  /** Kira sözleşmeleri (kiraya veren olarak). Kiracı adı yalnız merkez ekibine görünür. */
  @CenterStaff()
  @Get('kira-sozlesmeleri')
  leases(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const leases = await tx.leaseContract.findMany({ orderBy: { startDate: 'asc' } });
      const props = await tx.property.findMany();
      const bal = await tx.$queryRaw<{ leaseId: string; accrued: string; collected: string }[]>`
        SELECT j."leaseId",
          COALESCE(SUM(CASE WHEN l.kind = 'RECEIVABLE' AND l.amount > 0 THEN l.amount END), 0)::text AS accrued,
          COALESCE(-SUM(CASE WHEN l.kind = 'RECEIVABLE' AND l.amount < 0 THEN l.amount END), 0)::text AS collected
        FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId"
        WHERE j."leaseId" IS NOT NULL GROUP BY j."leaseId"`;
      return leases
        .filter((l) => canSeeBusiness(ctx.scope, l.businessId))
        .map((l) => {
          const b = bal.find((x) => x.leaseId === l.id);
          const accrued = money(b?.accrued ?? 0);
          const collected = money(b?.collected ?? 0);
          return {
            id: l.id,
            businessId: l.businessId,
            property: props.find((p) => p.id === l.propertyId)?.name,
            lesseeName: l.lesseeName,
            monthlyRent: l.monthlyRent.toFixed(2),
            dueDay: l.dueDay,
            startDate: fmtDate(l.startDate),
            endDate: fmtDate(l.endDate),
            accrued: accrued.toFixed(2),
            collected: collected.toFixed(2),
            outstanding: accrued.minus(collected).toFixed(2),
          };
        });
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('kira-sozlesmeleri')
  createLease(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = LeaseDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const p = await tx.property.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, name: dto.propertyName } });
      const l = await tx.leaseContract.create({
        data: { tenantId: ctx.tenantId, propertyId: p.id, businessId: dto.businessId, activityId: dto.activityId, lesseeName: dto.lesseeName, monthlyRent: dto.monthlyRent, dueDay: dto.dueDay, startDate: dateOf(dto.startDate), endDate: dto.endDate ? dateOf(dto.endDate) : null },
      });
      return { id: l.id };
    });
  }
}
