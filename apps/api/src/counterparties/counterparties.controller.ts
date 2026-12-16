import { Body, Controller, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { addMonths, ageOpenItems, AgingResult, money, sumAging, todayInTz } from '@dijitai-finans/core';
import { normalizeName } from '@dijitai-finans/core/import';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, canSeeBusiness, scopeFilter } from '../auth/context';

const KINDS = ['CUSTOMER', 'SUPPLIER', 'BOTH'] as const;
const CounterpartyDto = z.object({
  name: z.string().trim().min(2, 'Ad en az 2 karakter').max(120),
  kind: z.enum(KINDS),
  /** Yalnız belgeden girilen 10 haneli vergi numarası; uydurulmaz, zorunlu değildir */
  taxId: z
    .string()
    .trim()
    .regex(/^\d{10}$/, 'Vergi numarası 10 haneli olmalı')
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  note: z.string().trim().max(300).nullable().optional(),
});
const UpdateDto = CounterpartyDto.partial().extend({ active: z.boolean().optional() });
const AsOfQuery = z.object({ asOf: isoDate.optional(), businessId: uuid.optional() });
const ListQuery = z.object({ q: z.string().max(80).optional(), kind: z.enum(KINDS).optional(), active: z.enum(['true', 'false', 'all']).default('true') });

type Side = 'RECEIVABLE' | 'PAYABLE';
interface OpenLine {
  counterpartyId: string | null;
  businessId: string;
  kind: Side;
  date: Date;
  dueDate: Date | null;
  amount: Prisma.Decimal;
}

/** Bakiyeyi artıran yön +: alacakta borç kaydı, borçta alacak kaydı */
const signed = (l: OpenLine) => (l.kind === 'RECEIVABLE' ? l.amount.toString() : l.amount.neg().toString());

/** Cari ve işletme bazında FIFO yaşlandırma (farklı işletmelerin kalemleri birbirine mahsup edilmez) */
function ageGrouped(lines: OpenLine[], asOf: string): AgingResult {
  const groups = new Map<string, OpenLine[]>();
  for (const l of lines) {
    const k = l.businessId;
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  return sumAging([...groups.values()].map((g) => ageOpenItems(g.map((l) => ({ date: fmtDate(l.date)!, dueDate: fmtDate(l.dueDate), amount: signed(l) })), asOf)));
}

export async function openLines(tx: Tx, ctx: AuthContext, asOf: string, opts: { businessId?: string; counterpartyId?: string } = {}): Promise<OpenLine[]> {
  const conds: Prisma.Sql[] = [scopeFilter(ctx.scope, 'l'), Prisma.sql`l.kind IN ('RECEIVABLE','PAYABLE')`, Prisma.sql`l.date <= ${asOf}::date`];
  if (opts.businessId) conds.push(Prisma.sql`l."businessId" = ${opts.businessId}::uuid`);
  if (opts.counterpartyId) conds.push(Prisma.sql`l."counterpartyId" = ${opts.counterpartyId}::uuid`);
  return tx.$queryRaw<OpenLine[]>`
    SELECT l."counterpartyId", l."businessId", l.kind::text AS kind, l.date, j."dueDate", l.amount
    FROM journal_line l JOIN journal j ON j."tenantId" = l."tenantId" AND j.id = l."journalId"
    WHERE ${Prisma.join(conds, ' AND ')}
    ORDER BY l.date, j."createdAt"`;
}

/** Cari hesaplar (müşteri/tedarikçi) ve borç/alacak yaşlandırması. Patron rolüne kapalıdır. */
@Controller()
export class CounterpartiesController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get('cariler')
  list(@Auth() ctx: AuthContext, @Query() query: unknown) {
    const f = ListQuery.parse(query);
    const asOf = todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const where: Prisma.CounterpartyWhereInput = {};
      if (f.kind) where.kind = f.kind === 'BOTH' ? 'BOTH' : { in: [f.kind, 'BOTH'] };
      if (f.active !== 'all') where.active = f.active === 'true';
      let list = await tx.counterparty.findMany({ where, orderBy: { name: 'asc' } });
      if (f.q) {
        const words = normalizeName(f.q).split(' ').filter(Boolean);
        list = list.filter((c) => words.every((w) => normalizeName(c.name).includes(w)));
      }
      const lines = await openLines(tx, ctx, asOf);
      return {
        asOf,
        items: list.map((c) => {
          const mine = lines.filter((l) => l.counterpartyId === c.id);
          const rec = ageGrouped(mine.filter((l) => l.kind === 'RECEIVABLE'), asOf);
          const pay = ageGrouped(mine.filter((l) => l.kind === 'PAYABLE'), asOf);
          const last = mine.length ? fmtDate(mine[mine.length - 1].date) : null;
          return { id: c.id, name: c.name, kind: c.kind, active: c.active, hasTaxId: !!c.taxId, receivable: rec.balance, receivableOverdue: rec.overdue, payable: pay.balance, payableOverdue: pay.overdue, lastMovement: last };
        }),
      };
    });
  }

  @CenterStaff()
  @Post('cariler')
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = CounterpartyDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.assertUniqueName(tx, dto.name);
      const c = await tx.counterparty.create({ data: { tenantId: ctx.tenantId, name: dto.name, kind: dto.kind, taxId: dto.taxId ?? null, note: dto.note ?? null } });
      // Vergi numarası denetim kaydına yazılmaz
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'counterparty.create', entity: 'counterparty', entityId: c.id, data: { name: c.name, kind: c.kind } } });
      return { id: c.id, name: c.name, kind: c.kind };
    });
  }

  private async assertUniqueName(tx: Tx, name: string, exceptId?: string) {
    const n = normalizeName(name);
    const all = await tx.counterparty.findMany({ select: { id: true, name: true } });
    const hit = all.find((c) => c.id !== exceptId && normalizeName(c.name) === n);
    if (hit) throw new DomainError(`"${hit.name}" adıyla bir cari zaten var`, 'DUPLICATE', 409);
  }

  @CenterStaff()
  @Put('cariler/:id')
  update(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = UpdateDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.counterparty.findUnique({ where: { id } });
      if (!c) throw new NotFoundException({ message: 'Cari bulunamadı', code: 'NOT_FOUND' });
      if (dto.name && dto.name !== c.name) await this.assertUniqueName(tx, dto.name, id);
      if (dto.kind && dto.kind !== c.kind) {
        // Açık bakiyesi olan tarafı dışlayan tür değişikliği engellenir (tüm işletmeler üzerinden)
        const rows = await tx.$queryRaw<{ kind: Side; total: Prisma.Decimal }[]>`
          SELECT kind::text AS kind, SUM(amount) AS total FROM journal_line WHERE "counterpartyId" = ${id}::uuid GROUP BY kind`;
        const has = (k: Side) => rows.some((r) => r.kind === k && !money(r.total.toString()).isZero());
        if (dto.kind === 'SUPPLIER' && has('RECEIVABLE')) throw new DomainError('Açık alacağı olan cari yalnız tedarikçi yapılamaz', 'OPEN_BALANCE', 409);
        if (dto.kind === 'CUSTOMER' && has('PAYABLE')) throw new DomainError('Açık borcu olan cari yalnız müşteri yapılamaz', 'OPEN_BALANCE', 409);
      }
      const u = await tx.counterparty.update({
        where: { id },
        data: { name: dto.name, kind: dto.kind, taxId: dto.taxId === undefined ? undefined : dto.taxId, note: dto.note === undefined ? undefined : dto.note, active: dto.active },
      });
      const changed = Object.keys(dto).filter((k) => k !== 'taxId');
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'counterparty.update', entity: 'counterparty', entityId: id, data: { fields: dto.taxId !== undefined ? [...changed, 'taxId'] : changed, name: u.name, kind: u.kind, active: u.active } } });
      return { id: u.id, name: u.name, kind: u.kind, active: u.active };
    });
  }

  /** Cari kartı: kapsamdaki hareketler (cari ekstresi) ve taraf bazında yaşlandırma */
  @CenterStaff()
  @Get('cariler/:id')
  detail(@Auth() ctx: AuthContext, @Param('id') id: string, @Query() query: unknown) {
    uuid.parse(id);
    const q = AsOfQuery.parse(query);
    const asOf = q.asOf ?? todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.counterparty.findUnique({ where: { id } });
      if (!c) throw new NotFoundException({ message: 'Cari bulunamadı', code: 'NOT_FOUND' });
      const conds: Prisma.Sql[] = [scopeFilter(ctx.scope, 'l'), Prisma.sql`l."counterpartyId" = ${id}::uuid`, Prisma.sql`l.date <= ${asOf}::date`];
      if (q.businessId) conds.push(Prisma.sql`l."businessId" = ${q.businessId}::uuid`);
      const rows = await tx.$queryRaw<{ journalId: string; date: Date; dueDate: Date | null; type: string; memo: string | null; documentNo: string | null; waybillNo: string | null; kind: Side; businessId: string; amount: Prisma.Decimal; reversed: boolean; isReversal: boolean }[]>`
        SELECT j.id AS "journalId", l.date, j."dueDate", j.type, j.memo, j."documentNo", j."waybillNo", l.kind::text AS kind, l."businessId", l.amount,
          (j."reversedById" IS NOT NULL) AS reversed, (j."reversalOfId" IS NOT NULL) AS "isReversal"
        FROM journal_line l JOIN journal j ON j."tenantId" = l."tenantId" AND j.id = l."journalId"
        WHERE ${Prisma.join(conds, ' AND ')}
        ORDER BY l.date, j."createdAt"`;
      const run: Record<Side, Prisma.Decimal> = { RECEIVABLE: new Prisma.Decimal(0), PAYABLE: new Prisma.Decimal(0) };
      const statement = rows.map((r) => {
        const delta = r.kind === 'RECEIVABLE' ? r.amount : r.amount.neg();
        run[r.kind] = run[r.kind].plus(delta);
        return { journalId: r.journalId, date: fmtDate(r.date), dueDate: fmtDate(r.dueDate), type: r.type, memo: r.memo, documentNo: r.documentNo, waybillNo: r.waybillNo, side: r.kind, businessId: r.businessId, increase: delta.gt(0) ? delta.toFixed(2) : null, decrease: delta.lt(0) ? delta.abs().toFixed(2) : null, balance: run[r.kind].toFixed(2), reversed: r.reversed, isReversal: r.isReversal };
      });
      const lines = await openLines(tx, ctx, asOf, { counterpartyId: id, businessId: q.businessId });
      // Bu ay ve geçen ay: alınan (borç doğan alış/fatura) ve ödenen; satış tarafında satılan ve tahsil edilen
      const m = asOf.slice(0, 7);
      const pm = addMonths(m, -1);
      const sumBy = (side: Side, sign: 1 | -1, mm: string) =>
        statement.filter((r) => r.side === side && r.date?.slice(0, 7) === mm).reduce((a, r) => a.plus(sign === 1 ? (r.increase ?? 0) : (r.decrease ?? 0)), new Prisma.Decimal(0)).toFixed(2);
      const activity = {
        month: m, previousMonth: pm,
        purchased: { current: sumBy('PAYABLE', 1, m), previous: sumBy('PAYABLE', 1, pm) },
        paid: { current: sumBy('PAYABLE', -1, m), previous: sumBy('PAYABLE', -1, pm) },
        sold: { current: sumBy('RECEIVABLE', 1, m), previous: sumBy('RECEIVABLE', 1, pm) },
        collected: { current: sumBy('RECEIVABLE', -1, m), previous: sumBy('RECEIVABLE', -1, pm) },
      };
      // Bu cariye bağlı e-Faturalar (alış ve satış)
      const invoices = (await tx.eInvoice.findMany({ where: { counterpartyId: id, ...(q.businessId ? { businessId: q.businessId } : {}) }, orderBy: { issueDate: 'desc' }, take: 200 }))
        .filter((i) => canSeeBusiness(ctx.scope, i.businessId))
        .map((i) => ({ id: i.id, number: i.number, direction: i.direction, issueDate: fmtDate(i.issueDate), dueDate: fmtDate(i.dueDate), businessId: i.businessId, taxExclusive: i.taxExclusive.toFixed(2), payable: i.payable.toFixed(2), status: i.status, journalId: i.journalId, lines: Array.isArray(i.lines) ? (i.lines as { name?: string }[]).slice(0, 3).map((l) => l.name ?? '').filter(Boolean) : [] }));
      return {
        id: c.id,
        name: c.name,
        kind: c.kind,
        taxId: c.taxId,
        note: c.note,
        active: c.active,
        asOf,
        receivable: ageGrouped(lines.filter((l) => l.kind === 'RECEIVABLE'), asOf),
        payable: ageGrouped(lines.filter((l) => l.kind === 'PAYABLE'), asOf),
        activity,
        invoices,
        statement: statement.reverse().slice(0, 500),
      };
    });
  }

  /**
   * Borç/alacak özeti. Defterdeki toplam = carilere dağılan + cari atanmamış.
   * Cari atanmamış tutar gizlenmez, ayrı satırda gösterilir.
   */
  @CenterStaff()
  @Get('borc-alacak')
  summary(@Auth() ctx: AuthContext, @Query() query: unknown) {
    const q = AsOfQuery.parse(query);
    const asOf = q.asOf ?? todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const lines = await openLines(tx, ctx, asOf, { businessId: q.businessId });
      const cps = await tx.counterparty.findMany({ select: { id: true, name: true, kind: true, active: true } });
      const side = (k: Side) => {
        const own = lines.filter((l) => l.kind === k);
        const ledgerTotal = own.reduce((s, l) => s.plus(signed(l)), new Prisma.Decimal(0));
        const ids = Array.from(new Set(own.map((l) => l.counterpartyId).filter(Boolean) as string[]));
        const rows = ids
          .map((id) => {
            const cp = cps.find((c) => c.id === id)!;
            return { counterpartyId: id, name: cp.name, active: cp.active, ...ageGrouped(own.filter((l) => l.counterpartyId === id), asOf) };
          })
          .filter((r) => !money(r.balance).isZero() || !money(r.open).isZero())
          .sort((a, b) => money(b.overdue).cmp(money(a.overdue)) || money(b.balance).cmp(money(a.balance)));
        const unassignedLines = own.filter((l) => !l.counterpartyId);
        const unassigned = ageGrouped(unassignedLines, asOf);
        const assigned = sumAging(rows);
        return { ledgerTotal: ledgerTotal.toFixed(2), total: sumAging([assigned, unassigned]), assigned, unassigned: { ...unassigned, lineCount: unassignedLines.length }, rows };
      };
      return { asOf, receivables: side('RECEIVABLE'), payables: side('PAYABLE') };
    });
  }
}
