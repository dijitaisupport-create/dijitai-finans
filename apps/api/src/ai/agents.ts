import { createHash } from 'node:crypto';
import * as core from '@dijitai-finans/core';
import { AuthContext, hasPermission } from '../auth/context';
import { AiDataService } from './ai-data.service';
import { AgentKey, AgentResult, Audience, dayTr, FindingDraft, monthTr, pctTr, Severity, SourceLink, tl, untrusted } from './types';

/**
 * Dijitai AI ajanları: KURALA DAYALI denetçiler. Tutarlar yalnız mevcut hesap motorundan (AiDataService) gelir; ajanlar
 * yeni finansal toplam hesaplamaz, yalnız karşılaştırır ve eşik uygular. Hiçbir ajan kayıt oluşturmaz, ödeme yapmaz,
 * kayıt silmez, maaş veya yetki değiştirmez. Eşikler FINANCIAL_RULES.md "Dijitai AI" bölümündedir.
 */
export const RULES = {
  /** Gider artışı: son tamamlanan ay, önceki üç ayın medyanına göre en az bu kadar arttıysa */
  expenseIncreasePct: 30,
  /** Gider/şube karşılaştırması: kalemin ciroya oranı şubelerin medyanının en az bu katıysa (en az 3 şube) */
  peerRatioFactor: 1.5,
  /** Gider ve fiyat bulgularında asgari parasal etki = kontrol ayarlarındaki "en az etki" × bu çarpan */
  monthlyEffectFactor: 10,
  /** Satın alma: diğer tedarikçi fiyatı en az bu kadar düşükse olası tasarruf */
  cheaperPct: 5,
  /** Personel: maliyet/ciro oranı aynı işletmedeki birimlerin medyanından en az bu kadar puan yüksekse */
  personnelRatioPts: 15,
  /** Personel: maliyet/ciro oranı bir ayda en az bu kadar puan arttıysa */
  personnelJumpPts: 10,
  /** Personel: çalışan başına ciro bir ayda en az bu kadar düştüyse (%) */
  revenuePerEmployeeDropPct: 25,
  /** Nakit açığı önemi: bu gün sayısı içinde açık varsa kritik / önemli */
  cashCriticalDays: 7,
  cashWarningDays: 30,
} as const;

export interface AgentEnv {
  data: AiDataService;
  /** Tam kapsam + bordro izni (zamanlanmış analiz) */
  ctx: AuthContext;
  /** Aynı kapsam, bordro izni yok: maaşsız hesap (NO_PAYROLL bulguları) */
  ctxNoPayroll: AuthContext;
  today: string;
  month: string;
  lastMonth: string;
  names: Awaited<ReturnType<AiDataService['names']>>;
  minEffect: core.Decimal;
}

const short = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const m = (v: string | number | core.Decimal) => core.money(typeof v === 'number' ? String(v) : v);
const median = (xs: core.Decimal[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a.comparedTo(b));
  const i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i] : s[i - 1].plus(s[i]).div(2);
};
const monthEnd = (mm: string) => core.monthRange(mm).to;
const unitName = (env: AgentEnv, businessId: string | null, branchId: string | null) => {
  const b = businessId ? env.names.business.get(businessId) ?? 'İşletme' : 'Grup';
  if (branchId) return `${b} › ${env.names.branch.get(branchId) ?? 'Şube'}`;
  return businessId ? `${b} (şubesiz/merkez)` : b;
};
const draft = (agent: AgentKey, d: Omit<FindingDraft, 'agent'>): FindingDraft => ({ agent, audience: 'ALL', details: null, ...d });

// ---------------------------------------------------------------- Nakit Akışı
const CERTAINTY: Record<string, 'kesin' | 'planlı' | 'tahmini'> = { RECEIVABLE: 'kesin', PAYABLE: 'kesin', LOAN: 'kesin', EXPENSE_CARD: 'planlı', RENT: 'planlı', SALARY: 'planlı', POS: 'tahmini' };

export function cashGap(opening: string, items: { date: string; amount: string; source: string; label: string }[], today: string, days = 90) {
  const byDay = new Map<string, core.Decimal>();
  for (const i of items) byDay.set(i.date, (byDay.get(i.date) ?? m(0)).plus(i.amount));
  let run = m(opening);
  let first: { date: string; amount: string } | null = null;
  let low = { date: today, amount: run };
  for (let d = 0; d <= days; d++) {
    const day = core.addDays(today, d);
    run = run.plus(byDay.get(day) ?? 0);
    if (!first && run.lt(0)) first = { date: day, amount: run.toFixed(2) };
    if (run.lt(low.amount)) low = { date: day, amount: run };
  }
  const split = { kesin: m(0), planlı: m(0), tahmini: m(0) };
  for (const i of items) split[CERTAINTY[i.source] ?? 'tahmini'] = split[CERTAINTY[i.source] ?? 'tahmini'].plus(i.amount);
  const causes = first
    ? items.filter((i) => i.date <= first!.date && m(i.amount).lt(0)).sort((a, b) => m(a.amount).comparedTo(m(b.amount))).slice(0, 5)
        .map((i) => ({ date: i.date, amount: m(i.amount).toFixed(2), label: untrusted(i.label, 80), certainty: CERTAINTY[i.source] ?? 'tahmini', payroll: i.source === 'SALARY' }))
    : [];
  return { first, lowest: { date: low.date, amount: low.amount.toFixed(2) }, net: { kesin: split.kesin.toFixed(2), planlı: split.planlı.toFixed(2), tahmini: split.tahmini.toFixed(2) }, causes };
}

export async function cashflowAgent(env: AgentEnv): Promise<AgentResult> {
  const findings: FindingDraft[] = [];
  const notes: string[] = [];
  const full = await env.data.forecast(env.ctx);
  const hasSalary = full.allItems.some((i) => i.source === 'SALARY');
  const variants: { ctx: AuthContext; audience: Audience }[] = hasSalary ? [{ ctx: env.ctx, audience: 'PAYROLL' }, { ctx: env.ctxNoPayroll, audience: 'NO_PAYROLL' }] : [{ ctx: env.ctx, audience: 'ALL' }];
  const bizIds = [...env.names.business.keys()];
  for (const v of variants) {
    const scopes: (string | null)[] = [null, ...(bizIds.length > 1 ? bizIds : [])];
    for (const biz of scopes) {
      const f = biz ? await env.data.forecastFor(v.ctx, biz) : v.ctx === env.ctx ? full : await env.data.forecast(v.ctx);
      const g = cashGap(f.opening, f.allItems, env.today);
      if (biz === null && v.audience !== 'NO_PAYROLL') notes.push(...f.gaps);
      if (!g.first) continue;
      const days = core.daysBetween(env.today, g.first.date);
      const severity: Severity = days <= RULES.cashCriticalDays ? 'critical' : days <= RULES.cashWarningDays ? 'warning' : 'info';
      const where = biz ? env.names.business.get(biz) ?? 'İşletme' : 'Grup toplamı';
      findings.push(draft('CASHFLOW', {
        fingerprint: `cash:gap:${biz ?? 'group'}:${v.audience}`,
        rule: 'CASH_GAP',
        title: `${where}: ${dayTr(g.first.date)} günü nakit açığı bekleniyor`,
        severity,
        businessId: biz,
        branchId: null,
        periodFrom: env.today,
        periodTo: core.addDays(env.today, 90),
        reason: `Bugünkü kullanılabilir nakit ${tl(f.opening)}. Kesin, planlı ve tahmini hareketlerle bakiye ${dayTr(g.first.date)} günü ${tl(g.first.amount)} olur; 90 gün içindeki en düşük değer ${dayTr(g.lowest.date)} günü ${tl(g.lowest.amount)}.${v.audience === 'NO_PAYROLL' ? ' Maaşlar bordro izni gerektirdiği için bu hesaba katılmadı; gerçek açık daha erken olabilir.' : ''}`,
        impact: g.lowest.amount,
        impactLabel: 'En düşük beklenen bakiye',
        method: 'Nakit tahmini motoru (7/15/30/60/90 gün): açılış = kullanılabilir banka + kasa; kesin = vadeli borç/alacak ve kredi taksiti, planlı = masraf kartı, kira ve maaş, tahmini = bankaya geçecek POS. Günlük kümülatif bakiyenin ilk eksiye düştüğü gün.',
        sources: [{ label: 'Nakit tahmini', href: '/nakit-tahmini' }, { label: 'Ödenecekler', href: '/odenecekler' }],
        details: { firstGap: g.first, lowest: g.lowest, net: g.net, causes: g.causes, horizons: f.horizons },
        action: 'Açık gününden önceki büyük ödemeleri ve beklenen tahsilatları gözden geçirin; ödeme sırasını değiştirmek veya tahsilatı hızlandırmak gerekebilir.',
        audience: v.audience,
      }));
    }
  }
  return { findings, notes: [...new Set(notes)] };
}

// ---------------------------------------------------------------- Gider Denetçisi
export async function expenseAgent(env: AgentEnv): Promise<AgentResult> {
  const findings: FindingDraft[] = [];
  const notes: string[] = [];
  const L = env.lastMonth;
  const months = [core.addMonths(L, -3), core.addMonths(L, -2), core.addMonths(L, -1), L];
  const effect = env.minEffect.times(RULES.monthlyEffectFactor);
  const matrix = await env.data.expenseMatrix(env.ctx, `${months[0]}-01`, monthEnd(L));
  const revenue = await env.data.revenueMatrix(env.ctx, `${L}-01`, monthEnd(L));
  const key = (r: { businessId: string; branchId: string | null; category: string }) => `${r.businessId}|${r.branchId ?? ''}|${r.category}`;
  const series = new Map<string, Map<string, core.Decimal>>();
  for (const r of matrix) {
    const k = key(r);
    if (!series.has(k)) series.set(k, new Map());
    const s = series.get(k)!;
    s.set(r.month, (s.get(r.month) ?? m(0)).plus(r.amount));
  }
  let insufficient = 0;
  for (const [k, s] of series) {
    const [businessId, branch, category] = k.split('|');
    const branchId = branch || null;
    const cur = s.get(L);
    if (!cur || cur.lte(0)) continue;
    const prev = months.slice(0, 3).map((x) => s.get(x)).filter((x): x is core.Decimal => !!x && x.gt(0));
    if (prev.length < 2) { insufficient++; continue; }
    const base = median(prev)!;
    const pct = cur.minus(base).div(base).times(100);
    if (pct.lt(RULES.expenseIncreasePct) || cur.minus(base).lt(effect)) continue;
    findings.push(draft('EXPENSE', {
      fingerprint: `expense:increase:${k}:${L}`,
      rule: 'EXPENSE_INCREASE',
      title: `${category} gideri ${monthTr(L)} ayında ${pctTr(pct.toFixed(1))} arttı (${unitName(env, businessId, branchId)})`,
      severity: pct.gte(50) && cur.minus(base).gte(effect.times(3)) ? 'warning' : 'info',
      businessId, branchId,
      periodFrom: `${L}-01`, periodTo: monthEnd(L),
      reason: `${monthTr(L)}: ${tl(cur.toFixed(2))}. Önceki ${prev.length} ayın medyanı ${tl(base.toFixed(2))}; fark ${tl(cur.minus(base).toFixed(2))}.`,
      impact: cur.minus(base).toFixed(2),
      impactLabel: 'Olağan düzeye göre fazla gider',
      method: `Aynı işletme, şube ve gider kalemi; son tamamlanan ay, önceki üç ayın (en az iki ay verisi olan) medyanıyla karşılaştırılır. Eşik: %${RULES.expenseIncreasePct} ve en az ${tl(effect.toFixed(2))}.`,
      sources: [{ label: 'Aylık karşılaştırma', href: '/karsilastirma' }, { label: 'Gelir ve gider kayıtları', href: `/hareketler?ay=${L}` }],
      details: { months: Object.fromEntries(months.map((x) => [x, s.get(x)?.toFixed(2) ?? null])), category },
      action: 'Kalemdeki kayıtları açıp artışın nedenini (fiyat, miktar, tek seferlik gider, yanlış kalem) kontrol edin.',
    }));
  }
  if (insufficient) notes.push(`${insufficient} gider kaleminde en az iki aylık geçmiş yok; artış karşılaştırması yapılmadı.`);

  // Şubeler arası: kalem/ciro oranı
  const revOf = (b: string, br: string) => revenue.filter((r) => r.businessId === b && (r.branchId ?? '') === br).reduce((a, r) => a.plus(r.amount), m(0));
  const byBizCat = new Map<string, { branchId: string; amount: core.Decimal; revenue: core.Decimal }[]>();
  for (const [k, s] of series) {
    const [businessId, branch, category] = k.split('|');
    const amt = s.get(L);
    if (!branch || !amt || amt.lte(0)) continue;
    const rev = revOf(businessId, branch);
    if (rev.lte(0)) continue;
    const g = `${businessId}|${category}`;
    byBizCat.set(g, [...(byBizCat.get(g) ?? []), { branchId: branch, amount: amt, revenue: rev }]);
  }
  for (const [g, rows] of byBizCat) {
    if (rows.length < 3) continue;
    const [businessId, category] = g.split('|');
    const med = median(rows.map((r) => r.amount.div(r.revenue)))!;
    for (const r of rows) {
      const ratio = r.amount.div(r.revenue);
      const excess = ratio.minus(med).times(r.revenue);
      if (med.lte(0) || ratio.lt(med.times(RULES.peerRatioFactor)) || excess.lt(effect)) continue;
      findings.push(draft('EXPENSE', {
        fingerprint: `expense:peer:${businessId}:${r.branchId}:${category}:${L}`,
        rule: 'EXPENSE_PEER',
        title: `${unitName(env, businessId, r.branchId)}: ${category} gideri diğer şubelere göre yüksek`,
        severity: 'info',
        businessId, branchId: r.branchId,
        periodFrom: `${L}-01`, periodTo: monthEnd(L),
        reason: `${monthTr(L)} ayında ${category} gideri net satışın ${pctTr(ratio.times(100).toFixed(1))}'i; aynı işletmenin ${rows.length} şubesinin medyanı ${pctTr(med.times(100).toFixed(1))}.`,
        impact: excess.toFixed(2),
        impactLabel: 'Medyan orana göre fazla gider',
        method: `Aynı işletme ve kalemde, en az üç şubenin kalem gideri / net satış oranı karşılaştırılır. Eşik: medyanın ${RULES.peerRatioFactor} katı ve en az ${tl(effect.toFixed(2))} fark. Cirosu olmayan şube karşılaştırılmaz.`,
        sources: [{ label: 'Şube kârlılığı', href: '/sube-karliligi' }],
        details: { peers: rows.map((x) => ({ branch: env.names.branch.get(x.branchId) ?? 'Şube', ratioPct: x.amount.div(x.revenue).times(100).toFixed(1) })) },
        action: 'Şubenin bu kalemdeki kayıtlarını diğer şubelerle karşılaştırın; farklı fiyat, sözleşme veya kayıt hatası olabilir.',
      }));
    }
  }

  // Olası mükerrer gider (son 60 gün): aynı işletme/şube/kalem/cari/tutar kümeleri tek bulgu; küçük tutarlar (ör. banka masrafı) sayılmaz
  const dups = (await env.data.duplicateExpenses(env.ctx, core.addDays(env.today, -60), env.today)).filter((x) => m(x.amount).gte(env.minEffect));
  const clusters = new Map<string, { d: (typeof dups)[number]; journals: Set<string>; dates: Set<string> }>();
  for (const x of dups) {
    const k = `${x.businessId}|${x.branchId ?? ''}|${x.category}|${x.amount}|${x.counterpartyId ?? ''}`;
    const c = clusters.get(k) ?? { d: x, journals: new Set<string>(), dates: new Set<string>() };
    c.journals.add(x.journalA).add(x.journalB);
    c.dates.add(x.dateA).add(x.dateB);
    clusters.set(k, c);
  }
  for (const [k, c] of clusters) {
    const dates = [...c.dates].sort();
    const n = c.journals.size;
    const extra = m(c.d.amount).times(n - 1);
    findings.push(draft('EXPENSE', {
      fingerprint: `expense:dup:${short(k)}:${dates[0].slice(0, 7)}`,
      rule: 'EXPENSE_DUPLICATE',
      title: `Olası mükerrer gider: ${c.d.category} ${tl(c.d.amount)} × ${n} kayıt (${unitName(env, c.d.businessId, c.d.branchId)})`,
      severity: n > 2 ? 'warning' : 'info',
      businessId: c.d.businessId, branchId: c.d.branchId,
      periodFrom: dates[0], periodTo: dates[dates.length - 1],
      reason: `Aynı işletme${c.d.branchId ? ', şube' : ''}, kalem ve ${c.d.hasCounterparty ? 'cari' : 'boş cari'} ile aynı tutarda ${n} ayrı kayıt, en çok 3 gün arayla (${dates.map(dayTr).slice(0, 4).join(', ')}${dates.length > 4 ? '…' : ''}).`,
      impact: extra.toFixed(2),
      impactLabel: 'Mükerrer ise fazladan yazılan gider',
      method: 'Aynı işletme, şube, kalem, karşı taraf ve tutar; tarihleri en çok 3 gün arayla, ters kaydı olmayan gider kayıtları. Yalnız tarih ve tutar eşleşmesi yeterli sayılmaz. Maaş, masraf kartı, kira ve kredi kayıtları (dönem tekilliği korunur) ve en az etkinin altındaki tutarlar karşılaştırılmaz.',
      sources: [...c.journals].slice(0, 5).map((j, i) => ({ label: `Kayıt ${i + 1}`, href: `/kaynak?yevmiye=${j}` })),
      details: { journals: [...c.journals].slice(0, 50) },
      action: 'Kayıtların belgelerini karşılaştırın. Gerçekten mükerrerse fazlasını ters kayıtla düzeltin (AI kayıt düzeltmez); farklı işlemlerse "Hatalı tespit" olarak kapatın.',
      audience: c.d.employee ? 'PAYROLL' : 'ALL',
    }));
  }

  // Bütçe aşımı (geçen ay ve bu ay)
  let anyBudget = false;
  for (const businessId of env.names.business.keys()) {
    for (const mm of [L, env.month]) {
      const b = await env.data.budget(env.ctx, businessId, mm);
      if (!b.hasBudget) continue;
      anyBudget = true;
      for (const r of b.rows) {
        if (r.kind === 'REVENUE' || r.budget === null || r.diff === null) continue;
        const diff = m(r.diff);
        if (diff.lte(0) || diff.lt(effect)) continue;
        const partial = mm === env.month;
        findings.push(draft('EXPENSE', {
          fingerprint: `expense:budget:${businessId}:${r.category}:${mm}`,
          rule: 'BUDGET_OVERRUN',
          title: `${env.names.business.get(businessId) ?? 'İşletme'}: ${r.category} bütçesi ${monthTr(mm)} ayında ${tl(diff.toFixed(2))} aşıldı${partial ? ' (ay sürüyor)' : ''}`,
          severity: r.ratio !== null && Number(r.ratio) >= 120 ? 'warning' : 'info',
          businessId, branchId: null,
          periodFrom: `${mm}-01`, periodTo: monthEnd(mm),
          reason: `Bütçe ${tl(r.budget)}, gerçekleşen ${tl(r.actual)}${r.ratio ? ` (bütçenin ${pctTr(r.ratio)}'i)` : ''}.`,
          impact: diff.toFixed(2),
          impactLabel: 'Bütçe aşımı',
          method: 'Bütçe ekranıyla aynı hesap: aylık bütçe satırı ile aynı ay ve kalemdeki gerçekleşen gider.',
          sources: [{ label: 'Bütçe', href: `/butce?ay=${mm}&isletme=${businessId}` }],
          action: partial ? 'Ayın kalanında bu kalemdeki harcamaları sınırlamayı değerlendirin.' : 'Aşımın nedenini not edin; gerekiyorsa sonraki ayların bütçesini güncelleyin.',
        }));
      }
    }
  }
  if (!anyBudget) notes.push('Bütçe girilmediği için bütçe aşımı denetlenemedi.');
  return { findings, notes };
}

// ---------------------------------------------------------------- Satın Alma
export interface SupplierChange { supplierKey: string; supplier: string; lines: number; avgChangePct: string; priceEffect: string }

/** Tedarikçi bazında ortalama birim fiyat değişimi (fiyatı karşılaştırılabilen kalemlerde; ağırlık = fiyat etkisi yoksa eşit) */
export function supplierChanges(prices: Awaited<ReturnType<AiDataService['prices']>>, since: string): SupplierChange[] {
  const by = new Map<string, { supplier: string; pcts: core.Decimal[]; effect: core.Decimal }>();
  for (const p of prices) {
    if (!p.analysis || p.issueDate < since) continue;
    for (const l of p.analysis.lines) {
      if (l.changePct === null) continue;
      const e = by.get(p.supplierKey) ?? { supplier: p.supplier, pcts: [], effect: m(0) };
      e.pcts.push(m(l.changePct));
      if (l.priceEffect) e.effect = e.effect.plus(l.priceEffect);
      by.set(p.supplierKey, e);
    }
  }
  return [...by.entries()]
    .map(([k, v]) => ({ supplierKey: k, supplier: v.supplier, lines: v.pcts.length, avgChangePct: v.pcts.reduce((a, b) => a.plus(b), m(0)).div(v.pcts.length).toFixed(1), priceEffect: v.effect.toFixed(2) }))
    .sort((a, b) => Number(b.avgChangePct) - Number(a.avgChangePct));
}

export async function purchaseAgent(env: AgentEnv): Promise<AgentResult> {
  const findings: FindingDraft[] = [];
  const notes: string[] = [];
  const prices = await env.data.prices(env.ctx, 90);
  if (!prices.length) return { findings, notes: ['Son 90 günde gelen e-Fatura yok; fiyat karşılaştırması yapılamadı.'] };
  let noHistory = 0;
  for (const p of prices) {
    if (!p.analysis) continue;
    const mm = p.issueDate.slice(0, 7);
    for (const l of p.analysis.lines) {
      if (l.status === 'NO_HISTORY' || l.status === 'INSUFFICIENT') noHistory++;
      const product = untrusted(l.name, 60);
      const pk = short(`${l.name.toLocaleLowerCase('tr-TR')}|${l.unit}`);
      if (l.status === 'ALERT' && l.changePct && Number(l.changePct) > 0 && l.baseline) {
        findings.push(draft('PURCHASE', {
          fingerprint: `purchase:price:${short(p.supplierKey)}:${pk}:${mm}`,
          rule: 'PRICE_INCREASE',
          title: `${p.supplier}: ${product} birim fiyatı ${pctTr(l.changePct)} arttı`,
          severity: Number(l.changePct) >= 30 ? 'warning' : 'info',
          businessId: p.businessId, branchId: null,
          periodFrom: p.issueDate, periodTo: p.issueDate,
          reason: `${p.number} numaralı faturada birim fiyat ${tl(l.unitPrice!)} / ${l.unit}; aynı tedarikçinin son ${l.baseline.invoices.length} faturasının medyanı ${tl(l.baseline.price)} / ${l.unit}.${l.quantityChangePct ? ` Miktar değişimi ${pctTr(l.quantityChangePct)} (fiyat etkisinden ayrı).` : ''}`,
          impact: l.priceEffect,
          impactLabel: 'Fiyat artışının bu faturadaki etkisi',
          method: 'Fatura fiyat analizi: birim fiyat temel birime çevrilir (ör. g → kg), iskonto sonrası tutar ÷ miktar. Aynı tedarikçinin son üç uygun faturasının medyanıyla karşılaştırılır; miktar artışı fiyat artışı sayılmaz.',
          sources: [{ label: 'e-Fatura', href: `/e-fatura/${p.id}` }, { label: 'Fiyat uyarıları', href: '/odenecekler#fiyat-uyarilari' }],
          details: { supplier: p.supplier, product, unit: l.unit, current: l.unitPrice, baseline: l.baseline.price, lastYear: l.lastYear },
          action: 'Tedarikçiyle zammı teyit edin; anlaşmalı fiyat varsa farkı isteyin.',
        }));
      }
      const best = l.others[0];
      if (best && l.unitPrice && l.quantity && m(best.price).lt(m(l.unitPrice).times(1 - RULES.cheaperPct / 100))) {
        const saving = m(l.unitPrice).minus(best.price).times(l.quantity);
        if (saving.lt(env.minEffect)) continue;
        findings.push(draft('PURCHASE', {
          fingerprint: `purchase:alt:${short(p.supplierKey)}:${pk}:${mm}`,
          rule: 'CHEAPER_SUPPLIER',
          title: `${product}: başka tedarikçide daha düşük fiyat görüldü`,
          severity: 'info',
          businessId: p.businessId, branchId: null,
          periodFrom: p.issueDate, periodTo: p.issueDate,
          reason: `${p.supplier} faturasında ${tl(l.unitPrice)} / ${l.unit}; ${untrusted(best.supplier)} ${dayTr(best.date)} tarihli faturada ${tl(best.price)} / ${l.unit}. Kalite, marka, iskonto, teslim ve ödeme koşulları karşılaştırılmadı; tasarruf kesin değildir.`,
          impact: saving.toFixed(2),
          impactLabel: 'Olası tasarruf (doğrulanmadı)',
          method: 'Aynı ürün adı ve temel birim (birim dönüşümüyle), aynı para birimi, son 180 gün; diğer tedarikçinin en yeni fiyatı. Tasarruf = (fiyat farkı) × bu faturadaki miktar.',
          sources: [{ label: 'e-Fatura', href: `/e-fatura/${p.id}` }],
          details: { others: l.others.map((o) => ({ supplier: untrusted(o.supplier), price: o.price, date: o.date })) },
          action: 'Ürünlerin gerçekten aynı olduğunu (kalite, ambalaj, marka) kontrol edip satın almayla teklif karşılaştırın.',
        }));
      }
    }
  }
  if (noHistory) notes.push(`${noHistory} fatura kaleminde geçmiş fiyat veya miktar yok; karşılaştırılmadı, tasarruf iddia edilmedi.`);
  return { findings, notes };
}

// ---------------------------------------------------------------- Personel
export async function personnelAgent(env: AgentEnv): Promise<AgentResult> {
  if (!hasPermission(env.ctx, 'payroll')) return { findings: [], notes: ['Bordro izni olmadan personel analizi yapılmaz.'] };
  const findings: FindingDraft[] = [];
  const notes: string[] = [];
  const L = env.lastMonth;
  const cur = await env.data.personnel(env.ctx, L);
  const prev = await env.data.personnel(env.ctx, core.addMonths(L, -1));
  type Row = (typeof cur.byBranch)[number] & { costToRevenuePct?: string | null; grossMissing?: number; sgkMissing?: number };
  const rows = cur.byBranch as Row[];
  const prevRows = prev.byBranch as Row[];
  const src: SourceLink[] = [{ label: 'Personel ve maaş', href: `/personel?ay=${L}` }];
  for (const r of rows) {
    if (!r.headcount) continue;
    const where = unitName(env, r.businessId, r.branchId);
    const peers = rows.filter((x) => x.businessId === r.businessId && x.costToRevenuePct);
    const p = prevRows.find((x) => x.businessId === r.businessId && x.branchId === r.branchId);
    if (r.costToRevenuePct && peers.length >= 3) {
      const med = median(peers.map((x) => m(x.costToRevenuePct!)))!;
      const gap = m(r.costToRevenuePct).minus(med);
      if (gap.gte(RULES.personnelRatioPts)) findings.push(draft('PERSONNEL', {
        fingerprint: `personnel:ratio:${r.businessId}:${r.branchId ?? '-'}:${L}`, rule: 'PERSONNEL_RATIO',
        title: `${where}: personel maliyeti cironun ${pctTr(r.costToRevenuePct)}'i`,
        severity: 'warning', businessId: r.businessId, branchId: r.branchId, periodFrom: `${L}-01`, periodTo: monthEnd(L),
        reason: `Aynı işletmedeki ${peers.length} birimin medyanı ${pctTr(med.toFixed(1))}; fark ${gap.toFixed(1)} puan. Çalışan sayısı ${r.headcount}.`,
        impact: null, impactLabel: null,
        method: 'Personel ekranındaki şube maliyet tablosu: işverene toplam maliyet ÷ aynı ayın net satışı. En az üç birim varsa medyanla karşılaştırılır.',
        sources: src, audience: 'PAYROLL',
        action: 'Vardiya planını ve satış hacmini birlikte inceleyin; ciroya göre personel sayısını değerlendirin.',
      }));
    }
    if (r.costToRevenuePct && p?.costToRevenuePct && m(r.costToRevenuePct).minus(p.costToRevenuePct).gte(RULES.personnelJumpPts)) findings.push(draft('PERSONNEL', {
      fingerprint: `personnel:jump:${r.businessId}:${r.branchId ?? '-'}:${L}`, rule: 'PERSONNEL_JUMP',
      title: `${where}: personel maliyeti/ciro oranı bir ayda ${m(r.costToRevenuePct).minus(p.costToRevenuePct).toFixed(1)} puan arttı`,
      severity: 'info', businessId: r.businessId, branchId: r.branchId, periodFrom: `${L}-01`, periodTo: monthEnd(L),
      reason: `${monthTr(core.addMonths(L, -1))}: ${pctTr(p.costToRevenuePct)}, ${monthTr(L)}: ${pctTr(r.costToRevenuePct)}.`,
      impact: null, impactLabel: null, method: 'Aynı birimin ardışık iki ayının maliyet/ciro oranı.', sources: src, audience: 'PAYROLL',
      action: 'Ciro düşüşü mü maliyet artışı mı olduğunu kontrol edin.',
    }));
    if (r.revenuePerEmployee && p?.revenuePerEmployee && m(p.revenuePerEmployee).gt(0)) {
      const drop = m(p.revenuePerEmployee).minus(r.revenuePerEmployee).div(p.revenuePerEmployee).times(100);
      if (drop.gte(RULES.revenuePerEmployeeDropPct)) findings.push(draft('PERSONNEL', {
        fingerprint: `personnel:rpe:${r.businessId}:${r.branchId ?? '-'}:${L}`, rule: 'REVENUE_PER_EMPLOYEE',
        title: `${where}: çalışan başına ciro ${pctTr(drop.toFixed(1))} düştü`,
        severity: 'info', businessId: r.businessId, branchId: r.branchId, periodFrom: `${L}-01`, periodTo: monthEnd(L),
        reason: `Çalışan başına net satış ${tl(p.revenuePerEmployee)} → ${tl(r.revenuePerEmployee)}.`,
        impact: null, impactLabel: null, method: 'Net satış ÷ aktif çalışan sayısı, ardışık iki ay.', sources: src, audience: 'PAYROLL',
        action: 'Satış düşüşünün nedenini ve personel planını birlikte değerlendirin.',
      }));
    }
  }
  const gm = rows.reduce((a, r) => a + (r.grossMissing ?? 0), 0);
  const sm = rows.reduce((a, r) => a + (r.sgkMissing ?? 0), 0);
  if (gm || sm) notes.push(`${gm} kişinin brüt maaşı, ${sm} kişinin SGK tutarı girilmemiş; personel maliyeti eksik hesaplanıyor (Personel ve maaş ekranı).`);
  return { findings, notes };
}

// ---------------------------------------------------------------- Mutabakat
const RECON_KINDS: Record<string, { severity: Severity; action: string; href: string; label: string }> = {
  POS_UNSETTLED: { severity: 'warning', action: 'Banka ekstresini yükleyip POS geçişini Gün sonu ekranında kaydedin.', href: '/gun-sonu', label: 'POS ile banka eşleşmedi' },
  INTERCO_MISMATCH: { severity: 'warning', action: 'Grup içi işlemler ekranında farkı ve yolda olan parayı kontrol edin.', href: '/grup-ici', label: 'Grup içi bakiye farkı' },
  SOURCE_STALE: { severity: 'info', action: 'Ekstre veya dışa aktarım dosyasını Veri aktarımı ekranından yükleyin.', href: '/aktarim', label: 'Güncel olmayan veri kaynağı' },
};

export async function reconciliationAgent(env: AgentEnv): Promise<AgentResult> {
  const findings: FindingDraft[] = [];
  const q = await env.data.reconciliation(env.ctx);
  for (const c of q.checks) {
    const r = RECON_KINDS[c.kind];
    if (!r) continue;
    findings.push(draft('RECONCILIATION', {
      fingerprint: `recon:${c.kind}:${c.businessId ?? '-'}:${short(c.title)}`, rule: c.kind,
      title: `${r.label}: ${untrusted(c.title, 120)}`, severity: r.severity, businessId: c.businessId ?? null, branchId: null,
      periodFrom: null, periodTo: env.today,
      reason: untrusted(c.title, 200), impact: c.amount, impactLabel: c.amount ? 'Fark / bekleyen tutar' : null,
      method: 'Kontrol ve mutabakat ekranının kontrol listesi (aynı kurallar).',
      sources: [{ label: 'Kontrol ve mutabakat', href: '/mutabakat' }, { label: r.label, href: r.href }], action: r.action,
    }));
  }
  for (const d of await env.data.pendingCountDiffs(env.ctx)) {
    findings.push(draft('RECONCILIATION', {
      fingerprint: `recon:count:${d.id}`, rule: 'CASH_COUNT_DIFF',
      title: `Onay bekleyen kasa sayım farkı: ${untrusted(d.title, 120)}`, severity: 'warning', businessId: d.businessId, branchId: d.branchId,
      periodFrom: null, periodTo: null, reason: 'Sayılan tutar defterdeki beklenen tutardan farklı. Fark, yetkili onaylamadan deftere yazılmaz.',
      impact: d.amount, impactLabel: 'Sayım farkı', method: 'Kasa sayımı: sayılan − beklenen (defter bakiyesi + önceki bekleyen farklar).',
      sources: [{ label: 'Kontrol ve mutabakat', href: '/mutabakat' }],
      action: 'Farkın nedenini şubeyle netleştirip onaylayın veya gerekçeyle reddedin (AI onay vermez).',
    }));
  }
  const y = core.addDays(env.today, -1);
  const de = await env.data.dayEnd(env.ctx, y);
  if (de.summary.cashMissing > 0) findings.push(draft('RECONCILIATION', {
    fingerprint: `recon:daycash:${y}`, rule: 'DAY_CASH_MISSING', title: `Dün ${de.summary.cashMissing} kasanın sayımı girilmedi`, severity: 'warning',
    businessId: null, branchId: null, periodFrom: y, periodTo: y, reason: `${dayTr(y)} günü hareketi olan kasaların sayımı yok; kasa farkı bilinmiyor.`,
    impact: null, impactLabel: null, method: 'Gün sonu ekranı: hareketi olan nakit hesapları ve sayım kayıtları.', sources: [{ label: 'Gün sonu', href: `/gun-sonu?tarih=${y}` }],
    action: 'Şubelerden sayımı alıp Gün sonu ekranında girin.',
  }));
  if (de.summary.statementsMissing > 0) findings.push(draft('RECONCILIATION', {
    fingerprint: `recon:daystmt:${y}`, rule: 'DAY_STATEMENT_MISSING', title: `${de.summary.statementsMissing} banka hesabının dünkü ekstresi yüklenmedi`, severity: 'info',
    businessId: null, branchId: null, periodFrom: y, periodTo: y, reason: 'Banka bakiyeleri ve POS geçişleri ekstre gelene kadar doğrulanamaz.',
    impact: null, impactLabel: null, method: 'Gün sonu ekranı: banka hesabı başına o güne kadar kapsayan aktarım.', sources: [{ label: 'Veri aktarımı', href: '/aktarim' }],
    action: 'Ekstreleri yükleyin.',
  }));
  const ic = await env.data.interco(env.ctx, core.addDays(env.today, -30), env.today);
  if (ic.candidates.length) findings.push(draft('RECONCILIATION', {
    fingerprint: `recon:interco:${env.month}`, rule: 'INTERCO_CANDIDATES', title: `${ic.candidates.length} olası firmalar arası virman eşleştirme bekliyor`, severity: 'warning',
    businessId: null, branchId: null, periodFrom: core.addDays(env.today, -30), periodTo: env.today,
    reason: 'Bir firmada ödeme, diğerinde tahsilat olarak görünen aynı tutar eşleştirilmezse grup toplamında sahte gelir ve gider oluşur.',
    impact: core.sum(ic.candidates.map((c) => c.out.amount)).toFixed(2), impactLabel: 'Eşleştirilmemiş tutar', method: 'Grup içi işlemler ekranının öneri kuralı.',
    sources: [{ label: 'Grup içi işlemler', href: '/grup-ici' }], action: 'Önerileri onaylayın veya "Eşleşme değil" deyin.',
  }));
  return { findings, notes: [] };
}

// ---------------------------------------------------------------- Belge Denetçisi
export async function documentAgent(env: AgentEnv): Promise<AgentResult> {
  const findings: FindingDraft[] = [];
  const notes: string[] = [];
  for (const mm of [env.lastMonth, env.month]) {
    const docs = await env.data.missingDocs(env.ctx, `${mm}-01`, mm === env.month ? env.today : monthEnd(mm));
    const by = new Map<string, typeof docs>();
    for (const d of docs) by.set(d.businessId, [...(by.get(d.businessId) ?? []), d]);
    for (const [businessId, list] of by) {
      const payroll = list.some((d) => d.employeeId);
      findings.push(draft('DOCUMENT', {
        fingerprint: `doc:missing:${businessId}:${mm}`, rule: 'MISSING_DOCUMENTS',
        title: `${env.names.business.get(businessId) ?? 'İşletme'}: ${monthTr(mm)} ayında ${list.length} kayıtta belge eksik`,
        severity: mm === env.lastMonth ? 'warning' : 'info', businessId, branchId: null, periodFrom: `${mm}-01`, periodTo: monthEnd(mm),
        reason: `Gider, ödeme ve veresiye kayıtlarında fatura veya dekont eklenmemiş (faturasız işaretli kayıtlar hariç). Toplam ${tl(core.sum(list.map((d) => d.amount.toString())).toFixed(2))}.`,
        impact: core.sum(list.map((d) => d.amount.toString())).toFixed(2), impactLabel: 'Belgesiz kayıt tutarı',
        method: 'Eksik belgeler ekranıyla aynı kural.', sources: [{ label: 'Eksik belgeler', href: `/belgeler?ay=${mm}` }],
        action: 'Belgeleri ilgili kayda ekleyin; belgesi olmayan nakit işlemi ise kaydı "faturasız" olarak girin.',
        audience: payroll ? 'PAYROLL' : 'ALL',
      }));
    }
  }
  const q = await env.data.reconciliation(env.ctx);
  for (const c of q.checks.filter((x) => x.kind === 'EXPENSE_OVERDUE' || x.kind === 'EINVOICE_PENDING')) {
    findings.push(draft('DOCUMENT', {
      fingerprint: `doc:${c.kind}:${c.businessId ?? '-'}:${short(c.title)}`, rule: c.kind === 'EXPENSE_OVERDUE' ? 'EXPECTED_INVOICE' : 'EINVOICE_PENDING',
      title: c.kind === 'EXPENSE_OVERDUE' ? `Beklenen fatura gelmedi: ${untrusted(c.title, 120)}` : `Onay bekleyen e-Fatura: ${untrusted(c.title, 120)}`,
      severity: 'info', businessId: c.businessId ?? null, branchId: null, periodFrom: null, periodTo: env.today,
      reason: c.kind === 'EXPENSE_OVERDUE' ? 'Masraf kartının vadesi geçti ama faturası veya ödemesi kaydedilmedi; gider eksik görünür.' : 'Gelen fatura 3 günden uzun süredir kayda alınmadı; borç ve gider eksik görünür.',
      impact: c.amount, impactLabel: c.amount ? 'Beklenen tutar' : null, method: 'Kontrol ve mutabakat kontrol listesi.',
      sources: [{ label: c.kind === 'EXPENSE_OVERDUE' ? 'Masraf kartları' : 'e-Fatura', href: c.kind === 'EXPENSE_OVERDUE' ? '/masraf-kartlari' : '/e-fatura' }],
      action: c.kind === 'EXPENSE_OVERDUE' ? 'Faturayı tedarikçiden isteyip girin.' : 'e-Faturayı inceleyip kaydedin.',
    }));
  }
  const rcp = await env.data.receiptsWithoutInvoice(env.ctx);
  const rb = new Map<string, typeof rcp>();
  for (const r of rcp) rb.set(r.businessId, [...(rb.get(r.businessId) ?? []), r]);
  for (const [businessId, list] of rb) findings.push(draft('DOCUMENT', {
    fingerprint: `doc:receipt:${businessId}:${env.month}`, rule: 'RECEIPT_WITHOUT_INVOICE',
    title: `${env.names.business.get(businessId) ?? 'İşletme'}: ${list.length} mal kabulünün faturası gelmedi`, severity: 'info', businessId, branchId: null,
    periodFrom: list[0].receivedDate, periodTo: env.today, reason: `En eskisi ${dayTr(list[0].receivedDate)} tarihli; 7 günden uzun süredir faturayla eşleşmedi.`,
    impact: null, impactLabel: null, method: 'Mal kabulü ile e-Fatura satır eşleştirmesi; eşleşen satırı olmayan kabuller.',
    sources: [{ label: 'Mal kabulü', href: '/mal-kabul' }], action: 'Tedarikçiden faturayı isteyin; gelen faturayı mal kabulüyle eşleştirin.',
  }));
  const min = env.minEffect.times(RULES.monthlyEffectFactor).toFixed(2);
  const unexplained = await env.data.unexplainedPayments(env.ctx, core.addDays(env.today, -60), env.today, min);
  const ub = new Map<string, typeof unexplained>();
  for (const u of unexplained) ub.set(u.businessId, [...(ub.get(u.businessId) ?? []), u]);
  for (const [businessId, list] of ub) findings.push(draft('DOCUMENT', {
    fingerprint: `doc:unexplained:${businessId}:${env.month}`, rule: 'UNEXPLAINED_PAYMENT',
    title: `${env.names.business.get(businessId) ?? 'İşletme'}: ${list.length} açıklamasız ödeme`, severity: 'warning', businessId, branchId: null,
    periodFrom: core.addDays(env.today, -60), periodTo: env.today,
    reason: `Son 60 günde karşı tarafı ve açıklaması olmayan, ${tl(min)} ve üzeri ${list.length} ödeme/gider kaydı var. Toplam ${tl(core.sum(list.map((u) => u.amount)).toFixed(2))}.`,
    impact: core.sum(list.map((u) => u.amount)).toFixed(2), impactLabel: 'Açıklamasız tutar',
    method: 'Ödeme ve gider kayıtları: cari yok, açıklama boş, transfer/kira/kredi/maaş/masraf kartı bağlantısı yok.',
    sources: list.slice(0, 5).map((u, i) => ({ label: `Kayıt ${i + 1} (${dayTr(u.date)})`, href: `/kaynak?yevmiye=${u.journalId}` })),
    details: { journals: list.map((u) => u.journalId) },
    action: 'Kayıtlara karşı taraf ve açıklama ekleyin (düzeltme gerekçesiyle).',
  }));
  const dupDocs = await env.data.duplicateDocuments(env.ctx);
  if (dupDocs.length) findings.push(draft('DOCUMENT', {
    fingerprint: `doc:duplicate:${env.month}`, rule: 'DUPLICATE_DOCUMENT', title: `${dupDocs.length} belge daha önce yüklenen bir belgeye benziyor`, severity: 'info',
    businessId: null, branchId: null, periodFrom: null, periodTo: env.today, reason: 'Şube belgelerinde aynı veya benzer belge işaretlenmiş ve kaldırılmamış.',
    impact: null, impactLabel: null, method: 'Şube belgesi yüklenirken yapılan benzer belge kontrolü (tarih, toplam, belge no, VKN).',
    sources: [{ label: 'Şube belgeleri', href: '/sube-belgeleri' }], action: 'Belgeleri karşılaştırıp mükerrer olanı gerekçeyle kaldırın.',
  }));
  return { findings, notes };
}

// ---------------------------------------------------------------- Kârlılık
export async function profitabilityAgent(env: AgentEnv): Promise<AgentResult> {
  const findings: FindingDraft[] = [];
  const notes: string[] = [];
  const L = env.lastMonth;
  for (const businessId of env.names.business.keys()) {
    const r = await env.data.profitability(env.ctx, businessId, L);
    for (const b of r.branches) {
      const where = unitName(env, businessId, b.branchId);
      if (b.cogsMissing) {
        findings.push(draft('PROFITABILITY', {
          fingerprint: `profit:nocost:${businessId}:${b.branchId}:${L}`, rule: 'COST_MISSING',
          title: `${where}: ${monthTr(L)} satışı var, maliyet kaydı yok; kâr kesin değil`, severity: 'info', businessId, branchId: b.branchId,
          periodFrom: `${L}-01`, periodTo: monthEnd(L), reason: `Net satış ${tl(b.revenue)}; satılan malın maliyeti girilmemiş. Bu birimin kârı olduğundan yüksek görünür.`,
          impact: null, impactLabel: null, method: 'Şube kârlılığı raporu: satış > 0 ve satılan mal maliyeti = 0.',
          sources: [{ label: 'Şube kârlılığı', href: `/sube-karliligi?ay=${L}&isletme=${businessId}` }], action: 'Mal alış faturalarını veya maliyet kayıtlarını girin.',
        }));
        continue;
      }
      if (m(b.directResult).lt(0)) findings.push(draft('PROFITABILITY', {
        fingerprint: `profit:loss:${businessId}:${b.branchId}:${L}`, rule: 'BRANCH_LOSS',
        title: `${where}: ${monthTr(L)} ayında ${tl(m(b.directResult).abs().toFixed(2))} zarar`, severity: 'warning', businessId, branchId: b.branchId,
        periodFrom: `${L}-01`, periodTo: monthEnd(L),
        reason: `Net satış ${tl(b.revenue)}, satılan mal maliyeti ${tl(b.cogs)}, faaliyet gideri ${tl(b.opex)}. ${b.allocated !== null ? `Ortak gider payıyla sonuç ${tl(b.resultAfter!)}.` : 'Ortak gider payı dahil değil.'}`,
        impact: b.directResult, impactLabel: 'Doğrudan sonuç', method: 'Şube kârlılığı raporu (yönetimsel sonuç = net satış − SMM − faaliyet gideri).',
        sources: [{ label: 'Şube kârlılığı', href: `/sube-karliligi?ay=${L}&isletme=${businessId}` }],
        action: 'Gider kalemlerini ve satış eğilimini inceleyin; zarar sürüyorsa çalışma saatleri, fiyat ve personel planını değerlendirin.',
      }));
    }
  }
  for (const a of await env.data.activities(env.ctx, `${L}-01`, monthEnd(L))) {
    const res = a.metrics.managementResult;
    if (res.value === null || m(res.value).gte(0)) continue;
    findings.push(draft('PROFITABILITY', {
      fingerprint: `profit:activity:${a.activityId}:${L}`, rule: 'ACTIVITY_LOSS',
      title: `${untrusted(a.name, 60)} faaliyeti ${monthTr(L)} ayında zararda${res.status === 'final' ? '' : ' (geçici)'}`, severity: res.status === 'final' ? 'warning' : 'info',
      businessId: null, branchId: null, periodFrom: `${L}-01`, periodTo: monthEnd(L),
      reason: `Yönetimsel sonuç ${tl(res.value)}.${res.status === 'final' ? '' : ` Kesin değil: ${res.note ?? 'bazı kaynaklar eksik'}.`}`,
      impact: res.value, impactLabel: 'Yönetimsel sonuç', method: 'Grup paneliyle aynı hesap, faaliyet filtresiyle.',
      sources: [{ label: 'Grup Finans Paneli', href: `/panel?faaliyet=${a.activityId}` }], action: 'Faaliyetin gelir ve giderlerini ayrıntılı inceleyin.',
    }));
  }
  if (!findings.length) notes.push(`${monthTr(L)} ayında zarar eden şube veya faaliyet görülmedi (maliyet verisi eksik birimler ayrıca belirtilir).`);
  return { findings, notes };
}

// ---------------------------------------------------------------- Finans Direktörü
const DIRECTOR_KEYS = new Set(['CLOSING', 'REVIEW', 'AP_OVERDUE', 'AR_OVERDUE', 'LOAN_OVERDUE', 'RENT_OVERDUE', 'RENT_NOT_ACCRUED', 'PRICE_ALERT']);

export async function directorAgent(env: AgentEnv): Promise<AgentResult> {
  const findings: FindingDraft[] = [];
  const b = await env.data.brief(env.ctx);
  for (const i of b.items.filter((x) => DIRECTOR_KEYS.has(x.key) && x.key !== 'PRICE_ALERT')) {
    findings.push(draft('DIRECTOR', {
      fingerprint: `director:${i.key}:${env.month}`, rule: i.key, title: i.title, severity: i.severity,
      businessId: null, branchId: null, periodFrom: `${env.month}-01`, periodTo: env.today,
      reason: i.reason, impact: i.amount, impactLabel: i.amount ? 'Tutar' : null, method: `Günlük yönetici özeti kuralı (${i.source}).`,
      sources: [{ label: i.source, href: i.href }], action: i.action,
    }));
  }
  const p = await env.data.monthPanel(env.ctx, env.month);
  const missing = (p.coverage as { missingSources?: string[] }).missingSources ?? [];
  if (missing.length) findings.push(draft('DIRECTOR', {
    fingerprint: `director:coverage:${env.month}`, rule: 'DATA_COVERAGE', title: `Bu ayın rakamlarında ${missing.length} veri kaynağı eksik`, severity: 'info',
    businessId: null, branchId: null, periodFrom: `${env.month}-01`, periodTo: env.today,
    reason: `Eksik kaynaklar: ${missing.slice(0, 5).map((s) => untrusted(s, 60)).join(', ')}. Bu kaynaklardan gelen rakamlar sıfır sayılmaz; sonuç geçicidir.`,
    impact: null, impactLabel: null, method: 'Grup paneli kapsam denetimi.', sources: [{ label: 'Veri sağlığı', href: '/panel#veri-sagligi' }],
    action: 'Eksik ekstre ve dosyaları yükleyin.',
  }));
  return { findings, notes: [] };
}

export const AGENT_FN: Record<AgentKey, (env: AgentEnv) => Promise<AgentResult>> = {
  CASHFLOW: cashflowAgent,
  EXPENSE: expenseAgent,
  PURCHASE: purchaseAgent,
  PERSONNEL: personnelAgent,
  RECONCILIATION: reconciliationAgent,
  DOCUMENT: documentAgent,
  PROFITABILITY: profitabilityAgent,
  DIRECTOR: directorAgent,
};
