import { Injectable } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../common/prisma.service';
import { fmtDate } from '../common/validate';
import { AuthContext, hasPermission, inScope, scopeFilter } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { ReportService } from '../reports/report.service';
import { PlanningService } from '../planning/planning.service';
import { ReportsController } from '../reports/reports.controller';
import { ForecastController } from '../forecast/forecast.controller';
import { BudgetController } from '../budget/budget.controller';
import { EmployeesController } from '../employees/employees.controller';
import { ReconciliationController } from '../reconciliation/reconciliation.controller';
import { DayEndController } from '../dayend/dayend.controller';
import { IntercoController } from '../interco/interco.controller';
import { CounterpartiesController } from '../counterparties/counterparties.controller';
import { BillsController } from '../bills/bills.controller';
import { ProfitabilityController } from '../profitability/profitability.controller';
import { BriefController } from '../brief/brief.controller';
import { SummaryController } from '../summary/summary.controller';
import { missingDocuments } from '../documents/documents.controller';
import { priceInfoFor } from '../einvoices/einvoices.controller';
import { controlSettings } from '../settings/control-settings.controller';
import { untrusted } from './types';

/**
 * Dijitai AI'nin TEK veri kapısı: izinli, salt okunur, kapsamı belirlenmiş finansal sorgular. Her yöntem mevcut hesap
 * motorunu (rapor servisi, nakit tahmini, bütçe, personel, mutabakat, kârlılık, fatura analizi) kişinin yetki bağlamıyla
 * çağırır; yeni bir finansal hesap motoru yoktur. Serbest SQL veya model tarafından üretilen sorgu çalıştırılmaz; burada
 * yalnız sabit, parametreli okuma sorguları vardır. Hiçbir yöntem kayıt oluşturmaz, değiştirmez veya silmez.
 */
@Injectable()
export class AiDataService {
  private readonly reportsCtl: ReportsController;
  private readonly forecastCtl: ForecastController;
  private readonly budgetCtl: BudgetController;
  private readonly employeesCtl: EmployeesController;
  private readonly reconCtl: ReconciliationController;
  private readonly dayEndCtl: DayEndController;
  private readonly intercoCtl: IntercoController;
  private readonly agingCtl: CounterpartiesController;
  private readonly billsCtl: BillsController;
  private readonly profitCtl: ProfitabilityController;
  private readonly briefCtl: BriefController;
  private readonly summaryCtl: SummaryController;

  constructor(
    private readonly db: PrismaService,
    ledger: LedgerService,
    private readonly reports: ReportService,
    plan: PlanningService,
  ) {
    this.reportsCtl = new ReportsController(db, reports);
    this.forecastCtl = new ForecastController(db);
    this.budgetCtl = new BudgetController(db);
    this.employeesCtl = new EmployeesController(db, ledger);
    this.reconCtl = new ReconciliationController(db, ledger);
    this.dayEndCtl = new DayEndController(db);
    this.intercoCtl = new IntercoController(db, ledger);
    this.agingCtl = new CounterpartiesController(db);
    this.billsCtl = new BillsController(db, ledger);
    this.profitCtl = new ProfitabilityController(db);
    this.briefCtl = new BriefController(db, ledger, reports);
    this.summaryCtl = new SummaryController(db, reports, plan);
  }
  /** Patron Özeti ile aynı toplu değerler (yalnız izinli toplamlar; patron günlük özeti bunu kullanır) */
  ownerSummary(ctx: AuthContext) {
    return this.summaryCtl.summary(ctx, { compare: 'mtd' });
  }

  /** Grup paneli (dönem toplamları, anlık bakiyeler, satırlar, kaynak güncelliği) */
  panel(ctx: AuthContext, from: string, to: string, businessId?: string, branchId?: string) {
    return this.reportsCtl.panel(ctx, { compare: 'custom', from, to, ...(businessId ? { businessId } : {}), ...(branchId ? { branchId } : {}) });
  }
  monthPanel(ctx: AuthContext, month: string) {
    return this.reportsCtl.panel(ctx, { compare: core.monthOf(core.todayInTz()) === month ? 'mtd' : 'full_month', month });
  }
  monthly(ctx: AuthContext, months: string[], businessId?: string) {
    return this.db.tx(ctx, (tx) => this.reports.monthly(tx, ctx.scope, businessId ? { businessId } : {}, months));
  }
  activities(ctx: AuthContext, from: string, to: string) {
    return this.db.tx(ctx, async (tx) => {
      const acts = await tx.activity.findMany({ where: { active: true }, select: { id: true, name: true } });
      const out: { activityId: string; name: string; metrics: core.SummaryMetrics; missingSources: string[] }[] = [];
      for (const a of acts) {
        const s = await this.reports.summary(tx, ctx.scope, { activityId: a.id }, { from, to });
        if (s.coverage.noData) continue;
        out.push({ activityId: a.id, name: a.name, metrics: s.metrics, missingSources: s.coverage.missingSources ?? [] });
      }
      return out;
    });
  }

  /** Nakit tahmini (kişinin bordro iznine göre maaşlar dahil/hariç) */
  forecast(ctx: AuthContext, horizons = [7, 15, 30, 60, 90]) {
    return this.forecastCtl.compute(ctx, {}, horizons);
  }
  forecastFor(ctx: AuthContext, businessId: string, horizons = [7, 15, 30, 60, 90]) {
    return this.forecastCtl.compute(ctx, { businessId }, horizons);
  }
  budget(ctx: AuthContext, businessId: string, month: string) {
    return this.budgetCtl.view(ctx, { businessId, month });
  }
  /** Personel ve şube maliyeti; maaş rakamları yalnız bordro izniyle döner */
  personnel(ctx: AuthContext, month: string) {
    return this.employeesCtl.list(ctx, { month });
  }
  reconciliation(ctx: AuthContext) {
    return this.reconCtl.queue(ctx);
  }
  dayEnd(ctx: AuthContext, date: string) {
    return this.dayEndCtl.view(ctx, date);
  }
  interco(ctx: AuthContext, from: string, to: string) {
    return this.intercoCtl.view(ctx, from, to);
  }
  aging(ctx: AuthContext) {
    return this.agingCtl.summary(ctx, {});
  }
  billsDue(ctx: AuthContext) {
    return this.billsCtl.due(ctx, {});
  }
  profitability(ctx: AuthContext, businessId: string, month: string) {
    return this.profitCtl.report(ctx, { businessId, month });
  }
  brief(ctx: AuthContext) {
    return this.briefCtl.brief(ctx);
  }
  missingDocs(ctx: AuthContext, from: string, to: string) {
    return this.db.tx(ctx, (tx) => missingDocuments(tx, ctx, from, to));
  }
  settings(ctx: AuthContext) {
    return this.db.tx(ctx, (tx) => controlSettings(tx));
  }

  /** İşletme, şube ve gider kalemi adları (mesajlarda kullanılır; yetki kapsamıyla süzülür) */
  names(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const [biz, br, cats] = await Promise.all([
        tx.business.findMany({ select: { id: true, name: true, shortName: true } }),
        tx.branch.findMany({ select: { id: true, name: true } }),
        tx.expenseCategory.findMany({ where: { active: true }, select: { name: true, kind: true } }),
      ]);
      const asg = await tx.branchAssignment.findMany({ where: { validTo: null }, select: { branchId: true, businessId: true } });
      const visibleBiz = biz.filter((b) => inScope(ctx.scope, b.id) || ctx.scope.businessIds.includes(b.id) || ctx.scope.all);
      const visibleBr = br.filter((b) => { const a = asg.find((x) => x.branchId === b.id); return ctx.scope.all || ctx.scope.branchIds.includes(b.id) || (a && ctx.scope.businessIds.includes(a.businessId)); });
      return {
        business: new Map(visibleBiz.map((b) => [b.id, b.name])),
        branch: new Map(visibleBr.map((b) => [b.id, b.name])),
        businessShort: new Map(visibleBiz.map((b) => [b.id, b.shortName])),
        branchBusiness: new Map(asg.map((a) => [a.branchId, a.businessId])),
        categories: cats,
      };
    });
  }

  /** Gider matrisi: ay × işletme × şube × kalem (OPEX + COGS), yetki kapsamında. Sabit sorgu. */
  expenseMatrix(ctx: AuthContext, from: string, to: string) {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ m: string; businessId: string; branchId: string | null; kind: string; category: string | null; s: string }[]>`
        SELECT to_char(l.date, 'YYYY-MM') m, l."businessId", l."branchId", l.kind::text, l.category, SUM(l.amount)::text s
        FROM journal_line l
        WHERE l.date BETWEEN ${from}::date AND ${to}::date AND l.kind IN ('OPEX','COGS') AND ${scopeFilter(ctx.scope, 'l')}
        GROUP BY 1, 2, 3, 4, 5`;
      return rows.filter((r) => inScope(ctx.scope, r.businessId, r.branchId)).map((r) => ({ month: r.m, businessId: r.businessId, branchId: r.branchId, kind: r.kind, category: r.category ?? 'Kalemsiz', amount: core.money(r.s).toFixed(2) }));
    });
  }

  /** Şube/işletme net satışları (ay bazında), gider oranları için */
  revenueMatrix(ctx: AuthContext, from: string, to: string) {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ m: string; businessId: string; branchId: string | null; s: string }[]>`
        SELECT to_char(l.date, 'YYYY-MM') m, l."businessId", l."branchId", (-SUM(l.amount))::text s
        FROM journal_line l
        WHERE l.date BETWEEN ${from}::date AND ${to}::date AND l.kind IN ('REVENUE','CONTRA_REVENUE') AND ${scopeFilter(ctx.scope, 'l')}
        GROUP BY 1, 2, 3`;
      return rows.filter((r) => inScope(ctx.scope, r.businessId, r.branchId)).map((r) => ({ month: r.m, businessId: r.businessId, branchId: r.branchId, amount: core.money(r.s).toFixed(2) }));
    });
  }

  /**
   * Olası mükerrer gider: aynı işletme, aynı kalem, aynı tutar, aynı karşı taraf (veya ikisi de boş), 3 gün içinde iki ayrı
   * geçerli kayıt. Yalnız tarih ve tutar yetmez; kalem ve karşı taraf da aynı olmalı. Dönem tekilliği veritabanında korunan
   * kayıtlar (maaş, masraf kartı, kira, kredi) karşılaştırılmaz.
   */
  duplicateExpenses(ctx: AuthContext, from: string, to: string) {
    const payroll = hasPermission(ctx, 'payroll');
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ a: string; b: string; businessId: string; branchId: string | null; category: string | null; amount: string; da: Date; db: Date; cp: string | null; emp: boolean }[]>`
        WITH x AS (
          SELECT j.id, j."businessId", j.date, j."counterpartyId", j."employeeId", l.category, l."branchId", l.amount
          FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId"
          WHERE j.type IN ('EXPENSE','EXPENSE_ACCRUAL','COST','COST_ACCRUAL') AND l.kind IN ('OPEX','COGS') AND l.amount > 0
            AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL AND j.date BETWEEN ${from}::date AND ${to}::date
            -- Maaş, masraf kartı, kira ve kredi kayıtlarının dönem tekilliği zaten veritabanında korunur
            AND j."employeeId" IS NULL AND j."recurringExpenseId" IS NULL AND j."leaseId" IS NULL AND j."loanInstallmentId" IS NULL AND j."transferId" IS NULL
            AND ${scopeFilter(ctx.scope, 'l')}
        )
        SELECT x1.id a, x2.id b, x1."businessId", x1."branchId", x1.category, x1.amount::text amount, x1.date da, x2.date db, x1."counterpartyId" cp, (x1."employeeId" IS NOT NULL) emp
        FROM x x1 JOIN x x2 ON x2."businessId" = x1."businessId" AND x2.amount = x1.amount AND x2.id > x1.id
          AND COALESCE(x2.category, '') = COALESCE(x1.category, '')
          AND COALESCE(x2."counterpartyId"::text, '') = COALESCE(x1."counterpartyId"::text, '')
          AND COALESCE(x2."branchId"::text, '') = COALESCE(x1."branchId"::text, '')
          AND abs(x2.date - x1.date) <= 3
        LIMIT 2000`;
      return rows.filter((r) => inScope(ctx.scope, r.businessId, r.branchId) && (payroll || !r.emp)).map((r) => ({ journalA: r.a, journalB: r.b, businessId: r.businessId, branchId: r.branchId, category: r.category ?? 'Kalemsiz', amount: core.money(r.amount).toFixed(2), dateA: fmtDate(r.da)!, dateB: fmtDate(r.db)!, counterpartyId: r.cp, hasCounterparty: !!r.cp, employee: r.emp }));
    });
  }

  /** Açıklamasız ödeme: karşı tarafı ve açıklaması olmayan, eşik üstü ödeme/gider kayıtları */
  unexplainedPayments(ctx: AuthContext, from: string, to: string, min: string) {
    const payroll = hasPermission(ctx, 'payroll');
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; businessId: string; branchId: string | null; date: Date; amount: string; emp: boolean }[]>`
        SELECT j.id, j."businessId", MAX(l."branchId"::text)::uuid "branchId", j.date, SUM(l.amount) FILTER (WHERE l.amount > 0)::text amount, (j."employeeId" IS NOT NULL) emp
        FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId"
        WHERE j.type IN ('PAYMENT','EXPENSE','COST') AND j."counterpartyId" IS NULL AND COALESCE(btrim(j.memo), '') = ''
          AND j."transferId" IS NULL AND j."leaseId" IS NULL AND j."loanInstallmentId" IS NULL AND j."recurringExpenseId" IS NULL AND j."employeeId" IS NULL
          AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL AND j.date BETWEEN ${from}::date AND ${to}::date
          AND ${scopeFilter(ctx.scope, 'l')}
        GROUP BY j.id
        HAVING SUM(l.amount) FILTER (WHERE l.amount > 0) >= ${min}::numeric
        ORDER BY j.date DESC LIMIT 500`;
      return rows.filter((r) => inScope(ctx.scope, r.businessId, r.branchId) && (payroll || !r.emp)).map((r) => ({ journalId: r.id, businessId: r.businessId, branchId: r.branchId, date: fmtDate(r.date)!, amount: core.money(r.amount).toFixed(2) }));
    });
  }

  /**
   * Gelen faturaların fiyat analizi (mevcut fatura analiz motoru). Tedarikçi ve ürün adları belgeden gelir: güvenilmeyen
   * veri olarak kısaltılır ve temizlenir, talimat olarak yorumlanmaz.
   */
  prices(ctx: AuthContext, days = 90) {
    const today = core.todayInTz();
    const since = core.addDays(today, -days);
    return this.db.tx(ctx, async (tx) => {
      const recent = (await tx.eInvoice.findMany({ where: { direction: 'IN', status: { not: 'IGNORED' }, issueDate: { gte: new Date(`${since}T00:00:00Z`) } }, orderBy: { issueDate: 'desc' }, take: 500 })).filter((r) => inScope(ctx.scope, r.businessId));
      const info = await priceInfoFor(tx, recent, await controlSettings(tx));
      return recent.map((r) => {
        const p = info.get(r.id);
        return {
          id: r.id,
          businessId: r.businessId,
          supplierKey: r.partyTaxId ?? untrusted(r.partyName, 120),
          supplier: untrusted(r.partyName),
          number: untrusted(r.number, 40),
          issueDate: fmtDate(r.issueDate)!,
          currency: r.currency,
          analysis: p?.analysis ?? null,
        };
      });
    });
  }

  /** Mükerrer olabilecek belgeler (aynı/benzer belge işaretli, kaldırılmamış) — belge içeriği okunmaz */
  duplicateDocuments(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.document.findMany({ where: { duplicateOfId: { not: null }, removedAt: null }, select: { id: true, branchId: true, duplicateOfId: true, createdAt: true, docType: true } });
      const br = await tx.branchAssignment.findMany({ where: { validTo: null }, select: { branchId: true, businessId: true } });
      return rows
        .map((r) => ({ ...r, businessId: br.find((b) => b.branchId === r.branchId)?.businessId ?? null }))
        .filter((r) => (r.businessId ? inScope(ctx.scope, r.businessId, r.branchId) : ctx.scope.all));
    });
  }

  /** Faturası 7 günden uzun süredir eşleşmeyen mal kabulleri (beklenen fatura) */
  receiptsWithoutInvoice(ctx: AuthContext, days = 7) {
    const limit = core.addDays(core.todayInTz(), -days);
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; businessId: string; branchId: string | null; receivedDate: Date }[]>`
        SELECT g.id, g."businessId", g."branchId", g."receivedDate" FROM goods_receipt g
        WHERE g.kind = 'RECEIPT' AND g."cancelledAt" IS NULL AND g."receivedDate" < ${limit}::date
          AND NOT EXISTS (SELECT 1 FROM goods_receipt_invoice gi WHERE gi."receiptId" = g.id AND gi."tenantId" = g."tenantId")
        ORDER BY g."receivedDate" LIMIT 500`;
      return rows.filter((r) => inScope(ctx.scope, r.businessId, r.branchId)).map((r) => ({ id: r.id, businessId: r.businessId, branchId: r.branchId, receivedDate: fmtDate(r.receivedDate)! }));
    });
  }

  /** Bekleyen mutabakat incelemeleri (ör. onay bekleyen kasa sayım farkı) */
  pendingCountDiffs(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.reviewItem.findMany({ where: { status: 'OPEN', kind: 'CASH_COUNT_DIFF' }, select: { id: true, businessId: true, branchId: true, title: true, amount: true, createdAt: true } });
      return rows.filter((r) => !r.businessId || inScope(ctx.scope, r.businessId, r.branchId)).map((r) => ({ ...r, amount: r.amount?.toFixed(2) ?? null }));
    });
  }

  /** Kaynak güncelliği: kapsamdaki veri kaynaklarının en eski "kapsadığı gün" değeri */
  freshness(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const src = (await tx.dataSource.findMany({ select: { businessId: true, kind: true, coveredThrough: true, lastSuccessAt: true } })).filter((s) => inScope(ctx.scope, s.businessId));
      const covered = src.map((s) => fmtDate(s.coveredThrough)).filter(Boolean) as string[];
      const lastJournal = await tx.$queryRaw<{ at: Date | null }[]>(Prisma.sql`SELECT MAX(j."createdAt") at FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId" WHERE ${scopeFilter(ctx.scope, 'l')}`);
      return {
        sources: src.length,
        oldestCoveredThrough: covered.length ? covered.sort()[0] : null,
        newestCoveredThrough: covered.length ? covered.sort()[covered.length - 1] : null,
        neverImported: src.filter((s) => !s.coveredThrough).length,
        lastEntryAt: lastJournal[0]?.at?.toISOString() ?? null,
      };
    });
  }
}
