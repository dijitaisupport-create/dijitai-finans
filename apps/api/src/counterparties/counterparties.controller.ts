import { Body, Controller, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { addMonths, ageOpenItems, AgingResult, COUNTERPARTY_CLASSES, COUNTERPARTY_CLASS_LABEL, COLLECTION_STATUS_LABEL, DUE_STATUS_LABEL, money, monthOf, openQueue, PAYMENT_STATUS_LABEL, periodFlows, PeriodFlowRow, settleItems, SettleItem, SettlePayment, sumAging, todayInTz } from '@dijitai-finans/core';
import { priceInfoFor } from '../einvoices/einvoices.controller';
import { priceKey } from '@dijitai-finans/core/ubl';
import { normalizeName } from '@dijitai-finans/core/import';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, hasPermission, inScope, scopeFilter } from '../auth/context';

const scopeAllows = (ctx: AuthContext, businessId: string) => inScope(ctx.scope, businessId);

const KINDS = ['CUSTOMER', 'SUPPLIER', 'BOTH'] as const;
const CounterpartyDto = z.object({
  name: z.string().trim().min(2, 'Ad en az 2 karakter').max(120),
  kind: z.enum(KINDS),
  /** Kurum türü: ticari, banka, kamu kurumu, diğer (Paket 09.16) */
  partyClass: z.enum(COUNTERPARTY_CLASSES).optional(),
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
const ListQuery = z.object({ q: z.string().max(80).optional(), kind: z.enum(KINDS).optional(), partyClass: z.enum(COUNTERPARTY_CLASSES).optional(), active: z.enum(['true', 'false', 'all']).default('true') });

type Side = 'RECEIVABLE' | 'PAYABLE';
export interface OpenLine {
  journalId: string;
  memo: string | null;
  branchId: string | null;
  counterpartyId: string | null;
  businessId: string;
  kind: Side;
  date: Date;
  dueDate: Date | null;
  amount: Prisma.Decimal;
  /** F4: ödeme planı taksiti (yoksa tek vade) */
  installment?: { seq: number; count: number };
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
  const rows = await tx.$queryRaw<OpenLine[]>`
    SELECT j.id AS "journalId", j.memo, l."branchId", l."counterpartyId", l."businessId", l.kind::text AS kind, l.date, j."dueDate", l.amount
    FROM journal_line l JOIN journal j ON j."tenantId" = l."tenantId" AND j.id = l."journalId"
    WHERE ${Prisma.join(conds, ' AND ')}
    ORDER BY l.date, j."createdAt"`;
  return expandPaymentPlans(tx, rows);
}

/**
 * F4: ödeme planı olan borç kaydının satırı, taksitlerine bölünür (aynı kayıt tarihi, taksit vadesi ve tutarı).
 * Toplam değişmez; ödemeler en eski taksitten düşer (openQueue FIFO). Plan yalnız tek borç satırlı kayıtta kurulabilir.
 */
async function expandPaymentPlans(tx: Tx, rows: OpenLine[]): Promise<OpenLine[]> {
  const ids = [...new Set(rows.filter((r) => r.kind === 'PAYABLE' && r.amount.lt(0)).map((r) => r.journalId))];
  if (!ids.length) return rows;
  const inst = await tx.paymentPlanInstallment.findMany({ where: { journalId: { in: ids } }, orderBy: [{ journalId: 'asc' }, { seq: 'asc' }] });
  if (!inst.length) return rows;
  const plan = new Map<string, typeof inst>();
  for (const i of inst) plan.set(i.journalId, [...(plan.get(i.journalId) ?? []), i]);
  return rows.flatMap((r) => {
    const p = r.kind === 'PAYABLE' && r.amount.lt(0) ? plan.get(r.journalId) : undefined;
    if (!p) return [r];
    return p.map((i) => ({ ...r, memo: `${r.memo ?? ''} · Taksit ${i.seq}/${p.length}`.replace(/^ · /, ''), dueDate: i.dueDate, amount: i.amount.neg(), installment: { seq: i.seq, count: p.length } }));
  });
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
      if (f.partyClass) where.partyClass = f.partyClass;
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
          return { id: c.id, name: c.name, kind: c.kind, partyClass: c.partyClass, active: c.active, hasTaxId: !!c.taxId, receivable: rec.balance, receivableOverdue: rec.overdue, payable: pay.balance, payableOverdue: pay.overdue, lastMovement: last };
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
      const c = await tx.counterparty.create({ data: { tenantId: ctx.tenantId, name: dto.name, kind: dto.kind, partyClass: dto.partyClass ?? 'TRADE', taxId: dto.taxId ?? null, note: dto.note ?? null } });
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
        data: { name: dto.name, kind: dto.kind, partyClass: dto.partyClass, taxId: dto.taxId === undefined ? undefined : dto.taxId, note: dto.note === undefined ? undefined : dto.note, active: dto.active },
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
      const rows = await tx.$queryRaw<{ journalId: string; date: Date; dueDate: Date | null; type: string; memo: string | null; kind: Side; businessId: string; amount: Prisma.Decimal; reversed: boolean; isReversal: boolean; documentNo: string | null; waybillNo: string | null }[]>`
        SELECT j.id AS "journalId", l.date, j."dueDate", j.type, j.memo, j."documentNo", j."waybillNo", l.kind::text AS kind, l."businessId", l.amount,
          (j."reversedById" IS NOT NULL) AS reversed, (j."reversalOfId" IS NOT NULL) AS "isReversal"
        FROM journal_line l JOIN journal j ON j."tenantId" = l."tenantId" AND j.id = l."journalId"
        WHERE ${Prisma.join(conds, ' AND ')}
        ORDER BY l.date, j."createdAt"`;
      // Yürüyen bakiye işletme ve taraf bazında ayrı tutulur: aynı carinin farklı işletmelerdeki bakiyeleri birbirine karışmaz
      const run = new Map<string, Prisma.Decimal>();
      const statement = rows.map((r) => {
        const delta = r.kind === 'RECEIVABLE' ? r.amount : r.amount.neg();
        const rk = `${r.businessId}|${r.kind}`;
        run.set(rk, (run.get(rk) ?? new Prisma.Decimal(0)).plus(delta));
        return { journalId: r.journalId, date: fmtDate(r.date), dueDate: fmtDate(r.dueDate), type: r.type, memo: r.memo, documentNo: r.documentNo, waybillNo: r.waybillNo, side: r.kind, businessId: r.businessId, increase: delta.gt(0) ? delta.toFixed(2) : null, decrease: delta.lt(0) ? delta.abs().toFixed(2) : null, balance: run.get(rk)!.toFixed(2), reversed: r.reversed, isReversal: r.isReversal };
      });
      const lines = await openLines(tx, ctx, asOf, { counterpartyId: id, businessId: q.businessId });
      // Ay özeti: bu ay / geçen ay alınan (borç artışı = fatura, vadeli gider) ve ödenen (borç azalışı); satış tarafında da aynı
      const m = monthOf(asOf);
      const pm = addMonths(m, -1);
      const flow = (side: Side, mm: string) => {
        // Açılıştaki devreden bakiye bu ayın alımı/satışı sayılmaz
        const own = rows.filter((r) => r.kind === side && fmtDate(r.date)!.startsWith(mm) && !String(r.type).startsWith('OPENING'));
        const inc = own.reduce((acc, r) => acc.plus(side === 'RECEIVABLE' ? r.amount : r.amount.neg()), new Prisma.Decimal(0));
        const pos = own.filter((r) => (side === 'RECEIVABLE' ? r.amount.gt(0) : r.amount.lt(0))).reduce((acc, r) => acc.plus(r.amount.abs()), new Prisma.Decimal(0));
        const neg = own.filter((r) => (side === 'RECEIVABLE' ? r.amount.lt(0) : r.amount.gt(0))).reduce((acc, r) => acc.plus(r.amount.abs()), new Prisma.Decimal(0));
        return { increase: pos.toFixed(2), decrease: neg.toFixed(2), net: inc.toFixed(2) };
      };
      // Sıradaki vade: işletme bazında FIFO açık kalemlerin en yakını
      const nextDue = (side: Side) => {
        const byBiz = new Map<string, OpenLine[]>();
        for (const l of lines.filter((x) => x.kind === side)) byBiz.set(l.businessId, [...(byBiz.get(l.businessId) ?? []), l]);
        const items = [...byBiz.values()].flatMap((g) => openQueue(g.map((l) => ({ date: fmtDate(l.date)!, dueDate: fmtDate(l.dueDate), amount: signed(l) })), asOf).items);
        if (!items.length) return null;
        const first = items.reduce((a, b) => (a.due <= b.due ? a : b));
        const sameDay = items.filter((i) => i.due === first.due).reduce((acc, i) => acc.plus(i.rest), money(0));
        return { dueDate: first.due, amount: sameDay.toFixed(2), openItems: items.length };
      };
      const invRows = await tx.eInvoice.findMany({
        where: { OR: [{ counterpartyId: id }, ...(c.taxId ? [{ partyTaxId: c.taxId, counterpartyId: null }] : [])], ...(q.businessId ? { businessId: q.businessId } : {}) },
        orderBy: [{ issueDate: 'desc' }, { number: 'desc' }],
        take: 100,
      });
      const visibleInv = invRows.filter((r) => scopeAllows(ctx, r.businessId));
      const prices = await priceInfoFor(tx, visibleInv);
      const invoices = visibleInv.map((r) => {
        const ls = (r.lines as unknown as { name: string; quantity: string | null; unit: string | null; amount: string }[]) ?? [];
        return {
          id: r.id, businessId: r.businessId, direction: r.direction, number: r.number, issueDate: fmtDate(r.issueDate), dueDate: fmtDate(r.dueDate),
          taxExclusive: money(r.taxExclusive.toString()).toFixed(2), payable: money(r.payable.toString()).toFixed(2), status: r.status, journalId: r.journalId,
          waybillNo: r.waybillNo, waybillDate: fmtDate(r.waybillDate),
          items: ls.slice(0, 3).map((l) => ({ name: l.name, quantity: l.quantity, unit: l.unit, amount: l.amount })), itemCount: ls.length,
          priceAlert: prices.get(r.id)?.alert ?? false,
        };
      });
      // İşletme bazında bakiye (kesin ayrı)
      const bizIds = [...new Set(lines.map((l) => l.businessId))];
      const byBusiness = bizIds.map((b) => {
        const own = lines.filter((l) => l.businessId === b);
        const pay = ageGrouped(own.filter((l) => l.kind === 'PAYABLE'), asOf);
        const rec = ageGrouped(own.filter((l) => l.kind === 'RECEIVABLE'), asOf);
        return { businessId: b, payable: pay.balance, payableOverdue: pay.overdue, receivable: rec.balance, receivableOverdue: rec.overdue };
      });
      // Elle girilen faturalar (fatura no ile; e-Faturadan gelen kayıtlar e-Fatura listesinde)
      const eJournalIds = new Set(invRows.map((r) => r.journalId).filter(Boolean) as string[]);
      const jConds: Prisma.Sql[] = [Prisma.sql`j."counterpartyId" = ${id}::uuid`, Prisma.sql`j."reversalOfId" IS NULL`, Prisma.sql`j.date <= ${asOf}::date`];
      if (q.businessId) jConds.push(Prisma.sql`j."businessId" = ${q.businessId}::uuid`);
      const docJournals = await tx.$queryRaw<{ id: string; businessId: string; date: Date; dueDate: Date | null; type: string; documentNo: string | null; waybillNo: string | null; memo: string | null; reversed: boolean; amount: Prisma.Decimal; category: string | null; paid: boolean; costLines: number }[]>`
        SELECT j.id, j."businessId", j.date, j."dueDate", j.type, j."documentNo", j."waybillNo", j.memo, (j."reversedById" IS NOT NULL) AS reversed,
          COALESCE(SUM(l.amount) FILTER (WHERE l.kind IN ('OPEX','COGS')), 0) AS amount,
          MIN(l.category) FILTER (WHERE l.kind IN ('OPEX','COGS')) AS category,
          bool_or(l.kind IN ('CASH','BANK')) AS paid,
          (COUNT(*) FILTER (WHERE l.kind IN ('OPEX','COGS')))::int AS "costLines"
        FROM journal j JOIN journal_line l ON l."tenantId" = j."tenantId" AND l."journalId" = j.id
        WHERE ${Prisma.join(jConds, ' AND ')}
        GROUP BY j.id ORDER BY j.date DESC, j."createdAt" DESC LIMIT 300`;
      const visibleJ = docJournals.filter((j) => scopeAllows(ctx, j.businessId));
      const manualInvoices = visibleJ
        .filter((j) => !eJournalIds.has(j.id) && j.costLines > 0)
        .map((j) => ({ journalId: j.id, businessId: j.businessId, date: fmtDate(j.date), dueDate: fmtDate(j.dueDate), type: j.type, documentNo: j.documentNo, waybillNo: j.waybillNo, category: j.category, amount: money(j.amount.toString()).toFixed(2), reversed: j.reversed, paid: j.paid }));
      // Ödemeler ve tahsilatlar
      const payments = statement
        .filter((r) => (r.type === 'PAYMENT' || r.type === 'COLLECTION') && !r.isReversal)
        .map((r) => ({ journalId: r.journalId, date: r.date, type: r.type, businessId: r.businessId, amount: r.decrease ?? r.increase ?? '0.00', memo: r.memo, reversed: r.reversed }))
        .concat(manualInvoices.filter((m) => m.paid).map((m) => ({ journalId: m.journalId, date: m.date, type: m.type, businessId: m.businessId, amount: m.amount, memo: m.documentNo ? `Peşin ödenen fatura ${m.documentNo}` : 'Peşin ödenen alış', reversed: m.reversed })))
        .sort((a, b) => (a.date! < b.date! ? 1 : -1));
      // Alınan ürünler ve fiyat geçmişi (e-Fatura kalemlerinden; elle girişte kalem adı yoktur)
      type Pt = { date: string; unitPrice: string | null; quantity: string | null; amount: string; invoiceId: string; number: string; businessId: string };
      const prod = new Map<string, { name: string; unit: string | null; quantity: Prisma.Decimal | null; amount: Prisma.Decimal; invoices: number; points: Pt[] }>();
      for (const r of visibleInv.filter((x) => x.direction === 'IN' && x.status !== 'IGNORED')) {
        for (const l of ((r.lines as unknown as { name: string; quantity: string | null; unit: string | null; amount: string; unitPrice: string | null }[]) ?? [])) {
          if (!l.name) continue;
          const k = priceKey(l.name, l.unit);
          const e = prod.get(k) ?? { name: l.name, unit: l.unit, quantity: new Prisma.Decimal(0), amount: new Prisma.Decimal(0), invoices: 0, points: [] };
          e.amount = e.amount.plus(l.amount || '0');
          if (e.quantity && l.quantity) e.quantity = e.quantity.plus(l.quantity);
          else e.quantity = null;
          e.invoices += 1;
          e.points.push({ date: fmtDate(r.issueDate)!, unitPrice: l.unitPrice, quantity: l.quantity, amount: money(l.amount || '0').toFixed(2), invoiceId: r.id, number: r.number, businessId: r.businessId });
          prod.set(k, e);
        }
      }
      const products = [...prod.values()]
        .map((p) => {
          const pts = p.points.sort((a, b) => (a.date < b.date ? -1 : 1));
          const priced = pts.filter((x) => x.unitPrice);
          const last = priced[priced.length - 1] ?? null;
          const prev = priced[priced.length - 2] ?? null;
          const changePct = last && prev && Number(prev.unitPrice) !== 0 ? money(last.unitPrice!).minus(prev.unitPrice!).div(prev.unitPrice!).times(100).toDecimalPlaces(1).toFixed(1) : null;
          return { name: p.name, unit: p.unit, quantity: p.quantity ? p.quantity.toFixed(3).replace(/\.?0+$/, '') : null, amount: p.amount.toFixed(2), invoices: p.invoices, lastDate: pts[pts.length - 1]?.date ?? null, lastUnitPrice: last?.unitPrice ? money(last.unitPrice).toFixed(2) : null, previousUnitPrice: prev?.unitPrice ? money(prev.unitPrice).toFixed(2) : null, changePct, history: pts.slice(-24).reverse() };
        })
        .sort((a, b) => Number(b.amount) - Number(a.amount));
      // İrsaliyeler (e-Fatura ve elle giriş)
      const waybills = [
        ...visibleInv.filter((r) => r.waybillNo).map((r) => ({ waybillNo: r.waybillNo!, date: r.waybillDate ?? r.issueDate, businessId: r.businessId, invoiceNo: r.number, source: 'E_INVOICE' as const, ref: r.id })),
        ...manualInvoices.filter((m) => m.waybillNo).map((m) => ({ waybillNo: m.waybillNo!, date: m.date, businessId: m.businessId, invoiceNo: m.documentNo, source: 'MANUAL' as const, ref: m.journalId })),
      ].sort((a, b) => (a.date! < b.date! ? 1 : -1));
      // Belgeler: yalnız belge izni olanlara
      const canDocs = hasPermission(ctx, 'documents');
      const documents = canDocs
        ? (
            await tx.document.findMany({
              where: { removedAt: null, OR: [{ journalId: { in: [...new Set([...rows.map((r) => r.journalId), ...visibleJ.map((j) => j.id)])] } }, { eInvoiceId: { in: visibleInv.map((r) => r.id) } }] },
              orderBy: { createdAt: 'desc' },
              take: 200,
              select: { id: true, kind: true, fileName: true, size: true, createdAt: true, journalId: true, eInvoiceId: true, businessId: true },
            })
          ).filter((d) => scopeAllows(ctx, d.businessId))
        : null;
      return {
        id: c.id,
        name: c.name,
        kind: c.kind,
        partyClass: c.partyClass,
        partyClassLabel: COUNTERPARTY_CLASS_LABEL[c.partyClass as keyof typeof COUNTERPARTY_CLASS_LABEL] ?? c.partyClass,
        taxId: c.taxId,
        note: c.note,
        active: c.active,
        asOf,
        receivable: ageGrouped(lines.filter((l) => l.kind === 'RECEIVABLE'), asOf),
        payable: ageGrouped(lines.filter((l) => l.kind === 'PAYABLE'), asOf),
        statement: statement.reverse().slice(0, 500),
        months: { current: m, previous: pm },
        flows: {
          payable: { current: flow('PAYABLE', m), previous: flow('PAYABLE', pm) },
          receivable: { current: flow('RECEIVABLE', m), previous: flow('RECEIVABLE', pm) },
        },
        nextDue: { payable: nextDue('PAYABLE'), receivable: nextDue('RECEIVABLE') },
        invoices,
        byBusiness,
        manualInvoices,
        payments,
        products,
        waybills,
        documents,
      };
    });
  }

  /**
   * Paket 09.16: cari işlemleri. Her alış/satış belgesi için toplam, ödenen, kalan, vade, ödeme durumu ve vade durumu
   * (ayrı ayrı); ödemelerin tarihi, hesabı, yöntemi ve kaydeden kullanıcı. Durum gerçekleşen hareketlerden hesaplanır
   * (ödemeler en eski belgeden kapanır). Peşin alışlar cari bakiyesi sıfır olsa da listede "Ödendi" olarak kalır.
   */
  @CenterStaff()
  @Get('cariler/:id/islemler')
  transactions(@Auth() ctx: AuthContext, @Param('id') id: string, @Query() query: unknown) {
    uuid.parse(id);
    const q = AsOfQuery.parse(query);
    const today = q.asOf ?? todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.counterparty.findUnique({ where: { id } });
      if (!c) throw new NotFoundException({ message: 'Cari bulunamadı', code: 'NOT_FOUND' });
      const js = await cpJournals(tx, ctx, id, today, q.businessId);
      const accIds = [...new Set(js.flatMap((j) => j.lines.map((l) => l.moneyAccountId)).filter(Boolean) as string[])];
      const accounts = new Map((await tx.moneyAccount.findMany({ where: { id: { in: accIds } }, select: { id: true, name: true, kind: true } })).map((a) => [a.id, a]));
      const users = new Map((await tx.user.findMany({ where: { id: { in: [...new Set(js.map((j) => j.createdById).filter(Boolean) as string[])] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const canDocs = hasPermission(ctx, 'documents');
      const docCounts = new Map<string, number>();
      if (canDocs) {
        const ds = await tx.document.groupBy({ by: ['journalId'], where: { removedAt: null, journalId: { in: js.map((j) => j.id) } }, _count: { _all: true } });
        for (const d of ds) if (d.journalId) docCounts.set(d.journalId, d._count._all);
      }
      const einv = new Map((await tx.eInvoice.findMany({ where: { journalId: { in: js.map((j) => j.id) } }, select: { journalId: true, number: true, waybillNo: true } })).map((e) => [e.journalId!, e]));
      const method = (j: CpJournal) => {
        const l = j.lines.find((x) => x.moneyAccountId && accounts.get(x.moneyAccountId));
        const a = l ? accounts.get(l.moneyAccountId!) : null;
        return a ? { accountId: a.id, account: a.name, method: a.kind === 'CASH' ? 'Nakit' : a.kind === 'BANK' ? 'Banka' : a.kind === 'POS_PENDING' ? 'Kart (POS)' : a.kind } : null;
      };
      const out: Record<'PAYABLE' | 'RECEIVABLE', unknown> = { PAYABLE: null, RECEIVABLE: null };
      for (const side of ['PAYABLE', 'RECEIVABLE'] as const) {
        const groups = new Map<string, { items: SettleItem[]; payments: SettlePayment[] }>();
        const meta = new Map<string, CpJournal>();
        for (const j of js) {
          const cl = classify(j, side);
          if (!cl) continue;
          meta.set(j.id, j);
          const g = groups.get(j.businessId) ?? { items: [], payments: [] };
          if (cl.item) g.items.push({ ref: j.id, date: j.date, dueDate: j.dueDate, total: cl.item.total, paidAtOnce: cl.item.paidAtOnce });
          if (cl.payment) g.payments.push({ ref: j.id, date: j.date, amount: cl.payment });
          groups.set(j.businessId, g);
        }
        const items: unknown[] = [];
        let advance = money(0);
        for (const [, g] of groups) {
          const r = settleItems(g.items, g.payments, today);
          advance = advance.plus(r.advance);
          for (const it of r.items) {
            const j = meta.get(it.ref)!;
            const e = einv.get(j.id);
            items.push({
              journalId: j.id,
              businessId: j.businessId,
              type: j.type,
              date: it.date,
              dueDate: it.dueDate,
              dueBasis: it.dueBasis,
              total: it.total,
              paid: it.paid,
              remaining: it.remaining,
              paymentStatus: it.paymentStatus,
              paymentStatusLabel: (side === 'PAYABLE' ? PAYMENT_STATUS_LABEL : COLLECTION_STATUS_LABEL)[it.paymentStatus],
              dueStatus: it.dueStatus,
              dueStatusLabel: DUE_STATUS_LABEL[it.dueStatus],
              overdueDays: it.overdueDays,
              lastPaymentDate: it.lastPaymentDate,
              invoiceNo: j.documentNo ?? e?.number ?? null,
              waybillNo: j.waybillNo ?? e?.waybillNo ?? null,
              documents: canDocs ? (docCounts.get(j.id) ?? 0) : null,
              createdBy: j.createdById ? (users.get(j.createdById) ?? 'Sistem') : 'Sistem',
              payments: it.allocations.map((a) => {
                const pj = meta.get(a.paymentRef);
                const m = pj ? method(pj) : null;
                return { journalId: a.paymentRef, date: a.date, amount: a.amount, atOnce: a.atOnce, account: m?.account ?? null, method: m?.method ?? null, recordedBy: pj?.createdById ? (users.get(pj.createdById) ?? 'Sistem') : 'Sistem' };
              }),
            });
          }
        }
        const payments = [...meta.values()]
          .filter((j) => classify(j, side)?.payment)
          .map((j) => ({ journalId: j.id, businessId: j.businessId, date: j.date, type: j.type, amount: classify(j, side)!.payment!, ...(method(j) ?? { account: null, method: null }), recordedBy: j.createdById ? (users.get(j.createdById) ?? 'Sistem') : 'Sistem' }))
          .sort((a, b) => (a.date < b.date ? 1 : -1));
        out[side] = { items, payments, advance: advance.toFixed(2) };
      }
      return { asOf: today, purchases: out.PAYABLE, sales: out.RECEIVABLE };
    });
  }

  /** Paket 09.16: cari kartı aylık ve yıllık özet (alış, ödeme, satış, tahsilat, dönem sonu borç ve alacak) */
  @CenterStaff()
  @Get('cariler/:id/donemler')
  periods(@Auth() ctx: AuthContext, @Param('id') id: string, @Query() query: unknown) {
    uuid.parse(id);
    const q = z.object({ yil: z.coerce.number().int().min(2000).max(2100).optional(), businessId: uuid.optional() }).parse(query);
    const today = todayInTz();
    const year = q.yil ?? Number(today.slice(0, 4));
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.counterparty.findUnique({ where: { id } });
      if (!c) throw new NotFoundException({ message: 'Cari bulunamadı', code: 'NOT_FOUND' });
      const js = await cpJournals(tx, ctx, id, `${year}-12-31`, q.businessId);
      const rows: PeriodFlowRow[] = [];
      for (const j of js) {
        for (const side of ['PAYABLE', 'RECEIVABLE'] as const) {
          const cl = classify(j, side);
          if (!cl) continue;
          if (cl.item) {
            rows.push({ date: j.date, kind: side === 'PAYABLE' ? 'PURCHASE' : 'SALE', amount: cl.item.total });
            if (money(cl.item.paidAtOnce).gt(0)) rows.push({ date: j.date, kind: side === 'PAYABLE' ? 'PAYMENT' : 'COLLECTION', amount: cl.item.paidAtOnce });
          }
          if (cl.payment) rows.push({ date: j.date, kind: side === 'PAYABLE' ? 'PAYMENT' : 'COLLECTION', amount: cl.payment });
        }
      }
      const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`).filter((m) => m <= monthOf(today) || year < Number(today.slice(0, 4)));
      const monthly = periodFlows(rows, months);
      const years = [year - 2, year - 1, year].map(String);
      const yearly = years.map((y) => {
        const f = periodFlows(rows, [y])[0];
        return f;
      });
      return { year, monthly, yearly };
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

interface CpJournal {
  id: string;
  businessId: string;
  type: string;
  date: string;
  dueDate: string | null;
  documentNo: string | null;
  waybillNo: string | null;
  createdById: string | null;
  lines: { kind: string; amount: Prisma.Decimal; moneyAccountId: string | null; counterpartyId: string | null }[];
}

/** Carinin geçerli (ters çevrilmemiş) kayıtları; kapsam dışı işletmeler hariç */
async function cpJournals(tx: Tx, ctx: AuthContext, id: string, asOf: string, businessId?: string): Promise<CpJournal[]> {
  const js = await tx.journal.findMany({
    where: {
      OR: [{ counterpartyId: id }, { lines: { some: { counterpartyId: id } } }],
      reversedById: null,
      reversalOfId: null,
      date: { lte: new Date(`${asOf}T00:00:00Z`) },
      ...(businessId ? { businessId } : {}),
    },
    include: { lines: { select: { kind: true, amount: true, moneyAccountId: true, counterpartyId: true, businessId: true } } },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    take: 2000,
  });
  return js
    .filter((j) => scopeAllows(ctx, j.businessId) && j.lines.every((l) => scopeAllows(ctx, l.businessId)))
    .map((j) => ({ id: j.id, businessId: j.businessId, type: j.type, date: fmtDate(j.date)!, dueDate: fmtDate(j.dueDate), documentNo: j.documentNo, waybillNo: j.waybillNo, createdById: j.createdById, lines: j.lines }));
}

/**
 * Kaydın cari açısından anlamı. Alış tarafı (PAYABLE): gider/maliyet (veya açılış borcu) belge; borç azalışı ödeme.
 * Satış tarafı (RECEIVABLE): gelir (veya açılış alacağı) belge; alacak azalışı tahsilat. Peşin kısım = toplam − cariye
 * yazılan kısım (aynı kaydın kasa/banka/kart ödemesi).
 */
function classify(j: CpJournal, side: 'PAYABLE' | 'RECEIVABLE'): { item?: { total: string; paidAtOnce: string }; payment?: string } | null {
  const sum = (f: (l: CpJournal['lines'][number]) => boolean) => j.lines.filter(f).reduce((s, l) => s.plus(l.amount.toString()), money(0));
  if (side === 'PAYABLE') {
    const cost = sum((l) => l.kind === 'OPEX' || l.kind === 'COGS');
    const accrued = sum((l) => l.kind === 'PAYABLE' && l.amount.lt(0)).neg();
    const paid = sum((l) => l.kind === 'PAYABLE' && l.amount.gt(0));
    const total = cost.gt(0) ? cost : accrued;
    const res: { item?: { total: string; paidAtOnce: string }; payment?: string } = {};
    if (total.gt(0)) res.item = { total: total.toFixed(2), paidAtOnce: (total.gt(accrued) ? total.minus(accrued) : money(0)).toFixed(2) };
    if (paid.gt(0)) res.payment = paid.toFixed(2);
    return res.item || res.payment ? res : null;
  }
  const revenue = sum((l) => l.kind === 'REVENUE').neg();
  const accrued = sum((l) => l.kind === 'RECEIVABLE' && l.amount.gt(0));
  const collected = sum((l) => l.kind === 'RECEIVABLE' && l.amount.lt(0)).neg();
  const total = revenue.gt(0) ? revenue : accrued;
  const res: { item?: { total: string; paidAtOnce: string }; payment?: string } = {};
  if (total.gt(0)) res.item = { total: total.toFixed(2), paidAtOnce: (total.gt(accrued) ? total.minus(accrued) : money(0)).toFixed(2) };
  if (collected.gt(0)) res.payment = collected.toFixed(2);
  return res.item || res.payment ? res : null;
}
