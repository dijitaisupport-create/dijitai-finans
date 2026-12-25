import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { isValidVkn } from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness, canSeeInformal, hasPermission } from '../auth/context';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { assertQuota } from '../common/quota';

const BusinessDto = z.object({ name: z.string().trim().min(2).max(120), shortName: z.string().trim().min(1).max(30) });
const BranchDto = z.object({ name: z.string().trim().min(2).max(120), code: z.string().trim().min(1).max(20), city: z.string().trim().max(60).optional(), businessId: uuid, validFrom: isoDate });
const UnitDto = z.object({
  name: z.string().trim().min(2).max(120),
  /** Var olan faaliyet; verilmezse birim adıyla faaliyet bulunur veya açılır */
  activityId: uuid.optional(),
  /** Gelen paranın kaynak adı; verilmezse "<ad> hasılatı" */
  incomeSourceName: z.string().trim().min(2).max(80).optional(),
});
const AssignDto = z.object({ businessId: uuid, validFrom: isoDate });
const ActivityDto = z.object({ code: z.string().trim().min(2).max(30).regex(/^[A-Z_]+$/, 'Kod büyük harf ve _ içermeli').optional(), name: z.string().trim().min(2).max(60) });
/** Faaliyet adından okunur kod: "Kira geliri" → KIRA_GELIRI */
export function activityCode(name: string): string {
  const map: Record<string, string> = { ç: 'C', ğ: 'G', ı: 'I', i: 'I', ö: 'O', ş: 'S', ü: 'U' };
  const c = name.toLocaleLowerCase('tr-TR').replace(/[çğıiöşü]/g, (ch) => map[ch]).toUpperCase().replace(/[^A-Z]+/g, '_').replace(/^_|_$/g, '').slice(0, 26);
  return c.length >= 2 ? c : 'FAALIYET';
}
const blank = (v: unknown) => (typeof v === 'string' && !v.trim() ? undefined : v);
const LegalDto = z
  .object({
    legalName: z.string().trim().min(2, 'Resmî unvanı yazın').max(200),
    taxId: z.preprocess(
      (v) => (typeof v === 'string' ? v.replace(/\s/g, '') || undefined : v),
      z.string().regex(/^\d{10}$/, 'Vergi numarası 10 haneli olmalı').refine((v) => isValidVkn(v), 'Vergi numarası geçersiz; bir hane yanlış yazılmış olabilir').optional(),
    ),
    taxOffice: z.preprocess(blank, z.string().trim().max(80).optional()),
    address: z.preprocess(blank, z.string().trim().max(300).optional()),
    email: z.preprocess(blank, z.string().trim().email('E-posta adresini kontrol edin').max(160).optional()),
    verificationStatus: z.enum(['UNVERIFIED', 'VERIFIED', 'REJECTED']).default('UNVERIFIED'),
    validFrom: isoDate,
    note: z.preprocess(blank, z.string().max(500).optional()),
  })
  .refine((d) => d.verificationStatus !== 'VERIFIED' || (d.taxId && d.taxOffice), { message: 'Doğrulandı işaretlemek için vergi numarası ve vergi dairesi gerekir', path: ['verificationStatus'] });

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
        businesses: visibleBiz.map((b) => ({ id: b.id, name: b.name, shortName: b.shortName, currency: b.currency, standalone: b.standalone })),
        branches: branches
          .filter((b) => ctx.scope.all || ctx.scope.branchIds.includes(b.id) || ctx.scope.businessIds.includes(current.get(b.id) ?? ''))
          .map((b) => ({ id: b.id, name: b.name, code: b.code, city: b.city, businessId: current.get(b.id) ?? null })),
        activities: activities.map((a) => ({ id: a.id, code: a.code, name: a.name })),
        accounts: accounts
          .filter((a) => ctx.scope.all || ctx.scope.businessIds.includes(a.businessId) || (a.branchId && ctx.scope.branchIds.includes(a.branchId)))
          // Belgesiz kasa yalnız izni olan kullanıcının seçicilerinde görünür
          .filter((a) => !a.informal || canSeeInformal(ctx))
          .map((a) => ({ id: a.id, name: a.name, kind: a.kind, businessId: a.businessId, branchId: a.branchId, currency: a.currency, isAvailable: a.isAvailable, informal: a.informal, ibanLast4: a.ibanLast4 })),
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
            standalone: b.standalone,
            employeeCount: emp.find((e) => e.businessId === b.id)?._count._all ?? 0,
            legal: cur
              ? { status: cur.verificationStatus, legalName: cur.legalName, taxIdLast4: cur.taxIdLast4, taxId: cur.taxId, taxOffice: cur.taxOffice, address: cur.address, email: cur.email, validFrom: fmtDate(cur.validFrom), note: cur.note }
              : { status: 'UNVERIFIED', legalName: null, taxIdLast4: null, taxId: null, taxOffice: null, address: null, email: null, validFrom: null, note: 'Hukuki kişi eşlemesi yapılmadı' },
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
      await assertQuota(tx, 'business');
      const b = await tx.business.create({ data: { tenantId: ctx.tenantId, groupId: group.id, name: dto.name, shortName: dto.shortName } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'business.create', entity: 'business', entityId: b.id } });
      return { id: b.id };
    });
  }

  /**
   * Firmasız nakit birimi (ör. lunapark): firmaya bağlı olmayan, yalnız nakit giriş-çıkışı izlenen yer.
   * Tek işlemde yönetim birimi (standalone), belgesiz kasası, gelir kaynağı ve faaliyeti açılır.
   * Birimin carisi kendi kasa defteridir: gelen, masraf, çıkan ve kalan.
   */
  @Roles('CENTER_ADMIN')
  @Post('nakit-birimleri')
  createCashUnit(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = UnitDto.parse(body);
    if (!ctx.scope.all) throw new DomainError('Yeni birim yalnız tüm grup yetkisiyle açılabilir', 'FORBIDDEN', 403);
    if (!hasPermission(ctx, 'informal_cash')) throw new DomainError('Bu işlem "Belgesiz kasalar" izni ister', 'PERMISSION_REQUIRED', 403);
    return this.db.tx(ctx, async (tx) => {
      const same = (a: string, b: string) => a.toLocaleLowerCase('tr-TR') === b.toLocaleLowerCase('tr-TR');
      if ((await tx.business.findMany({ select: { name: true } })).some((b) => same(b.name, dto.name))) throw new DomainError('Bu adla bir işletme veya birim zaten var', 'DUPLICATE', 409);
      const group = await tx.group.findFirstOrThrow();
      await assertQuota(tx, 'business');
      const b = await tx.business.create({ data: { tenantId: ctx.tenantId, groupId: group.id, name: dto.name, shortName: dto.name.slice(0, 30), standalone: true } });
      const acc = await tx.moneyAccount.create({ data: { tenantId: ctx.tenantId, businessId: b.id, name: `${dto.name} Kasası`.slice(0, 120), kind: 'CASH', isAvailable: true, informal: true } });
      let activityId = dto.activityId;
      if (activityId) {
        if (!(await tx.activity.findUnique({ where: { id: activityId } }))) throw new DomainError('Faaliyet bulunamadı', 'NOT_FOUND', 404);
      } else {
        const acts = await tx.activity.findMany({ select: { id: true, name: true } });
        const hit = acts.find((a) => activityCode(a.name) === activityCode(dto.name));
        if (hit) activityId = hit.id;
        else {
          let code = activityCode(dto.name);
          for (let i = 2; await tx.activity.findFirst({ where: { code } }); i++) code = `${activityCode(dto.name).slice(0, 26)}_${i}`;
          activityId = (await tx.activity.create({ data: { tenantId: ctx.tenantId, code, name: dto.name } })).id;
        }
      }
      const srcName = dto.incomeSourceName ?? `${dto.name} hasılatı`.slice(0, 80);
      const sources = await tx.incomeSource.findMany({ select: { id: true, name: true } });
      const src = sources.find((x) => same(x.name, srcName)) ?? (await tx.incomeSource.create({ data: { tenantId: ctx.tenantId, name: srcName } }));
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'cash_unit.create', entity: 'business', entityId: b.id, data: { accountId: acc.id, activityId, incomeSourceId: src.id } } });
      return { id: b.id, accountId: acc.id, activityId, incomeSourceId: src.id };
    });
  }

  /**
   * Firmanın resmî bilgileri (hukuki kişi eşlemesi). Aynı başlangıç tarihiyle gelen kayıt yazım düzeltmesidir: mevcut
   * kayıt güncellenir, önceki değerler denetim kaydında kalır. İleri tarihli kayıt öncekini kapatır, tarihçe korunur.
   */
  @Roles('CENTER_ADMIN')
  @Post('isletmeler/:id/hukuki-eslesme')
  addLegal(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = LegalDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, id)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
      const biz = await tx.business.findUnique({ where: { id } });
      if (!biz) throw new DomainError('Firma bulunamadı', 'NOT_FOUND', 404);
      if (biz.standalone) throw new DomainError('Firmasız nakit biriminin resmî bilgisi olmaz', 'STANDALONE_UNIT');
      const validFrom = dateOf(dto.validFrom);
      const fields = {
        legalName: dto.legalName,
        taxId: dto.taxId ?? null,
        taxIdLast4: dto.taxId?.slice(-4) ?? null,
        taxOffice: dto.taxOffice ?? null,
        address: dto.address ?? null,
        email: dto.email ?? null,
        verificationStatus: dto.verificationStatus,
        note: dto.note ?? null,
      };
      const prev = await tx.legalEntityMapping.findFirst({ where: { businessId: id, validTo: null } });
      if (prev && prev.validFrom.getTime() === validFrom.getTime()) {
        const changed = (Object.keys(fields) as (keyof typeof fields)[]).filter((k) => prev[k] !== fields[k]);
        if (!changed.length) return { id: prev.id };
        await tx.legalEntityMapping.update({ where: { id: prev.id }, data: fields });
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'business.legal.correct', entity: 'legal_entity_mapping', entityId: prev.id, data: { businessId: id, before: Object.fromEntries(changed.map((k) => [k, prev[k]])) } } });
        return { id: prev.id };
      }
      if (prev) {
        if (validFrom < prev.validFrom) throw new DomainError('Yeni bilgiler önceki kayıttan daha erken bir tarihte başlayamaz', 'DATE_ORDER');
        await tx.legalEntityMapping.update({ where: { id: prev.id }, data: { validTo: new Date(validFrom.getTime() - 86400000) } });
      }
      const r = await tx.legalEntityMapping.create({ data: { tenantId: ctx.tenantId, businessId: id, ...fields, validFrom, createdById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'business.legal.create', entity: 'legal_entity_mapping', entityId: r.id, data: { businessId: id, validFrom: dto.validFrom } } });
      return { id: r.id };
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('subeler')
  createBranch(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = BranchDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      await assertQuota(tx, 'branch');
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
}
