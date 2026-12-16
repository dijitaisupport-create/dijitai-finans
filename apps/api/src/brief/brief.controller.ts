import { Controller, Get, Query } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { ReportService } from '../reports/report.service';
import { ReportsController } from '../reports/reports.controller';
import { ReconciliationController } from '../reconciliation/reconciliation.controller';
import { DayEndController } from '../dayend/dayend.controller';
import { ForecastController } from '../forecast/forecast.controller';
import { CounterpartiesController } from '../counterparties/counterparties.controller';
import { PeriodsController } from '../periods/periods.controller';
import { BillsController } from '../bills/bills.controller';
import { IntercoController } from '../interco/interco.controller';
import { missingDocuments } from '../documents/documents.controller';
import { isoDate } from '../common/validate';

type Severity = 'critical' | 'warning' | 'info';
export interface BriefItem {
  key: string;
  severity: Severity;
  area: string;
  title: string;
  /** Kural: neden listede */
  reason: string;
  /** Önerilen adım (otomatik işlem yapılmaz) */
  action: string;
  amount: string | null;
  count: number | null;
  href: string;
  /** Rakamın geldiği ekran/hesap */
  source: string;
}
type Kpi = { current: string | null; previous: string | null; percent: string | null; status: string; measure: string; note: string | null };

const RANK: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
const tl = (v: string | core.Decimal) => `${new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v))} ₺`;
const dt = (d: string) => new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
const monthTr = (m: string) => new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));
const sum = (xs: (string | null)[]) => xs.reduce((s, x) => (x ? s.plus(x) : s), core.money(0));

const CHECK_RULES: Record<string, { severity: Severity; area: string; title: (n: number) => string; reason: string; action: string; href: string }> = {
  LOAN_OVERDUE: { severity: 'critical', area: 'Krediler', title: (n) => `${n} kredi taksiti vadesinde ödenmemiş görünüyor`, reason: 'Vadesi geçmiş, ödeme kaydı olmayan taksit var.', action: 'Ödendiyse taksiti Krediler ekranından ödenmiş olarak kaydedin; ödenmediyse bankayla görüşün.', href: '/krediler' },
  RENT_OVERDUE: { severity: 'warning', area: 'Kiralar', title: (n) => `${n} kiracıdan vadesi geçmiş kira alacağı var`, reason: 'Tahakkuk edilmiş kira vadesinde tahsil edilmemiş.', action: 'Tahsil edildiyse tahsilatı girin; edilmediyse kiracıyla iletişime geçin.', href: '/kiralar' },
  RENT_NOT_ACCRUED: { severity: 'warning', area: 'Kiralar', title: (n) => `${n} sözleşmenin bu ayki kirası tahakkuk edilmemiş`, reason: 'Vade günü geçti ama bu ayın kira geliri kaydedilmedi; dönem geliri eksik görünür.', action: 'Kiralar ekranından bu ayın kiralarını tahakkuk ettirin.', href: '/kiralar' },
  EXPENSE_OVERDUE: { severity: 'warning', area: 'Giderler', title: (n) => `${n} düzenli gider faturası girilmemiş`, reason: 'Masraf kartının vadesi geçti, kaydı yok; gider eksik görünür.', action: 'Faturayı veya ödemeyi Ödenecekler ya da Masraf kartları ekranından girin.', href: '/odenecekler' },
  POS_UNSETTLED: { severity: 'warning', area: 'POS', title: (n) => `${n} POS hesabında 3 günden eski bankaya geçmemiş satış var`, reason: 'Kart satışının banka geçişi kaydedilmedi veya banka ekstresi gelmedi.', action: 'Banka ekstresini kontrol edip POS geçişini Gün sonu ekranından kaydedin.', href: '/gun-sonu' },
  INTERCO_MISMATCH: { severity: 'warning', area: 'Grup içi', title: (n) => `${n} işletme çiftinde grup içi bakiye eşleşmiyor`, reason: 'İki tarafın grup içi cari bakiyesi toplamı sıfır değil.', action: 'Grup içi işlemler ekranında farkı ve yolda olan parayı kontrol edin.', href: '/grup-ici' },
  SOURCE_STALE: { severity: 'info', area: 'Veri kaynakları', title: (n) => `${n} veri kaynağı güncel değil`, reason: 'Kaynağın son kapsadığı gün dünden eski; o kaynaktan gelen rakamlar eksik olabilir.', action: 'Banka ve kasa ekstrelerini Veri aktarımı ekranından yükleyin.', href: '/aktarim' },
  EINVOICE_PENDING: { severity: 'info', area: 'e-Fatura', title: (n) => `${n} işletmede 3 günden uzun süredir onay bekleyen e-Fatura var`, reason: 'Gelen fatura kayda alınmadı; borç ve gider eksik görünür.', action: 'e-Fatura ekranından faturaları kontrol edip kaydedin.', href: '/e-fatura' },
};

/**
 * Günlük yönetici özeti: dünün ve ayın rakamları ile bugün dikkat edilmesi gerekenler. Rakamlar mevcut hesap
 * motorundan (panel, gün sonu, nakit tahmini, borç/alacak, kontrol listeleri) gelir; burada yeni finansal hesap yapılmaz.
 * Öneriler kurala dayalıdır, kaynağını ve nedenini gösterir; hiçbir işlem otomatik yapılmaz, dışarı veri gönderilmez.
 */
@Controller('gunluk-ozet')
export class BriefController {
  private readonly reports: ReportsController;
  private readonly queue: ReconciliationController;
  private readonly dayEnd: DayEndController;
  private readonly forecast: ForecastController;
  private readonly aging: CounterpartiesController;
  private readonly periods: PeriodsController;
  private readonly interco: IntercoController;
  private readonly bills: BillsController;

  constructor(
    private readonly db: PrismaService,
    ledger: LedgerService,
    reportService: ReportService,
  ) {
    this.reports = new ReportsController(db, reportService);
    this.queue = new ReconciliationController(db, ledger);
    this.dayEnd = new DayEndController(db);
    this.forecast = new ForecastController(db);
    this.aging = new CounterpartiesController(db);
    this.periods = new PeriodsController(db);
    this.interco = new IntercoController(db, ledger);
    this.bills = new BillsController(db, ledger);
  }

  @CenterStaff()
  @Get()
  async brief(@Auth() ctx: AuthContext, @Query('date') dateRaw?: string) {
    const today = core.todayInTz();
    const date = dateRaw ? isoDate.parse(dateRaw) : today;
    if (date !== today) throw new DomainError('Günlük özet yalnız bugün için hazırlanır', 'DATE');
    const yesterday = core.addDays(today, -1);
    const month = today.slice(0, 7);
    const prevMonth = core.addDays(`${month}-01`, -1).slice(0, 7);

    // Sırayla: her biri kendi işlem bağlamını açar; havuz bağlantılarını tek istekte tüketmemek için paralel değil
    const day = await this.reports.panel(ctx, { compare: 'custom', from: yesterday, to: yesterday });
    const mtd = await this.reports.panel(ctx, { compare: 'mtd' });
    const queue = await this.queue.queue(ctx);
    const dayEnd = await this.dayEnd.view(ctx, yesterday);
    const forecast = await this.forecast.forecast(ctx, {});
    const aging = await this.aging.summary(ctx, {});
    const closing = await this.periods.closing(ctx, { month: prevMonth });
    const docs = await this.db.tx(ctx, (tx) => missingDocuments(tx, ctx, `${month}-01`, today));
    const interco = await this.interco.view(ctx, core.addDays(today, -30), today);

    const items: BriefItem[] = [];
    const push = (i: BriefItem) => items.push(i);

    // Nakit
    const h7 = forecast.horizons.find((h) => h.days === 7);
    const h30 = forecast.horizons.find((h) => h.days === 30);
    if (h7 && core.money(h7.lowest.amount).lt(0)) {
      push({ key: 'CASH_7', severity: 'critical', area: 'Nakit', title: `Önümüzdeki 7 günde kullanılabilir nakit eksiye düşebilir`, reason: `Kesin ve tahmini hareketlerle en düşük bakiye ${dt(h7.lowest.date)} günü ${tl(h7.lowest.amount)}.`, action: 'Nakit tahmini ekranında o günkü ödemeleri ve beklenen tahsilatları gözden geçirin; gerekirse ödeme sırasını değiştirin.', amount: h7.lowest.amount, count: null, href: '/nakit-tahmini', source: 'Nakit tahmini (7 gün)' });
    } else if (h30 && core.money(h30.lowest.amount).lt(0)) {
      push({ key: 'CASH_30', severity: 'warning', area: 'Nakit', title: `Önümüzdeki 30 günde kullanılabilir nakit eksiye düşebilir`, reason: `En düşük bakiye ${dt(h30.lowest.date)} günü ${tl(h30.lowest.amount)}.`, action: 'Nakit tahmini ekranında büyük ödemeleri ve tahsilat beklentilerini kontrol edin.', amount: h30.lowest.amount, count: null, href: '/nakit-tahmini', source: 'Nakit tahmini (30 gün)' });
    }
    if (forecast.overdue.count > 0) {
      push({ key: 'FORECAST_OVERDUE', severity: 'info', area: 'Nakit', title: `${forecast.overdue.count} vadesi geçmiş açık kalem tahmine katılmadı`, reason: `Vadesi geçmiş alacak ${tl(forecast.overdue.in)}, borç ${tl(forecast.overdue.out)}; ne zaman ödeneceği belli olmadığı için tahminde yok.`, action: 'Borç ve alacak ekranında bu kalemlerin durumunu güncelleyin.', amount: null, count: forecast.overdue.count, href: '/borc-alacak', source: 'Nakit tahmini' });
    }

    // Dünkü gün sonu
    const ds = dayEnd.summary;
    if (ds.cashMissing > 0) push({ key: 'DAY_CASH', severity: 'warning', area: 'Gün sonu', title: `Dün ${ds.cashMissing} kasa sayılmadı`, reason: `${dt(yesterday)} günü hareketi olan kasaların sayımı girilmemiş; kasa farkı bilinmiyor.`, action: 'Şubelerden sayımı alıp Gün sonu ekranında girin.', amount: null, count: ds.cashMissing, href: '/gun-sonu', source: `Gün sonu (${dt(yesterday)})` });
    if (!core.money(ds.countDifference).isZero()) push({ key: 'DAY_DIFF', severity: 'warning', area: 'Gün sonu', title: `Dünkü kasa sayımlarında ${tl(ds.countDifference)} fark var`, reason: 'Sayılan tutar defterdeki beklenen tutardan farklı; fark inceleme kuyruğuna düştü.', action: 'Kontrol ve mutabakat ekranında farkı inceleyip sorumluya atayın.', amount: ds.countDifference, count: null, href: '/mutabakat', source: `Gün sonu (${dt(yesterday)})` });
    if (ds.statementsMissing > 0) push({ key: 'DAY_STATEMENT', severity: 'info', area: 'Gün sonu', title: `${ds.statementsMissing} banka hesabının dünkü ekstresi yüklenmedi`, reason: 'Banka rakamları ekstre gelene kadar eksik olabilir.', action: 'Ekstreleri Veri aktarımı ekranından yükleyin.', amount: null, count: ds.statementsMissing, href: '/aktarim', source: `Gün sonu (${dt(yesterday)})` });

    // Kontrol listesi (aynı türdekiler tek maddede)
    const byKind = new Map<string, { n: number; amounts: (string | null)[] }>();
    for (const c of queue.checks) {
      const g = byKind.get(c.kind) ?? { n: 0, amounts: [] };
      g.n++;
      g.amounts.push(c.amount);
      byKind.set(c.kind, g);
    }
    for (const [kind, g] of byKind) {
      const r = CHECK_RULES[kind];
      if (!r) continue;
      // POS gecikmesi gün sonu maddesiyle aynı kaynaktan; ikisi de gösterilir ama tutar tek kez
      const amt = g.amounts.some(Boolean) ? sum(g.amounts).toFixed(2) : null;
      push({ key: kind, severity: r.severity, area: r.area, title: r.title(g.n), reason: r.reason, action: r.action, amount: amt, count: g.n, href: r.href, source: 'Kontrol ve mutabakat' });
    }
    const open = queue.items.length;
    if (open) {
      const unassigned = queue.items.filter((i) => !i.assignedToId).length;
      push({ key: 'REVIEW', severity: unassigned ? 'warning' : 'info', area: 'İnceleme', title: `${open} inceleme kaydı açık${unassigned ? `, ${unassigned} tanesi kimseye atanmamış` : ''}`, reason: 'Kasa farkı, doğrulanmamış transfer, aktarım hatası gibi kayıtlar çözülmeden ay kapanmaz.', action: unassigned ? 'Atanmamış kayıtları bir finans çalışanına atayın.' : 'Sorumlulardan durum isteyin.', amount: null, count: open, href: '/mutabakat', source: 'İnceleme kuyruğu' });
    }

    // Grup içi
    if (interco.candidates.length) push({ key: 'INTERCO_CANDIDATES', severity: 'warning', area: 'Grup içi', title: `${interco.candidates.length} olası firmalar arası virman eşleştirme bekliyor`, reason: 'Bir firmada gider veya ödeme, diğerinde satış veya tahsilat olarak görünen aynı tutar grup toplamında sahte gelir ve gider yaratır.', action: 'Grup içi işlemler ekranında önerileri onaylayın veya "Eşleşme değil" deyin.', amount: sum(interco.candidates.map((c) => c.out.amount)).toFixed(2), count: interco.candidates.length, href: '/grup-ici', source: 'Grup içi işlemler (son 30 gün)' });
    if (interco.unverified.length) push({ key: 'INTERCO_UNVERIFIED', severity: 'info', area: 'Grup içi', title: `${interco.unverified.length} firmalar arası transfer doğrulama bekliyor`, reason: 'Doğrulanmamış transfer iki tarafta da aynı göründüğü onaylanana kadar incelemede kalır.', action: 'Para transferleri ekranında doğrulayın.', amount: sum(interco.unverified.map((u) => u.amount)).toFixed(2), count: interco.unverified.length, href: '/transferler', source: 'Grup içi işlemler' });

    // Borç ve alacak
    const recOver = core.money(aging.receivables.total.overdue);
    const payOver = core.money(aging.payables.total.overdue);
    if (recOver.gt(0)) push({ key: 'AR_OVERDUE', severity: 'info', area: 'Borç ve alacak', title: `Vadesi geçmiş alacak ${tl(recOver)}`, reason: 'Vadesi geçtiği halde tahsil edilmemiş müşteri ve kiracı alacakları.', action: 'Borç ve alacak ekranında en büyük gecikmelerden başlayarak takip edin.', amount: recOver.toFixed(2), count: null, href: '/borc-alacak', source: 'Borç ve alacak yaşlandırma' });
    if (payOver.gt(0)) push({ key: 'AP_OVERDUE', severity: 'warning', area: 'Borç ve alacak', title: `Vadesi geçmiş borç ${tl(payOver)}`, reason: 'Vadesi geçtiği halde ödeme kaydı olmayan tedarikçi borçları. Ödendiyse kayıt eksik demektir.', action: 'Ödendiyse ödemeyi girin; ödenmediyse ödeme planı yapın.', amount: payOver.toFixed(2), count: null, href: '/odenecekler', source: 'Borç ve alacak yaşlandırma' });
    const bills = await this.bills.due(ctx, {});
    const alertCount = bills.alerts.invoices.length + bills.alerts.cards.length;
    if (alertCount) push({ key: 'PRICE_ALERT', severity: 'warning', area: 'Faturalar', title: `${alertCount} faturada aşırı fiyat farkı`, reason: `Aynı tedarikçinin son faturalarının medyanına göre birim fiyatı %${bills.thresholds.unitPricePct} veya toplamı %${bills.thresholds.totalPct} ve üzeri değişen ${bills.alerts.invoices.length} e-Fatura (yalnız miktar artışı sayılmaz), tahminden %${bills.thresholds.cardVariancePct} ve üzeri sapan ${bills.alerts.cards.length} masraf kartı kaydı.`, action: 'Ödenecekler ekranındaki fiyat uyarılarını açıp tedarikçiyle kontrol edin.', amount: null, count: alertCount, href: '/odenecekler#fiyat-uyarilari', source: 'e-Fatura ve masraf kartları (son 60 gün)' });

    // Belgeler ve kapanış
    if (docs.length) push({ key: 'DOCS', severity: 'info', area: 'Belgeler', title: `Bu ay ${docs.length} kayıtta fatura veya dekont eksik`, reason: 'Gider, ödeme ve veresiye kayıtlarında belge yok; ay kapanışında sorun çıkarır.', action: 'Eksik belgeler ekranından belgeleri ekleyin.', amount: null, count: docs.length, href: '/belgeler', source: 'Eksik belgeler' });
    const unlocked = closing.businesses.filter((b) => !b.locked);
    if (unlocked.length) {
      const openWork = unlocked.reduce((n, b) => n + b.openTotal, 0);
      const late = Number(today.slice(8, 10)) > 10;
      push({ key: 'CLOSING', severity: late ? 'warning' : 'info', area: 'Ay kapanışı', title: `${monthTr(prevMonth)} dönemi ${unlocked.length} işletmede henüz kilitlenmedi`, reason: openWork ? `Bu işletmelerde ${openWork} açık kontrol kalemi var.` : 'Açık kontrol kalemi yok; rakamlar kontrol edildiyse ay kilitlenebilir.', action: 'Ay kapanışı ekranında açık işleri kapatıp ayı kilitleyin.', amount: null, count: unlocked.length, href: `/kapanis`, source: 'Ay kapanışı' });
    }

    items.sort((a, b) => RANK[a.severity] - RANK[b.severity]);

    // Rakamlar: yalnız hesap motorundan
    const k = (p: { kpis: Record<string, unknown> }, name: string) => p.kpis[name] as Kpi;
    const metrics = {
      yesterday: { date: yesterday, netRevenue: k(day, 'netRevenue'), costsAndExpenses: k(day, 'costsAndExpenses'), managementResult: k(day, 'managementResult'), collections: k(day, 'collections'), payments: k(day, 'payments') },
      monthToDate: { from: mtd.period.current.from, to: mtd.period.current.to, previousFrom: mtd.period.previous.from, previousTo: mtd.period.previous.to, netRevenue: k(mtd, 'netRevenue'), costsAndExpenses: k(mtd, 'costsAndExpenses'), managementResult: k(mtd, 'managementResult') },
      position: { availableCash: k(mtd, 'availableCash'), posPending: k(mtd, 'posPending'), receivablesOverdue: recOver.toFixed(2), payablesOverdue: payOver.toFixed(2), cash7: h7?.closingWithEstimates ?? null, cash30: h30?.closingWithEstimates ?? null },
    };

    // Tek paragraf özet: cümleler yalnız yukarıdaki rakamlardan kurulur
    const lines: string[] = [];
    const yr = metrics.yesterday.netRevenue;
    lines.push(yr.current === null ? `${dt(yesterday)} için satış kaydı yok.` : `${dt(yesterday)} günü net satış ${tl(yr.current)}${yr.previous !== null ? `, geçen ayın aynı günü ${tl(yr.previous)}` : ''}.`);
    const mr = metrics.monthToDate.netRevenue;
    if (mr.current !== null) lines.push(`Ay başından bugüne net satış ${tl(mr.current)}${mr.percent !== null ? `, geçen ayın aynı dönemine göre %${new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 }).format(Number(mr.percent))}` : ''}.`);
    const res = metrics.monthToDate.managementResult;
    if (res.current !== null) lines.push(res.status === 'final' ? `Yönetimsel sonuç ${tl(res.current)}.` : `Yönetimsel sonuç şimdilik ${tl(res.current)}; kesin değil. ${res.note ? `${res.note.replace(/\.$/, '')}.` : 'Bazı maliyet verileri eksik.'}`);
    const cash = metrics.position.availableCash;
    if (cash.current !== null) lines.push(`Kullanılabilir nakit ${tl(cash.current)}${h30 ? `, 30 gün sonrası için tahmin ${tl(h30.closingWithEstimates)}` : ''}.`);
    const crit = items.filter((i) => i.severity === 'critical').length, warn = items.filter((i) => i.severity === 'warning').length;
    lines.push(crit || warn ? `Bugün ${crit ? `${crit} acil ve ` : ''}${warn} dikkat gerektiren konu var.` : 'Bugün acil veya dikkat gerektiren konu yok.');

    return { today, yesterday, summary: lines, metrics, items, generatedAt: new Date().toISOString(), method: 'Kurala dayalı; rakamlar hesap motorundan. Otomatik işlem ve dış veri aktarımı yok.' };
  }
}
