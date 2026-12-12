import { Body, Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness } from '../auth/context';

const SOURCE_KINDS = ['SALES', 'COSTS', 'BANK', 'CASH', 'RENT', 'PAYROLL'] as const;
const SourceDto = z.object({
  businessId: uuid,
  kind: z.enum(SOURCE_KINDS),
  name: z.string().trim().min(2).max(80),
  coveredThrough: isoDate,
});

export type StepState = 'done' | 'todo' | 'optional';

/**
 * Kurulum rehberi: adımların durumu yalnız veritabanındaki gerçek kayıtlardan hesaplanır.
 * Veri kaynağı güncelliği: merkez yöneticisi bir kaynağın hangi güne kadar tam olduğunu beyan eder
 * (ör. maliyetler Luca'dan 30.11'e kadar işlendi). Beyan denetim kaydına yazılır; geriye çekilemez
 * değil, düzeltilebilir ama her değişiklik izlenir.
 */
@Controller()
export class SetupController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get('kurulum/durum')
  status(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const [businesses, branches, activities, accounts, openings, leases, imports, users, sources] = await Promise.all([
        tx.business.count(),
        tx.branch.count(),
        tx.activity.count({ where: { active: true } }),
        tx.moneyAccount.groupBy({ by: ['kind'], _count: true, where: { active: true } }),
        tx.journal.count({ where: { type: 'OPENING' } }),
        tx.leaseContract.count(),
        tx.importBatch.count({ where: { status: 'COMMITTED' } }),
        tx.user.groupBy({ by: ['role'], _count: true, where: { status: 'ACTIVE' } }),
        tx.dataSource.count({ where: { coveredThrough: { not: null } } }),
      ]);
      const acc = (k: string) => accounts.find((a) => a.kind === k)?._count ?? 0;
      const role = (r: string) => users.find((u) => u.role === r)?._count ?? 0;
      const money = acc('CASH') + acc('BANK');
      const steps: { key: string; title: string; state: StepState; count: number }[] = [
        { key: 'isletmeler', title: 'İşletmeler', state: businesses ? 'done' : 'todo', count: businesses },
        { key: 'subeler', title: 'Şubeler', state: branches ? 'done' : 'optional', count: branches },
        { key: 'faaliyetler', title: 'Faaliyet türleri', state: activities ? 'done' : 'todo', count: activities },
        { key: 'hesaplar', title: 'Banka ve kasa hesapları', state: money ? 'done' : 'todo', count: money },
        { key: 'acilis', title: 'Açılış bakiyeleri', state: openings ? 'done' : 'todo', count: openings },
        { key: 'kira', title: 'Kira sözleşmeleri', state: leases ? 'done' : 'optional', count: leases },
        { key: 'aktarim', title: 'İlk veri aktarımı', state: imports ? 'done' : 'todo', count: imports },
        { key: 'kaynaklar', title: 'Veri kaynakları ve güncellik', state: sources ? 'done' : 'todo', count: sources },
        { key: 'ekip', title: 'Ekip ve patron hesapları', state: role('FINANCE_STAFF') + role('OWNER') ? 'done' : 'optional', count: role('FINANCE_STAFF') + role('OWNER') },
      ];
      const required = steps.filter((s) => s.state !== 'optional' || s.count > 0);
      return { steps, completed: steps.filter((s) => s.state === 'done').length, requiredTotal: required.length, ready: steps.every((s) => s.state !== 'todo') };
    });
  }

  @CenterStaff()
  @Get('veri-kaynaklari')
  sources(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) =>
      (await tx.dataSource.findMany({ orderBy: [{ businessId: 'asc' }, { kind: 'asc' }] }))
        .filter((s) => canSeeBusiness(ctx.scope, s.businessId))
        .map((s) => ({ id: s.id, businessId: s.businessId, kind: s.kind, name: s.name, lastSuccessAt: s.lastSuccessAt, coveredFrom: fmtDate(s.coveredFrom), coveredThrough: fmtDate(s.coveredThrough) })),
    );
  }

  @Roles('CENTER_ADMIN')
  @Post('veri-kaynaklari')
  declare(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = SourceDto.parse(body);
    if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
    const through = dateOf(dto.coveredThrough);
    if (through > new Date()) throw new DomainError('Gelecek bir tarih için kaynak tam beyan edilemez', 'FUTURE_DATE');
    return this.db.tx(ctx, async (tx) => {
      const key = { tenantId_businessId_kind: { tenantId: ctx.tenantId, businessId: dto.businessId, kind: dto.kind } };
      const prev = await tx.dataSource.findUnique({ where: key });
      const s = await tx.dataSource.upsert({
        where: key,
        create: { tenantId: ctx.tenantId, businessId: dto.businessId, kind: dto.kind, name: dto.name, lastSuccessAt: new Date(), coveredThrough: through },
        update: { name: dto.name, lastSuccessAt: new Date(), coveredThrough: through },
      });
      await tx.auditLog.create({
        data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'data_source.declare', entity: 'data_source', entityId: s.id, data: { kind: dto.kind, from: fmtDate(prev?.coveredThrough ?? null), to: dto.coveredThrough } },
      });
      return { id: s.id, coveredThrough: dto.coveredThrough };
    });
  }
}
