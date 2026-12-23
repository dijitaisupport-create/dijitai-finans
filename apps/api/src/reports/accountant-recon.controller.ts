import { Body, Controller, ForbiddenException, Get, Header, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, type Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { month, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, canSeeBusiness } from '../auth/context';

export const RECON_METRICS = ['NET_REVENUE', 'COGS', 'OPEX', 'CASH_BANK', 'RECEIVABLES', 'PAYABLES', 'STOCK_VALUE'] as const;
type Metric = (typeof RECON_METRICS)[number];
const LABEL: Record<Metric, string> = {
  NET_REVENUE: 'Net satış (iade ve indirim düşülmüş)',
  COGS: 'Satılan ürün/hizmet maliyeti',
  OPEX: 'Faaliyet giderleri',
  CASH_BANK: 'Ay sonu kasa ve banka bakiyesi',
  RECEIVABLES: 'Ay sonu ticari alacaklar',
  PAYABLES: 'Ay sonu ticari borçlar',
  STOCK_VALUE: 'Ay sonu stok değeri',
};
const MEASURE: Record<Metric, 'period_total' | 'point_balance'> = { NET_REVENUE: 'period_total', COGS: 'period_total', OPEX: 'period_total', CASH_BANK: 'point_balance', RECEIVABLES: 'point_balance', PAYABLES: 'point_balance', STOCK_VALUE: 'point_balance' };

const Q = z.object({ businessId: uuid, month });
const SaveDto = z.object({
  businessId: uuid,
  month,
  lines: z.array(z.object({
    metric: z.enum(RECON_METRICS),
    officialValue: z.union([z.null(), z.string().trim().regex(/^-?\d{1,15}(\.\d{1,2})?$/, 'Tutarı sayı olarak girin')]),
    note: z.string().trim().max(500).nullable().optional(),
  })).min(1).max(RECON_METRICS.length),
});

/**
 * Sistem zinciri F9 — aylık mali müşavir mutabakatı (iskelet). Sistem değeri defterden hesaplanır; faturasız kayıtlar ve
 * belgesiz kasalar resmî kayıtta yer almadığı için karşılaştırma tabanına girmez, ayrıca toplam olarak gösterilir.
 * Resmî değer (Luca) ve açıklama elle girilir. Stok değeri kaynağı (HolyCup Master) bağlanana kadar "kaynak yok".
 */
@Controller('musavir-mutabakati')
export class AccountantReconController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get()
  get(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = Q.parse(raw);
    this.assertBusiness(ctx, q.businessId);
    return this.db.tx(ctx, (tx) => this.build(tx, q.businessId, q.month));
  }

  @CenterStaff()
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async csv(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = Q.parse(raw);
    this.assertBusiness(ctx, q.businessId);
    const r = await this.db.tx(ctx, (tx) => this.build(tx, q.businessId, q.month));
    const n = (v: string | null) => (v == null ? '' : Number(v).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }));
    const esc = (s: string) => (/[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const head = ['Ölçü', 'Sistem (faturalı)', 'Resmî kayıt (Luca)', 'Fark', 'Durum', 'Açıklama'];
    const rows = r.lines.map((l) => [l.label, n(l.system), n(l.official), n(l.difference), l.statusLabel, l.note ?? ''].map(esc).join(';'));
    return `\uFEFF${esc(`${r.business} · ${r.month} müşavir mutabakatı (yönetimsel, resmî beyan değildir)`)}\n${head.join(';')}\n${rows.join('\n')}\n`;
  }

  @CenterStaff()
  @RequirePermission('approve')
  @Put()
  save(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = SaveDto.parse(body);
    this.assertBusiness(ctx, dto.businessId);
    if (new Set(dto.lines.map((l) => l.metric)).size !== dto.lines.length) throw new DomainError('Her ölçü bir kez girilir', 'DUPLICATE_METRIC', 400);
    return this.db.tx(ctx, async (tx) => {
      for (const l of dto.lines) {
        const data = { officialValue: l.officialValue == null ? null : core.money(l.officialValue).toFixed(2), note: l.note?.trim() || null, updatedById: ctx.userId };
        await tx.accountantReconLine.upsert({
          where: { tenantId_businessId_month_metric: { tenantId: ctx.tenantId, businessId: dto.businessId, month: dto.month, metric: l.metric } },
          create: { tenantId: ctx.tenantId, businessId: dto.businessId, month: dto.month, metric: l.metric, ...data },
          update: data,
        });
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'accountant_recon.save', entity: 'business', entityId: dto.businessId, data: { month: dto.month, lines: dto.lines.map((l) => [l.metric, l.officialValue]) } } });
      return this.build(tx, dto.businessId, dto.month);
    });
  }

  private assertBusiness(ctx: AuthContext, businessId: string) {
    if (!canSeeBusiness(ctx.scope, businessId)) throw new ForbiddenException({ message: 'Mutabakat işletmenin tamamını görme yetkisi ister', code: 'OUT_OF_SCOPE' });
  }

  private async build(tx: Tx, businessId: string, m: string) {
    const biz = await tx.business.findUnique({ where: { id: businessId }, select: { shortName: true } });
    if (!biz) throw new DomainError('İşletme bulunamadı', 'INVALID_REFERENCE', 404);
    const { from, to } = core.monthRange(m);
    const today = core.todayInTz();
    // Dönem toplamları: faturalı (resmî tabana girer) ve faturasız ayrı
    const flows = await tx.$queryRaw<{ kind: string; invoiceless: boolean; s: string }[]>`
      SELECT l.kind::text AS kind, j.invoiceless, SUM(l.amount)::text AS s
      FROM journal_line l JOIN journal j ON j."tenantId" = l."tenantId" AND j.id = l."journalId"
      WHERE l."businessId" = ${businessId}::uuid AND l.date BETWEEN ${from}::date AND ${to}::date AND l.kind IN ('REVENUE','CONTRA_REVENUE','COGS','OPEX')
      GROUP BY 1, 2`;
    const f = (kind: string, invoiceless: boolean) => new core.Decimal(flows.find((x) => x.kind === kind && x.invoiceless === invoiceless)?.s ?? 0);
    const net = (inv: boolean) => f('REVENUE', inv).neg().minus(f('CONTRA_REVENUE', inv));
    // Ay sonu bakiyeleri (belgesiz kasalar resmî tabanın dışında)
    const bal = await tx.$queryRaw<{ kind: string; informal: boolean; s: string }[]>`
      SELECT l.kind::text AS kind, COALESCE(a.informal, false) AS informal, SUM(l.amount)::text AS s
      FROM journal_line l LEFT JOIN money_account a ON a."tenantId" = l."tenantId" AND a.id = l."moneyAccountId"
      WHERE l."businessId" = ${businessId}::uuid AND l.date <= ${to}::date AND l.kind IN ('CASH','BANK','RECEIVABLE','PAYABLE')
      GROUP BY 1, 2`;
    const b = (kinds: string[], informal: boolean) => bal.filter((x) => kinds.includes(x.kind) && x.informal === informal).reduce((s, x) => s.plus(x.s), new core.Decimal(0));
    const system: Record<Metric, core.Decimal | null> = {
      NET_REVENUE: net(false), COGS: f('COGS', false), OPEX: f('OPEX', false),
      CASH_BANK: b(['CASH', 'BANK'], false), RECEIVABLES: b(['RECEIVABLE'], false), PAYABLES: b(['PAYABLE'], false).neg(),
      STOCK_VALUE: null,
    };
    const offBook: Partial<Record<Metric, core.Decimal>> = { NET_REVENUE: net(true), COGS: f('COGS', true), OPEX: f('OPEX', true), CASH_BANK: b(['CASH', 'BANK'], true) };
    const saved = await tx.accountantReconLine.findMany({ where: { businessId, month: m } });
    const lines = RECON_METRICS.map((metric) => {
      const s = system[metric];
      const row = saved.find((x) => x.metric === metric);
      const official = row?.officialValue == null ? null : new core.Decimal(row.officialValue.toString());
      const diff = s != null && official != null ? s.minus(official) : null;
      const note = row?.note ?? null;
      const status = s == null ? 'NO_SOURCE' : official == null ? 'MISSING_OFFICIAL' : diff!.isZero() ? 'MATCH' : note ? 'EXPLAINED' : 'UNEXPLAINED';
      const statusLabel = { NO_SOURCE: metric === 'STOCK_VALUE' ? 'Kaynak yok (HolyCup Master bağlanınca)' : 'Kaynak yok', MISSING_OFFICIAL: 'Resmî değer girilmedi', MATCH: 'Mutabık', EXPLAINED: 'Fark açıklandı', UNEXPLAINED: 'Fark açıklanmadı' }[status];
      const off = offBook[metric];
      return {
        metric, label: LABEL[metric], measure: MEASURE[metric],
        system: s == null ? null : s.toFixed(2), official: official == null ? null : official.toFixed(2), difference: diff == null ? null : diff.toFixed(2),
        offBook: off && !off.isZero() ? off.toFixed(2) : null, status, statusLabel, note,
      };
    });
    const counts = lines.reduce((c, l) => ({ ...c, [l.status]: (c[l.status] ?? 0) + 1 }), {} as Record<string, number>);
    return {
      businessId, business: biz.shortName, month: m, partial: to > today, from, to, lines, counts,
      complete: lines.every((l) => l.status === 'MATCH' || l.status === 'EXPLAINED' || l.status === 'NO_SOURCE'),
      notes: [
        'Yönetimsel karşılaştırmadır; resmî beyan veya yasal konsolidasyon yerine geçmez.',
        'Sistem değeri faturalı kayıtlardan hesaplanır; faturasız kayıtlar ve belgesiz kasalar resmî kayıtta yer almadığı için ayrı gösterilir.',
        'Resmî değerler Luca mizanından elle girilir. Müşavirin istediği biçim netleşince otomatik aktarım eklenecek.',
      ],
    };
  }
}
