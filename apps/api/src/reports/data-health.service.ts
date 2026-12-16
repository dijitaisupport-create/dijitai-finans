import { Injectable } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { Tx } from '../common/prisma.service';
import { fmtDate } from '../common/validate';
import { inScope, Scope } from '../auth/context';
import { posOpenDays } from '../accounts/accounts.controller';
import { ReportFilter } from './report.service';

export type HealthState = 'ok' | 'warning' | 'missing' | 'na';
export type HealthKey = 'CASH_DAILY' | 'SALES' | 'BANK' | 'INVOICES' | 'MISSING_DOCS' | 'PAYROLL' | 'SGK' | 'RENT' | 'POS' | 'STOCK_COST' | 'APPROVALS';
export interface HealthCheck {
  key: HealthKey;
  label: string;
  state: HealthState;
  detail: string;
  /** Eksik/bekleyen kayıt sayısı (gün, belge, personel-ay vb.); ölçülemiyorsa null */
  count: number | null;
  /** Eksikse yönetimsel sonuç geçici olur */
  affectsResult: boolean;
  href: string | null;
}
export interface UnitHealth {
  id: string;
  name: string;
  checks: HealthCheck[];
  /** Sonucu etkileyen eksik var mı */
  provisional: boolean;
  issues: number;
}

export const HEALTH_LABEL: Record<HealthKey, string> = {
  CASH_DAILY: 'Günlük kasa sayımı',
  SALES: 'Satış hareketleri',
  BANK: 'Banka hareketleri',
  INVOICES: 'Faturalar',
  MISSING_DOCS: 'Eksik belgeler',
  PAYROLL: 'Personel maliyetleri',
  SGK: 'SGK',
  RENT: 'Kiralar',
  POS: 'POS mutabakatı',
  STOCK_COST: 'Stok ve satılan mal maliyeti',
  APPROVALS: 'Bekleyen onaylar',
};

const trDate = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const isoWeekday = (d: string) => {
  const w = new Date(`${d}T12:00:00Z`).getUTCDay();
  return w === 0 ? 7 : w;
};
function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
const monthsIn = (from: string, to: string) => {
  const out: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addDays(core.monthRange(m).to, 1).slice(0, 7)) out.push(m);
  return out;
};

const ck = (key: HealthKey, state: HealthState, detail: string, count: number | null, affectsResult: boolean, href: string | null = null): HealthCheck => ({ key, label: HEALTH_LABEL[key], state, detail, count, affectsResult: affectsResult && state === 'missing', href });

/**
 * Finansal veri sağlığı (Paket 05): her işletme ve şube için veri tamlığı kontrolleri. Eksik veri sıfır sayılmaz;
 * sonucu etkileyen eksik varsa yönetimsel sonuç geçici işaretlenir. Yalnız kapsamdaki işletme ve şubeler.
 * Gün bazlı kontroller dünü sonuç alır (bugün henüz bitmedi); şubenin kapalı günleri sayılmaz.
 */
@Injectable()
export class DataHealthService {
  async assess(tx: Tx, scope: Scope, f: ReportFilter, r: core.DateRange, today = core.todayInTz()) {
    const yesterday = addDays(today, -1);
    const last = r.to < yesterday ? r.to : yesterday;
    const days = r.from <= last ? daysBetween(r.from, last) : [];
    const completeMonths = monthsIn(r.from, r.to).filter((m) => core.monthRange(m).to < today);

    const allBiz = await tx.business.findMany({ where: f.businessId ? { id: f.businessId } : {}, select: { id: true, name: true, shortName: true } });
    // Yalnız tamamı kapsamda olan işletmeler (işletme düzeyi kontroller banka, fatura, maaş gibi bilgileri içerir)
    const biz = allBiz.filter((b) => inScope(scope, b.id));
    const ids = biz.map((b) => b.id);
    if (!ids.length) return { range: r, asOf: last, businesses: [] as (UnitHealth & { branches: UnitHealth[]; shortName: string })[], provisional: false, gaps: [] as string[] };

    const branches = (
      await tx.$queryRaw<{ id: string; name: string; businessId: string }[]>`
        SELECT b.id, b.name, a."businessId" FROM branch b JOIN branch_assignment a ON a."branchId" = b.id AND a."tenantId" = b."tenantId"
        WHERE a."businessId" = ANY(${ids}::uuid[]) AND a."validFrom" <= ${r.to}::date AND (a."validTo" IS NULL OR a."validTo" >= ${r.to}::date) ORDER BY b.name`
    ).filter((b) => inScope(scope, b.businessId, b.id) && (!f.branchId || f.branchId === b.id) && f.branchId !== 'none');
    const brIds = branches.map((b) => b.id);
    const hours = await tx.branchHours.findMany({ where: { branchId: { in: brIds } }, select: { branchId: true, weekday: true, closed: true } });
    const openDays = (branchId: string) => days.filter((d) => !hours.some((h) => h.branchId === branchId && h.weekday === isoWeekday(d) && h.closed));

    // --- veri
    const cashAccts = await tx.moneyAccount.findMany({ where: { kind: 'CASH', branchId: { in: brIds } }, select: { id: true, branchId: true, informal: true } });
    const counts = days.length
      ? await tx.$queryRaw<{ id: string; d: Date }[]>`SELECT "moneyAccountId" id, date d FROM cash_count WHERE "moneyAccountId" = ANY(${cashAccts.map((a) => a.id)}::uuid[]) AND date BETWEEN ${r.from}::date AND ${last}::date`
      : [];
    const salesDays = await tx.$queryRaw<{ businessId: string; branchId: string | null; d: Date }[]>`
      SELECT DISTINCT "businessId", "branchId", date d FROM journal_line WHERE kind = 'REVENUE' AND "businessId" = ANY(${ids}::uuid[]) AND date BETWEEN ${r.from}::date AND ${r.to}::date`;
    const bankAccts = await tx.moneyAccount.groupBy({ by: ['businessId'], where: { kind: 'BANK', businessId: { in: ids } }, _count: true });
    const sources = await tx.dataSource.findMany({ where: { businessId: { in: ids } } });
    const invoices = await tx.$queryRaw<{ businessId: string; n: bigint; pending: bigint }[]>`
      SELECT "businessId", COUNT(*) FILTER (WHERE "issueDate" BETWEEN ${r.from}::date AND ${r.to}::date) n, COUNT(*) FILTER (WHERE status = 'PENDING' AND direction = 'IN' AND "issueDate" <= ${r.to}::date) pending
      FROM e_invoice WHERE "businessId" = ANY(${ids}::uuid[]) GROUP BY 1`;
    const noDocs = await tx.$queryRaw<{ businessId: string; branchId: string | null; n: bigint }[]>`
      SELECT j."businessId", x."branchId", COUNT(*) n FROM journal j
      JOIN LATERAL (SELECT MIN(l."branchId"::text)::uuid "branchId" FROM journal_line l WHERE l."journalId" = j.id AND l.kind IN ('OPEX', 'COGS')) x ON TRUE
      WHERE j."businessId" = ANY(${ids}::uuid[]) AND j.type IN ('EXPENSE', 'EXPENSE_ACCRUAL', 'COST', 'COST_ACCRUAL') AND j.date BETWEEN ${r.from}::date AND ${r.to}::date
        AND NOT j.invoiceless AND j."reversalOfId" IS NULL AND j."reversedById" IS NULL AND NOT EXISTS (SELECT 1 FROM document d WHERE d."journalId" = j.id AND d."removedAt" IS NULL)
        AND NOT EXISTS (SELECT 1 FROM e_invoice e WHERE e."journalId" = j.id)
      GROUP BY 1, 2`;
    const emps = await tx.employee.findMany({ where: { businessId: { in: ids }, active: true, monthlySalary: { gt: 0 } }, select: { id: true, businessId: true, startDate: true, sgkMonthly: true } });
    const salaries = completeMonths.length
      ? await tx.$queryRaw<{ employeeId: string; p: string }[]>`SELECT "employeeId", "salaryPeriod" p FROM journal WHERE "employeeId" = ANY(${emps.map((e) => e.id)}::uuid[]) AND "salaryPeriod" = ANY(${completeMonths}) AND "reversedById" IS NULL AND "reversalOfId" IS NULL`
      : [];
    const sgk = completeMonths.length
      ? await tx.$queryRaw<{ businessId: string; m: string }[]>`SELECT DISTINCT "businessId", to_char(date, 'YYYY-MM') m FROM journal_line WHERE "businessId" = ANY(${ids}::uuid[]) AND kind = 'OPEX' AND category = 'SGK işveren primi' AND to_char(date, 'YYYY-MM') = ANY(${completeMonths})`
      : [];
    const leases = await tx.leaseContract.findMany({ where: { businessId: { in: ids }, active: true, startDate: { lte: new Date(`${r.to}T00:00:00Z`) } }, select: { id: true, businessId: true, startDate: true, endDate: true, dueDay: true } });
    const rents = await tx.$queryRaw<{ leaseId: string; p: string }[]>`SELECT "leaseId", "rentPeriod" p FROM journal WHERE "leaseId" = ANY(${leases.map((l) => l.id)}::uuid[]) AND "rentPeriod" IS NOT NULL AND "reversedById" IS NULL AND "reversalOfId" IS NULL`;
    const posAccts = await tx.moneyAccount.findMany({ where: { kind: 'POS_PENDING', businessId: { in: ids } }, select: { id: true, businessId: true, branchId: true } });
    const posDays = await posOpenDays(tx, posAccts.map((a) => a.id), today);
    const cogs = await tx.$queryRaw<{ businessId: string; n: bigint }[]>`SELECT "businessId", COUNT(*) n FROM journal_line WHERE kind = 'COGS' AND "businessId" = ANY(${ids}::uuid[]) AND date BETWEEN ${r.from}::date AND ${r.to}::date GROUP BY 1`;
    const pendingExp = await tx.$queryRaw<{ branchId: string; n: bigint; s: string }[]>`SELECT "branchId", COUNT(*) n, SUM(amount)::text s FROM branch_expense WHERE status = 'PENDING' AND "businessId" = ANY(${ids}::uuid[]) GROUP BY 1`;
    const drafts = await tx.$queryRaw<{ branchId: string; n: bigint }[]>`SELECT "branchId", COUNT(*) n FROM expense_draft WHERE status IN ('READY', 'MANUAL', 'READING') AND "businessId" = ANY(${ids}::uuid[]) GROUP BY 1`;
    const pendingDays = await tx.$queryRaw<{ branchId: string; n: bigint }[]>`SELECT "branchId", COUNT(*) n FROM shift WHERE "salesStatus" = 'PENDING' AND "businessId" = ANY(${ids}::uuid[]) GROUP BY 1`;
    // Onay bekleyen kasa sayım farkı: deftere yazılmadı, sonuç kesin değil
    const pendingCounts = await tx.$queryRaw<{ businessId: string; branchId: string | null; n: bigint; s: string }[]>`
      SELECT a."businessId", a."branchId", COUNT(*) n, SUM(c.difference)::text s FROM cash_count c JOIN money_account a ON a.id = c."moneyAccountId"
      WHERE c."diffStatus" = 'PENDING' AND a."businessId" = ANY(${ids}::uuid[]) GROUP BY 1, 2`;
    const pendingRemit = await tx.$queryRaw<{ branchId: string; n: bigint }[]>`SELECT "branchId", COUNT(*) n FROM cash_remittance WHERE status = 'PENDING' AND "businessId" = ANY(${ids}::uuid[]) GROUP BY 1`;
    const reviews = await tx.$queryRaw<{ businessId: string | null; branchId: string | null; n: bigint }[]>`SELECT "businessId", "branchId", COUNT(*) n FROM review_item WHERE status = 'OPEN' GROUP BY 1, 2`;

    // --- şube kontrolleri
    const branchUnits: (UnitHealth & { businessId: string })[] = branches.map((b) => {
      const od = openDays(b.id);
      const checks: HealthCheck[] = [];
      const accts = cashAccts.filter((a) => a.branchId === b.id && !a.informal);
      if (!accts.length) checks.push(ck('CASH_DAILY', 'na', 'Şubede kasa hesabı yok', null, false));
      else if (!od.length) checks.push(ck('CASH_DAILY', 'na', 'Değerlendirilecek tamamlanmış gün yok', null, false));
      else {
        const missing = od.filter((d) => !accts.every((a) => counts.some((c) => c.id === a.id && fmtDate(c.d) === d))).length;
        checks.push(missing ? ck('CASH_DAILY', 'missing', `${missing} açık günde kasa sayımı girilmedi`, missing, false, '/gun-sonu') : ck('CASH_DAILY', 'ok', `${od.length} günün sayımı var`, 0, false));
      }
      const sd = new Set(salesDays.filter((x) => x.branchId === b.id).map((x) => fmtDate(x.d)!));
      if (!od.length) checks.push(ck('SALES', 'na', 'Değerlendirilecek tamamlanmış gün yok', null, true));
      else {
        const missing = od.filter((d) => !sd.has(d)).length;
        checks.push(!sd.size ? ck('SALES', 'missing', 'Dönemde satış kaydı yok', missing, true, '/hareketler') : missing ? ck('SALES', 'warning', `${missing} açık günde satış kaydı yok`, missing, true, '/hareketler') : ck('SALES', 'ok', `${od.length} günün satışı var`, 0, true));
      }
      const nd = Number(noDocs.find((x) => x.branchId === b.id)?.n ?? 0);
      checks.push(nd ? ck('MISSING_DOCS', 'warning', `${nd} gider kaydında belge yok`, nd, false, '/belgeler') : ck('MISSING_DOCS', 'ok', 'Gider kayıtlarının belgesi var', 0, false));
      const pa = posAccts.filter((a) => a.branchId === b.id);
      if (!pa.length) checks.push(ck('POS', 'na', 'Şubede bekleyen POS hesabı yok', null, false));
      else {
        const late = pa.flatMap((a) => posDays.get(a.id) ?? []).filter((d) => d.date < addDays(today, -2)).length;
        checks.push(late ? ck('POS', 'missing', `${late} günün kartlı satışı 2 günden uzun süredir bankaya geçmedi`, late, false, '/mutabakat') : ck('POS', 'ok', 'Gecikmiş POS geçişi yok', 0, false));
      }
      const pe = pendingExp.find((x) => x.branchId === b.id);
      const dr = Number(drafts.find((x) => x.branchId === b.id)?.n ?? 0);
      const rv = Number(reviews.find((x) => x.branchId === b.id)?.n ?? 0);
      const pen = Number(pe?.n ?? 0);
      const pd = Number(pendingDays.find((x) => x.branchId === b.id)?.n ?? 0);
      const prm = Number(pendingRemit.find((x) => x.branchId === b.id)?.n ?? 0);
      const pcd = pendingCounts.find((x) => x.branchId === b.id);
      const pc = Number(pcd?.n ?? 0);
      // Sonucu etkileyen: onay bekleyen masraf (gidere yazılmadı) ve onay bekleyen gün sonu satışı (gelire yazılmadı)
      const hard = [pen ? `${pen} şube masrafı onay bekliyor (${core.formatTRY(pe!.s)}); onaylanana kadar gidere yazılmaz` : '', pd ? `${pd} gün sonu satışı onay bekliyor; onaylanana kadar gelire yazılmaz` : '', pc ? `${pc} kasa sayım farkı (${core.formatTRY(pcd!.s)}) yetkili onayı bekliyor; onaylanana kadar deftere yazılmaz` : ''].filter(Boolean);
      const soft = [dr ? `${dr} masraf taslağı gönderilmedi` : '', prm ? `${prm} merkeze nakit gönderimi teslim alınmadı` : '', rv ? `${rv} inceleme açık` : ''].filter(Boolean);
      if (hard.length) checks.push(ck('APPROVALS', 'missing', [...hard, ...soft].join(', '), pen + pd + pc, true, pc && !pen && !pd ? '/mutabakat' : '/sube-onaylari'));
      else if (soft.length) checks.push(ck('APPROVALS', 'warning', soft.join(', '), dr + prm + rv, false, '/sube-onaylari'));
      else checks.push(ck('APPROVALS', 'ok', 'Bekleyen onay yok', 0, true));
      return { id: b.id, name: b.name, businessId: b.businessId, checks, provisional: checks.some((c) => c.affectsResult), issues: checks.filter((c) => c.state === 'missing' || c.state === 'warning').length };
    });

    // --- işletme kontrolleri
    const businesses = biz.map((b) => {
      const brs = branchUnits.filter((x) => x.businessId === b.id);
      const checks: HealthCheck[] = [];
      // Şube kontrollerinin işletme özeti (en kötü durum)
      const agg = (key: HealthKey, own?: HealthCheck) => {
        const xs = brs.map((x) => x.checks.find((c) => c.key === key)!).filter((c) => c && c.state !== 'na');
        if (own) xs.push(own);
        if (!xs.length) return ck(key, 'na', brs.length ? 'Şubelerde uygulanmıyor' : 'İşletmenin şubesi yok', null, false);
        const worst = xs.find((c) => c.state === 'missing') ?? xs.find((c) => c.state === 'warning');
        const n = xs.reduce((a, c) => a + (c.count ?? 0), 0);
        if (!worst) return ck(key, 'ok', `${xs.length} birimde sorun yok`, 0, false);
        const bad = xs.filter((c) => c.state === worst.state).length;
        return { ...worst, detail: `${bad} birimde: ${worst.detail}${bad > 1 ? ' (ilk birim)' : ''}`, count: n, affectsResult: xs.some((c) => c.affectsResult) };
      };
      checks.push(agg('CASH_DAILY'));
      // Satış: şubesiz işletmede işletme bazında
      if (brs.length) checks.push(agg('SALES'));
      else {
        const has = salesDays.some((x) => x.businessId === b.id);
        checks.push(!days.length ? ck('SALES', 'na', 'Değerlendirilecek tamamlanmış gün yok', null, true) : has ? ck('SALES', 'ok', 'Dönemde satış kaydı var', 0, true) : ck('SALES', 'missing', 'Dönemde satış kaydı yok', null, true, '/hareketler'));
      }
      const hasBank = bankAccts.some((x) => x.businessId === b.id);
      const bank = sources.find((s) => s.businessId === b.id && s.kind === 'BANK');
      const need = days.length ? last : null;
      checks.push(!hasBank ? ck('BANK', 'na', 'Banka hesabı tanımlı değil', null, false) : !need ? ck('BANK', 'na', 'Değerlendirilecek tamamlanmış gün yok', null, false) : !bank?.coveredThrough ? ck('BANK', 'missing', 'Banka ekstresi hiç aktarılmadı', null, false, '/aktarim') : fmtDate(bank.coveredThrough)! < need ? ck('BANK', 'missing', `Banka hareketleri ${trDate(fmtDate(bank.coveredThrough)!)} tarihine kadar aktarıldı`, null, false, '/aktarim') : ck('BANK', 'ok', `${trDate(fmtDate(bank.coveredThrough)!)} tarihine kadar güncel`, 0, false));
      const inv = invoices.find((x) => x.businessId === b.id);
      const ip = Number(inv?.pending ?? 0);
      checks.push(ip ? ck('INVOICES', 'missing', `${ip} gelen e-Fatura işlenmedi (gidere yazılmadı)`, ip, true, '/e-fatura') : Number(inv?.n ?? 0) ? ck('INVOICES', 'ok', `Dönemde ${inv!.n} e-Fatura var, bekleyen yok`, 0, true) : ck('INVOICES', 'warning', 'Dönemde aktarılmış e-Fatura yok', null, false, '/e-fatura'));
      checks.push(agg('MISSING_DOCS', (() => {
        const n = Number(noDocs.find((x) => x.businessId === b.id && x.branchId === null)?.n ?? 0);
        return n ? ck('MISSING_DOCS', 'warning', `${n} merkez gider kaydında belge yok`, n, false, '/belgeler') : undefined;
      })() ?? undefined));
      const be = emps.filter((e) => e.businessId === b.id);
      if (!be.length) checks.push(ck('PAYROLL', 'na', 'Maaşlı personel kartı yok', null, true));
      else if (!completeMonths.length) checks.push(ck('PAYROLL', 'na', 'Maaş ay sonunda; dönemde tamamlanmış ay yok', null, true));
      else {
        const missing = completeMonths.flatMap((m) => be.filter((e) => (!e.startDate || fmtDate(e.startDate)! <= core.monthRange(m).to) && !salaries.some((s) => s.employeeId === e.id && s.p === m))).length;
        checks.push(missing ? ck('PAYROLL', 'missing', `${missing} personel-ay maaş kaydı yok`, missing, true, '/personel') : ck('PAYROLL', 'ok', 'Tamamlanan ayların maaşı kayıtlı', 0, true));
      }
      const sgkEmps = be.filter((e) => e.sgkMonthly && Number(e.sgkMonthly) > 0);
      if (!sgkEmps.length) checks.push(ck('SGK', 'na', 'SGK tutarı girilmiş personel yok', null, true));
      else if (!completeMonths.length) checks.push(ck('SGK', 'na', 'Dönemde tamamlanmış ay yok', null, true));
      else {
        const missing = completeMonths.filter((m) => !sgk.some((x) => x.businessId === b.id && x.m === m)).length;
        checks.push(missing ? ck('SGK', 'missing', `${missing} ayın SGK işveren primi tahakkuku yok`, missing, true, '/personel') : ck('SGK', 'ok', 'Tamamlanan ayların SGK tahakkuku var', 0, true));
      }
      const bl = leases.filter((l) => l.businessId === b.id);
      if (!bl.length) checks.push(ck('RENT', 'na', 'Etkin kira sözleşmesi yok', null, true));
      else {
        const due = monthsIn(r.from, r.to).flatMap((m) => bl.filter((l) => fmtDate(l.startDate)!.slice(0, 7) <= m && (!l.endDate || fmtDate(l.endDate)!.slice(0, 7) >= m) && `${m}-${String(Math.min(l.dueDay, 28)).padStart(2, '0')}` <= today).map((l) => ({ l, m })));
        const missing = due.filter((x) => !rents.some((y) => y.leaseId === x.l.id && y.p === x.m)).length;
        checks.push(!due.length ? ck('RENT', 'na', 'Dönemde vadesi gelmiş kira yok', null, true) : missing ? ck('RENT', 'missing', `${missing} sözleşme-ay kira tahakkuku yok`, missing, true, '/kiralar') : ck('RENT', 'ok', 'Vadesi gelen kiraların tahakkuku var', 0, true));
      }
      checks.push(agg('POS'));
      const revenue = salesDays.some((x) => x.businessId === b.id);
      const cost = sources.find((s) => s.businessId === b.id && s.kind === 'COSTS');
      const hasCogs = Number(cogs.find((x) => x.businessId === b.id)?.n ?? 0) > 0;
      checks.push(!revenue ? ck('STOCK_COST', 'na', 'Dönemde satış yok', null, true) : cost?.coveredThrough && fmtDate(cost.coveredThrough)! >= r.to ? ck('STOCK_COST', 'ok', 'Maliyet kaynağı dönem sonunu kapsıyor', 0, true) : hasCogs ? ck('STOCK_COST', 'warning', 'Maliyet kaydı var ama maliyet kaynağı dönem sonunu kapsamıyor', null, true, '/kaynak') : ck('STOCK_COST', 'missing', 'Satış var, satılan mal maliyeti kaydı yok', null, true, '/kaynak'));
      const bizReviews = Number(reviews.find((x) => x.businessId === b.id && x.branchId === null)?.n ?? 0);
      const cc = pendingCounts.find((x) => x.businessId === b.id && x.branchId === null);
      checks.push(agg('APPROVALS', cc ? ck('APPROVALS', 'missing', `${cc.n} merkez kasa sayım farkı (${core.formatTRY(cc.s)}) yetkili onayı bekliyor; onaylanana kadar deftere yazılmaz`, Number(cc.n), true, '/mutabakat') : bizReviews ? ck('APPROVALS', 'warning', `${bizReviews} merkez incelemesi açık`, bizReviews, false, '/mutabakat') : undefined));
      return { id: b.id, name: b.name, shortName: b.shortName, checks, branches: brs.map(({ businessId: _b, ...x }) => x), provisional: checks.some((c) => c.affectsResult), issues: checks.filter((c) => c.state === 'missing' || c.state === 'warning').length };
    });
    const gaps = businesses.flatMap((b) => b.checks.filter((c) => c.affectsResult).map((c) => `${b.shortName}: ${c.label.toLocaleLowerCase('tr-TR')}`));
    return { range: r, asOf: last, businesses, provisional: gaps.length > 0, gaps };
  }
}
