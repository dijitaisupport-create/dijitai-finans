import { Injectable } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { AuthContext, hasPermission } from '../auth/context';
import { AiDataService } from './ai-data.service';
import { AiGatewayService } from './gateway.service';
import { cashGap, supplierChanges } from './agents';
import { dayTr, monthTr, pctTr, SourceLink, tl, untrusted } from './types';

export type Intent =
  | 'CASH_NOW' | 'CASH_GAP' | 'TOP_EXPENSE_BRANCH' | 'LOSS_BRANCH' | 'SGK' | 'PERSONNEL_PCT' | 'WHY_INCREASE'
  | 'PAYABLES' | 'RECEIVABLES' | 'PAYMENTS_SOON' | 'PRICE_INCREASE_SUPPLIER' | 'YESTERDAY_SALES' | 'UNKNOWN';

export interface Answer {
  intent: Intent;
  answered: boolean;
  title: string;
  text: string[];
  table: { columns: string[]; align: ('left' | 'right')[]; rows: string[][] } | null;
  period: { from: string; to: string; label: string } | null;
  scope: string;
  freshness: string;
  sources: SourceLink[];
  method: string;
  caveats: string[];
  /** İsteğe bağlı yapay zekâ yorumu (harici çağrı açıksa); rakamlar yukarıdaki kurala dayalı yanıttan gelir */
  note: string | null;
  noteReason: string | null;
}

export const EXAMPLES = [
  'Bugün toplam ne kadar paramız var?',
  'En fazla gider yapan şube hangisi?',
  'Bu ay SGK ne kadar?',
  'Elektrik gideri neden arttı?',
  'Hangi firmaya ne kadar borcumuz var?',
  'Bu hafta hangi ödemeler var?',
  'Zarar eden şube var mı?',
  'Personel maliyeti cironun yüzde kaçı?',
  'Son 3 ayda en çok zam yapan tedarikçi hangisi?',
  'Önümüzdeki ay nakit açığı olacak mı?',
];

/** Türkçe karakterleri sadeleştirir: büyük/küçük harf ve ı/i, ş/s, ğ/g, ü/u, ö/o, ç/c farkı aranmaz */
export function norm(s: string): string {
  return s.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c').replace(/[^a-z0-9% ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Soru → niyet. Yalnız sabit kalıplar; soru metni sorguya, SQL'e veya talimata dönüşmez. */
export function detectIntent(q: string): Intent {
  const s = norm(q);
  if (/zam|fiyat (art|yuksel)/.test(s) && /tedarikci|firma|satici/.test(s)) return 'PRICE_INCREASE_SUPPLIER';
  if (/(nakit )?acig|acik ver|nakit yet|nakit tahmin|(onumuzdeki|gelecek) (ay|hafta|gun).*nakit|nakit.*(onumuzdeki|gelecek)/.test(s)) return 'CASH_GAP';
  if (/sgk/.test(s)) return 'SGK';
  if (/personel|calisan|maas/.test(s) && /(maliyet|gider|oran|yuzde|%|ciro)/.test(s)) return 'PERSONNEL_PCT';
  if (/(neden|niye|nicin|sebebi|nedeni)/.test(s) && /(art|yuksel|fazla|cok)/.test(s)) return 'WHY_INCREASE';
  if (/zarar/.test(s)) return 'LOSS_BRANCH';
  if (/(en (fazla|cok|yuksek)|hangi sube).*(gider|harcama|masraf)|(gider|harcama|masraf).*(en (fazla|cok|yuksek))/.test(s)) return 'TOP_EXPENSE_BRANCH';
  if (/odeme|odenecek|odeyecek/.test(s) && /(bu hafta|hafta|bugun|yarin|yakin|7 gun)/.test(s)) return 'PAYMENTS_SOON';
  if (/borc/.test(s) && !/alacak/.test(s)) return 'PAYABLES';
  if (/alacak|tahsil edilmemis/.test(s)) return 'RECEIVABLES';
  if (/dun/.test(s) && /(satis|ciro|hasilat|gelir)/.test(s)) return 'YESTERDAY_SALES';
  if (/(ne kadar|toplam|mevcut|kac).*(para|nakit|bakiye)|(para|nakit|bakiye).*(ne kadar|var)|kasada|bankada/.test(s)) return 'CASH_NOW';
  return 'UNKNOWN';
}

const monthEnd = (m: string) => core.monthRange(m).to;
const m0 = (v: string | number) => core.money(String(v));

/**
 * Türkçe finans asistanı: soruyu sabit niyetlerden birine eşler ve yalnız izinli, salt okunur sorgu servisini
 * (AiDataService) KİŞİNİN KENDİ yetki bağlamıyla çağırır. Her yanıtta dönem, kapsam, veri güncelliği ve kaynak ekran
 * bağlantısı vardır. Hesap yapılmaz; rakamlar hesap motorundan gelir. Hiçbir yanıt işlem yapmaz.
 */
@Injectable()
export class AiAssistantService {
  constructor(
    private readonly db: PrismaService,
    private readonly data: AiDataService,
    private readonly gateway: AiGatewayService,
  ) {}

  async ask(ctx: AuthContext, question: string): Promise<Answer> {
    if (ctx.role !== 'CENTER_ADMIN' && ctx.role !== 'FINANCE_STAFF') throw new DomainError('Asistan yalnız merkez ekibine açıktır', 'FORBIDDEN', 403);
    const q = question.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
    if (q.length < 3) throw new DomainError('Sorunuzu yazın', 'QUESTION_REQUIRED');
    const t0 = Date.now();
    const intent = detectIntent(q);
    const today = core.todayInTz();
    const n = await this.data.names(ctx);
    const scope = ctx.scope.all ? 'Tüm grup (yetki kapsamınız)' : `Yetkili olduğunuz ${n.business.size} işletme${ctx.scope.branchIds.length ? ` ve ${ctx.scope.branchIds.length} şube` : ''}`;
    const fr = await this.data.freshness(ctx);
    const freshness = fr.sources
      ? `Banka ve kasa kaynakları en eski ${fr.oldestCoveredThrough ? dayTr(fr.oldestCoveredThrough) : '—'}, en yeni ${fr.newestCoveredThrough ? dayTr(fr.newestCoveredThrough) : '—'} tarihine kadar güncel${fr.neverImported ? `; ${fr.neverImported} kaynaktan hiç veri alınmadı` : ''}.`
      : 'Bağlı veri kaynağı yok; rakamlar elle girilen kayıtlardan.';
    const base: Omit<Answer, 'intent' | 'answered' | 'title' | 'text' | 'table' | 'period' | 'sources' | 'method' | 'caveats'> = { scope, freshness, note: null, noteReason: null };
    const name = (biz: string, br: string | null, alloc?: string | null) => `${n.business.get(biz) ?? 'İşletme'}${br ? ` › ${n.branch.get(br) ?? 'Şube'}` : alloc === 'UNALLOCATED' ? ' › dağıtılmamış' : ' › merkez'}`;
    const wantsLast = /gecen ay|onceki ay/.test(norm(q));
    const month = wantsLast ? core.addMonths(today.slice(0, 7), -1) : today.slice(0, 7);
    const mFrom = `${month}-01`;
    const mTo = month === today.slice(0, 7) ? today : monthEnd(month);
    const period = { from: mFrom, to: mTo, label: month === today.slice(0, 7) ? `${monthTr(month)} (ay başından bugüne)` : monthTr(month) };

    let a: Answer;
    switch (intent) {
      case 'CASH_NOW': {
        const p = await this.data.panel(ctx, today, today);
        const cash = p.kpis.availableCash;
        const rows: string[][] = [];
        if (n.business.size > 1) for (const [id, nm] of n.business) {
          const pb = await this.data.panel(ctx, today, today, id);
          rows.push([nm, pb.kpis.availableCash.current === null ? 'veri yok' : tl(pb.kpis.availableCash.current)]);
        }
        a = { ...base, intent, answered: cash.current !== null, title: 'Kullanılabilir nakit',
          text: cash.current === null ? ['Kapsamınızda banka veya kasa kaydı yok; nakit hesaplanamadı.'] : [`Bugün itibarıyla kullanılabilir banka ve kasa toplamı ${tl(cash.current)}.`, p.kpis.posPending.current && m0(p.kpis.posPending.current).gt(0) ? `Ayrıca bankaya geçmeyi bekleyen POS tutarı ${tl(p.kpis.posPending.current)} (bu toplama dahil değil).` : ''].filter(Boolean),
          table: rows.length ? { columns: ['İşletme', 'Kullanılabilir nakit'], align: ['left', 'right'], rows } : null,
          period: { from: today, to: today, label: `${dayTr(today)} itibarıyla (anlık bakiye)` },
          sources: [{ label: 'Banka ve kasa', href: '/hesaplar' }, { label: 'Grup Finans Paneli', href: '/panel' }],
          method: 'Kullanılabilir nakit = kapsamdaki kullanılabilir işaretli banka ve kasa hesaplarının bakiyesi. Bloke hesaplar ve bekleyen POS hariç.',
          caveats: cash.status !== 'final' && cash.note ? [cash.note] : [] };
        break;
      }
      case 'CASH_GAP': {
        const f = await this.data.forecast(ctx);
        const g = cashGap(f.opening, f.allItems, today);
        const nextMonth = core.addMonths(today.slice(0, 7), 1);
        const inNext = g.first && g.first.date.slice(0, 7) <= nextMonth;
        a = { ...base, intent, answered: true, title: 'Nakit açığı tahmini',
          text: g.first
            ? [`Kesin, planlı ve tahmini hareketlere göre nakit ilk kez ${dayTr(g.first.date)} günü eksiye düşüyor (${tl(g.first.amount)}).${inNext ? '' : ' Bu, önümüzdeki aydan sonra.'}`, `90 gün içindeki en düşük bakiye ${dayTr(g.lowest.date)} günü ${tl(g.lowest.amount)}.`, g.causes.length ? `Açığa kadar en büyük çıkışlar: ${g.causes.slice(0, 3).map((c) => `${c.label} ${tl(m0(c.amount).abs().toFixed(2))} (${dayTr(c.date)}, ${c.certainty})`).join('; ')}.` : '']
            : [`Önümüzdeki 90 günde nakit eksiye düşmüyor. En düşük bakiye ${dayTr(g.lowest.date)} günü ${tl(g.lowest.amount)}.`],
          table: { columns: ['Süre', 'Kesin hareketlerle', 'Planlı ve tahminlerle', 'En düşük'], align: ['left', 'right', 'right', 'right'], rows: f.horizons.map((h) => [`${h.days} gün`, tl(h.closingFirm), tl(h.closingWithEstimates), `${tl(h.lowest.amount)} (${dayTr(h.lowest.date)})`]) },
          period: { from: today, to: core.addDays(today, 90), label: 'Bugünden itibaren 90 gün' },
          sources: [{ label: 'Nakit tahmini', href: '/nakit-tahmini' }, { label: 'Ödenecekler', href: '/odenecekler' }],
          method: 'Nakit tahmini motoru: açılış kullanılabilir nakit; kesin = vadeli borç/alacak ve kredi taksitleri, planlı = masraf kartları, kira ve maaş, tahmini = bankaya geçecek POS. Vadesi geçmiş kalemler ne zaman ödeneceği belli olmadığı için dahil değil.',
          caveats: [...f.gaps.map((x) => untrusted(x, 160)), ...(f.overdue.count ? [`${f.overdue.count} vadesi geçmiş kalem tahmine katılmadı.`] : [])] };
        break;
      }
      case 'TOP_EXPENSE_BRANCH': {
        const p = await this.data.panel(ctx, mFrom, mTo);
        const rows = p.rows.map((r) => ({ who: name(r.businessId, r.branchId, r.allocation), total: m0(r.cogs).plus(r.opex), branch: !!r.branchId })).filter((r) => r.total.gt(0)).sort((x, y) => y.total.comparedTo(x.total));
        const top = rows.find((r) => r.branch);
        a = { ...base, intent, answered: rows.length > 0, title: 'En fazla gider yapan şube',
          text: top ? [`${period.label} döneminde en fazla gider ${top.who} biriminde: ${tl(top.total.toFixed(2))} (satılan mal maliyeti + faaliyet giderleri).`] : ['Bu dönemde şubeye yazılmış gider kaydı yok.'],
          table: rows.length ? { columns: ['Birim', 'Maliyet + gider'], align: ['left', 'right'], rows: rows.slice(0, 8).map((r) => [r.who, tl(r.total.toFixed(2))]) } : null,
          period, sources: [{ label: 'Grup Finans Paneli', href: '/panel' }, { label: 'Şube kârlılığı', href: '/sube-karliligi' }],
          method: 'Gider tarihi esas alınır (ödeme tarihi değil). Şubesiz merkez ve dağıtılmamış giderler ayrı satırdadır; ortak gider dağıtımı dahil değildir.',
          caveats: ['Şube büyüklüğü farklıysa toplam gider yerine ciroya oranı karşılaştırın (Şube kârlılığı).'] };
        break;
      }
      case 'LOSS_BRANCH': {
        const L = wantsLast || !/bu ay/.test(norm(q)) ? core.addMonths(today.slice(0, 7), -1) : today.slice(0, 7);
        const losses: string[][] = [];
        let noCost = 0;
        for (const biz of n.business.keys()) {
          const r = await this.data.profitability(ctx, biz, L);
          for (const b of r.branches) {
            if (b.cogsMissing) noCost++;
            if (m0(b.directResult).lt(0)) losses.push([name(biz, b.branchId), tl(b.revenue), tl(b.directResult), b.cogsMissing ? 'Maliyet eksik' : 'Kesin']);
          }
        }
        a = { ...base, intent, answered: true, title: 'Zarar eden şubeler',
          text: losses.length ? [`${monthTr(L)} ayında ${losses.length} şube doğrudan sonuçta zararda.`] : [`${monthTr(L)} ayında doğrudan sonucu eksi olan şube yok.`],
          table: losses.length ? { columns: ['Şube', 'Net satış', 'Doğrudan sonuç', 'Durum'], align: ['left', 'right', 'right', 'left'], rows: losses } : null,
          period: { from: `${L}-01`, to: monthEnd(L), label: monthTr(L) },
          sources: [{ label: 'Şube kârlılığı', href: `/sube-karliligi?ay=${L}` }],
          method: 'Şube kârlılığı raporu: doğrudan sonuç = net satış − satılan mal maliyeti − faaliyet gideri; ortak gider payı hariç.',
          caveats: noCost ? [`${noCost} şubede satış var ama maliyet kaydı yok; bu şubelerin kârı kesin değil, olduğundan yüksek görünebilir.`] : [] };
        break;
      }
      case 'SGK': {
        const mx = (await this.data.expenseMatrix(ctx, mFrom, mTo)).filter((r) => norm(r.category).includes('sgk'));
        const by = new Map<string, core.Decimal>();
        for (const r of mx) by.set(r.businessId, (by.get(r.businessId) ?? m0(0)).plus(r.amount));
        const total = [...by.values()].reduce((x, y) => x.plus(y), m0(0));
        const text = mx.length ? [`${period.label} döneminde SGK kalemine yazılan gider ${tl(total.toFixed(2))}.`] : [`${period.label} döneminde SGK kalemine yazılmış gider kaydı bulunamadı. Ödeme henüz girilmemiş olabilir; bu sıfır anlamına gelmez.`];
        const caveats: string[] = [];
        if (hasPermission(ctx, 'payroll')) {
          const pr = await this.data.personnel(ctx, month);
          const t = pr.totals as { sgk?: string; sgkMissing?: number; headcount: number };
          if (t.sgkMissing && t.sgkMissing >= t.headcount) text.push('Personel kartlarında aylık SGK tutarı girilmemiş; bordro tahmini gösterilemiyor.');
          else if (t.sgk) text.push(`Personel kartlarına girilen aylık SGK tutarlarının toplamı ${tl(t.sgk)}${t.sgkMissing ? ` (${t.sgkMissing} kişide tutar girilmemiş)` : ''}.`);
        } else caveats.push('Personel kartlarındaki SGK tutarları bordro izni gerektirdiği için gösterilmedi.');
        caveats.push('SGK oranı veya tutarı sistem tarafından hesaplanmaz; yalnız girilen kayıtlar toplanır.');
        a = { ...base, intent, answered: true, title: 'SGK', text,
          table: by.size ? { columns: ['İşletme', 'SGK gideri'], align: ['left', 'right'], rows: [...by.entries()].map(([b, v]) => [n.business.get(b) ?? 'İşletme', tl(v.toFixed(2))]) } : null,
          period, sources: [{ label: 'Personel ve maaş', href: '/personel' }, { label: 'Gelir ve gider', href: '/hareketler' }],
          method: 'Adında "SGK" geçen gider kalemlerinin dönemdeki toplamı (gider tarihine göre).', caveats };
        break;
      }
      case 'PERSONNEL_PCT': {
        if (!hasPermission(ctx, 'payroll')) {
          a = { ...base, intent, answered: false, title: 'Personel maliyeti', text: ['Bu bilgi maaş rakamlarına dayandığı için bordro izni gerektirir. Yöneticinizden izin isteyebilirsiniz.'], table: null, period: null, sources: [], method: 'Bordro izni olmadan maaş verisi okunmaz.', caveats: [] };
          break;
        }
        const L = /bu ay/.test(norm(q)) ? today.slice(0, 7) : core.addMonths(today.slice(0, 7), -1);
        const pr = await this.data.personnel(ctx, L);
        const t = pr.totals as { costToRevenuePct?: string | null; totalCost?: string; revenue?: string; headcount: number; grossMissing?: number };
        type B = { businessId: string; branchId: string | null; headcount: number; costToRevenuePct?: string | null; totalCost?: string };
        a = { ...base, intent, answered: t.costToRevenuePct !== null && t.costToRevenuePct !== undefined, title: 'Personel maliyeti / ciro',
          text: t.costToRevenuePct ? [`${monthTr(L)} ayında personelin işverene toplam maliyeti ${tl(t.totalCost!)}; net satışın ${pctTr(t.costToRevenuePct)}'i. Aktif çalışan ${t.headcount}.`] : ['Bu ay için net satış kaydı olmadığından oran hesaplanmadı.'],
          table: { columns: ['Birim', 'Çalışan', 'Maliyet', 'Maliyet/ciro'], align: ['left', 'right', 'right', 'right'], rows: (pr.byBranch as B[]).map((b) => [name(b.businessId, b.branchId), String(b.headcount), b.totalCost ? tl(b.totalCost) : '—', b.costToRevenuePct ? pctTr(b.costToRevenuePct) : '—']) },
          period: { from: `${L}-01`, to: monthEnd(L), label: monthTr(L) },
          sources: [{ label: 'Personel ve maaş', href: `/personel?ay=${L}` }],
          method: 'İşverene maliyet = brüt (yoksa net) maaş + prim + yemek + yol + işveren SGK (girilen değerler). Ciro = aynı ayın net satışı.',
          caveats: t.grossMissing ? [`${t.grossMissing} kişinin brüt maaşı girilmemiş; net maaş kullanıldı, maliyet olduğundan düşük olabilir.`] : [] };
        break;
      }
      case 'WHY_INCREASE': {
        const s = norm(q);
        const cats = n.categories.map((c) => c.name);
        const cat = cats.find((c) => norm(c).split(' ').some((w) => w.length >= 4 && s.includes(w)));
        const p = await this.data.panel(ctx, mFrom, mTo);
        if (!cat) {
          const ups = p.expenseDiffs.filter((e) => e.difference && m0(e.difference).gt(0)).slice(0, 5);
          a = { ...base, intent, answered: false, title: 'Hangi gider kalemi?', text: ['Sorudaki gider kalemini bulamadım. Kalem adını yazarak yeniden sorun (ör. "Elektrik neden arttı?").', ups.length ? `Bu dönemde en çok artan kalemler: ${ups.map((e) => untrusted(e.category, 40)).join(', ')}.` : ''].filter(Boolean), table: null, period: p.period.current ? { from: p.period.current.from, to: p.period.current.to, label: 'Seçilen dönem' } : null, sources: [{ label: 'Grup Finans Paneli', href: '/panel' }], method: 'Gider kalemi listesindeki adlar aranır.', caveats: [] };
          break;
        }
        const e = p.expenseDiffs.find((x) => x.category === cat);
        const cur = p.period.current, prev = p.period.previous;
        const [mc, mp] = await Promise.all([this.data.expenseMatrix(ctx, cur.from, cur.to), this.data.expenseMatrix(ctx, prev.from, prev.to)]);
        const units = new Map<string, { c: core.Decimal; p: core.Decimal; biz: string; br: string | null }>();
        for (const [list, k] of [[mc, 'c'], [mp, 'p']] as const) for (const r of list.filter((x) => x.category === cat)) {
          const key = `${r.businessId}|${r.branchId ?? ''}`;
          const u = units.get(key) ?? { c: m0(0), p: m0(0), biz: r.businessId, br: r.branchId };
          u[k] = u[k].plus(r.amount);
          units.set(key, u);
        }
        const diffs = [...units.values()].map((u) => ({ ...u, d: u.c.minus(u.p) })).sort((x, y) => y.d.comparedTo(x.d));
        const up = e && e.difference && m0(e.difference).gt(0);
        a = { ...base, intent, answered: !!e, title: `${untrusted(cat, 40)} gideri`,
          text: e ? [`${untrusted(cat, 40)}: ${dayTr(cur.from)}–${dayTr(cur.to)} arası ${tl(e.current)}; önceki eşit dönemde ${tl(e.previous)}${e.percent !== null ? ` (${pctTr(e.percent)})` : ''}.`, up && diffs[0] && diffs[0].d.gt(0) ? `Artışın en büyük kısmı ${name(diffs[0].biz, diffs[0].br)} biriminden: ${tl(diffs[0].d.toFixed(2))}.` : up ? '' : 'Bu dönemde artış yok.'].filter(Boolean) : [`${untrusted(cat, 40)} kaleminde bu iki dönemde kayıt yok.`],
          table: diffs.length ? { columns: ['Birim', 'Bu dönem', 'Önceki dönem', 'Fark'], align: ['left', 'right', 'right', 'right'], rows: diffs.slice(0, 8).map((u) => [name(u.biz, u.br), tl(u.c.toFixed(2)), tl(u.p.toFixed(2)), tl(u.d.toFixed(2))]) } : null,
          period: { from: cur.from, to: cur.to, label: `Bu ay başından bugüne, önceki ayın aynı günleriyle` },
          sources: [{ label: 'Grup Finans Paneli', href: '/panel' }, { label: 'Gelir ve gider kayıtları', href: '/hareketler' }],
          method: 'Gider tarihine göre aynı uzunluktaki iki dönem; birim (işletme/şube) katkısı ayrı gösterilir.',
          caveats: ['Faturası geç girilen gider artış gibi görünebilir; birim fiyat değişimi için Satın Alma bulgularına bakın.'] };
        break;
      }
      case 'PAYABLES':
      case 'RECEIVABLES': {
        const ag = await this.data.aging(ctx);
        const side = intent === 'PAYABLES' ? ag.payables : ag.receivables;
        const rows = [...side.rows].sort((x, y) => Number(y.balance) - Number(x.balance)).filter((r) => m0(r.balance).gt(0));
        a = { ...base, intent, answered: true, title: intent === 'PAYABLES' ? 'Tedarikçi borçları' : 'Alacaklar',
          text: [`Toplam açık ${intent === 'PAYABLES' ? 'borç' : 'alacak'} ${tl(side.total.balance)}; vadesi geçmiş ${tl(side.total.overdue)}.`, m0(side.unassigned.balance).gt(0) ? `${tl(side.unassigned.balance)} tutarındaki kalem bir cariye bağlanmamış.` : ''].filter(Boolean),
          table: rows.length ? { columns: ['Cari', 'Açık bakiye', 'Vadesi geçmiş'], align: ['left', 'right', 'right'], rows: rows.slice(0, 10).map((r) => [untrusted(r.name, 60), tl(r.balance), tl(r.overdue)]) } : null,
          period: { from: today, to: today, label: `${dayTr(today)} itibarıyla (anlık bakiye)` },
          sources: [{ label: 'Borç ve alacak', href: '/borc-alacak' }, { label: 'Cari hesaplar', href: '/cariler' }],
          method: 'Cari bazında açık kalemler (FIFO) ve vadeye göre yaşlandırma.', caveats: [] };
        break;
      }
      case 'PAYMENTS_SOON': {
        const s = norm(q);
        const days = /bugun/.test(s) ? 0 : /yarin/.test(s) ? 1 : 6;
        const f = await this.data.forecast(ctx, [7]);
        const outs = f.allItems.filter((i) => m0(i.amount).lt(0) && i.date <= core.addDays(today, days)).sort((x, y) => x.date.localeCompare(y.date));
        const total = outs.reduce((x, i) => x.plus(i.amount), m0(0)).abs();
        const CERT: Record<string, string> = { RECEIVABLE: 'Kesin', PAYABLE: 'Kesin', LOAN: 'Kesin', EXPENSE_CARD: 'Planlı', RENT: 'Planlı', SALARY: 'Planlı', POS: 'Tahmini' };
        a = { ...base, intent, answered: true, title: days === 0 ? 'Bugünkü ödemeler' : 'Yakın ödemeler',
          text: outs.length ? [`${days === 0 ? 'Bugün' : `${dayTr(today)}–${dayTr(core.addDays(today, days))} arasında`} ${outs.length} ödeme bekleniyor, toplam ${tl(total.toFixed(2))}.`] : ['Bu aralıkta kayıtlı ödeme yok.'],
          table: outs.length ? { columns: ['Tarih', 'Ödeme', 'Tür', 'Tutar'], align: ['left', 'left', 'left', 'right'], rows: outs.slice(0, 20).map((i) => [dayTr(i.date), untrusted(i.label, 60), CERT[i.source] ?? 'Tahmini', tl(m0(i.amount).abs().toFixed(2))]) } : null,
          period: { from: today, to: core.addDays(today, days), label: days === 0 ? 'Bugün' : 'Bu hafta (7 gün)' },
          sources: [{ label: 'Ödenecekler', href: '/odenecekler' }, { label: 'Nakit tahmini', href: '/nakit-tahmini' }],
          method: 'Vadeli borçlar, kredi taksitleri, masraf kartları ve (bordro izniyle) maaşlar; vadesi geçmişler ayrı listededir.',
          caveats: [...(f.salaryIncluded ? [] : ['Maaşlar bordro izni gerektirdiği için dahil değil.']), ...(f.overdue.count ? [`Ayrıca ${f.overdue.count} vadesi geçmiş kalem var (Ödenecekler).`] : [])] };
        break;
      }
      case 'PRICE_INCREASE_SUPPLIER': {
        const since = core.addDays(today, -90);
        const list = supplierChanges(await this.data.prices(ctx, 100), since).filter((x) => Number(x.avgChangePct) > 0);
        a = { ...base, intent, answered: true, title: 'Fiyat artışı yapan tedarikçiler',
          text: list.length ? [`Son 3 ayda karşılaştırılabilen kalemlerde en yüksek ortalama birim fiyat artışı ${untrusted(list[0].supplier)} tedarikçisinde: ${pctTr(list[0].avgChangePct)} (${list[0].lines} kalem).`] : ['Son 3 ayda karşılaştırılabilen fiyat artışı bulunamadı (geçmiş faturası olan kalem yok veya fiyatlar artmadı).'],
          table: list.length ? { columns: ['Tedarikçi', 'Ortalama değişim', 'Kalem', 'Fiyat etkisi'], align: ['left', 'right', 'right', 'right'], rows: list.slice(0, 8).map((x) => [untrusted(x.supplier), pctTr(x.avgChangePct), String(x.lines), tl(x.priceEffect)]) } : null,
          period: { from: since, to: today, label: 'Son 90 gün' },
          sources: [{ label: 'e-Fatura', href: '/e-fatura' }, { label: 'Fiyat uyarıları', href: '/odenecekler#fiyat-uyarilari' }],
          method: 'Gelen e-Faturalarda her kalemin birim fiyatı (temel birime çevrilerek) aynı tedarikçinin önceki faturalarının medyanıyla karşılaştırılır; tedarikçi başına ortalama.',
          caveats: ['Yalnız e-Fatura ile gelen ve geçmiş fiyatı olan kalemler karşılaştırılır.'] };
        break;
      }
      case 'YESTERDAY_SALES': {
        const y = core.addDays(today, -1);
        const p = await this.data.panel(ctx, y, y);
        const k = p.kpis;
        a = { ...base, intent, answered: k.netRevenue.current !== null, title: 'Dünkü rakamlar',
          text: k.netRevenue.current === null ? [`${dayTr(y)} için satış kaydı yok (veri eksik olabilir).`] : [`${dayTr(y)}: net satış ${tl(k.netRevenue.current)}, tahsilat ${tl(k.collections.current ?? '0')}, maliyet ve giderler ${tl(k.costsAndExpenses.current ?? '0')}.`],
          table: null, period: { from: y, to: y, label: dayTr(y) },
          sources: [{ label: 'Günlük özet', href: '/gunluk-ozet' }, { label: 'Gün sonu', href: `/gun-sonu?tarih=${y}` }],
          method: 'Grup paneliyle aynı hesap, tek gün.', caveats: k.netRevenue.status !== 'final' && k.netRevenue.note ? [k.netRevenue.note] : [] };
        break;
      }
      default:
        a = { ...base, intent: 'UNKNOWN', answered: false, title: 'Bu soruyu henüz yanıtlayamıyorum',
          text: ['Asistan şimdilik belirli finans sorularını yanıtlar. Aşağıdaki örneklerden birine benzer bir soru sorabilirsiniz.'],
          table: { columns: ['Örnek sorular'], align: ['left'], rows: EXAMPLES.map((e) => [e]) }, period: null, sources: [{ label: 'Grup Finans Paneli', href: '/panel' }],
          method: 'Soru sabit kalıplarla eşleştirilir; serbest sorgu çalıştırılmaz.', caveats: [] };
    }

    // İsteğe bağlı yorum: yalnız niyet ve yanıttaki sayılar gönderilir; soru metni, isimler ve kişisel veri gönderilmez
    if (a.answered) {
      const numbers = a.text.join(' ').match(/-?[\d.]+,\d{2} ₺|%[\d,]+/g) ?? [];
      const g = await this.gateway.generate(ctx, { agent: 'ASSISTANT', purpose: `asistan:${intent}`, instruction: 'Bu rakamları yöneticiye iki cümleyle yorumla.', data: { intent, period: a.period?.label ?? null, numbers: numbers.slice(0, 12) } });
      a.note = g.text;
      a.noteReason = g.text ? null : g.reason;
    } else await this.gateway.recordRuleOnly(ctx, 'ASSISTANT', `asistan:${intent}`);

    await this.db.tx(ctx, (tx) => tx.aiQuestion.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, question: q, intent, answered: a.answered, usedExternal: !!a.note, durationMs: Date.now() - t0 } }));
    return a;
  }
}
