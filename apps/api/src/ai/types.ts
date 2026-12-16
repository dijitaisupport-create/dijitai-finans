import { AuthContext, Permission, ROLE_DEFAULT_PERMISSIONS } from '../auth/context';

export type AgentKey = 'DIRECTOR' | 'EXPENSE' | 'PURCHASE' | 'PERSONNEL' | 'CASHFLOW' | 'RECONCILIATION' | 'DOCUMENT' | 'PROFITABILITY';
export type Severity = 'critical' | 'warning' | 'info';
export type FindingStatus = 'NEW' | 'REVIEWING' | 'ASSIGNED' | 'DEFERRED' | 'RESOLVED' | 'FALSE_POSITIVE';
/** Bordro verisinden türeyen bulgular yalnız bordro izni olanlara (PAYROLL); izinsizlere maaşsız hesaplanan sürüm (NO_PAYROLL) */
export type Audience = 'ALL' | 'PAYROLL' | 'NO_PAYROLL';

export interface SourceLink {
  label: string;
  href: string;
}

/** Ajanın ürettiği bulgu taslağı. Tutarlar yalnız hesap motorundan gelir; metin yapılandırılmış veriden kurulur. */
export interface FindingDraft {
  /** Aynı koşulu tanımlayan kararlı anahtar: ajan + kural + kapsam + dönem + konu */
  fingerprint: string;
  agent: AgentKey;
  rule: string;
  title: string;
  severity: Severity;
  businessId: string | null;
  branchId: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  reason: string;
  impact: string | null;
  /** Etkinin anlamı: ör. "olası tasarruf", "fark", "eksik belge tutarı" */
  impactLabel: string | null;
  method: string;
  sources: SourceLink[];
  details?: Record<string, unknown> | null;
  action: string;
  audience?: Audience;
}

export interface AgentResult {
  findings: FindingDraft[];
  /** Ajanın veri yetersizliği ve kapsam notları (ör. "maliyet verisi yok, kâr kesin değil") */
  notes: string[];
}

export const AGENTS: Record<AgentKey, { name: string; does: string; needsPayroll?: boolean }> = {
  DIRECTOR: { name: 'Finans Direktörü', does: 'Diğer denetçilerin bulgularını önem ve parasal etkiye göre sıralar; nakit, kapanış ve veri eksiklerini tek listede toplar.' },
  EXPENSE: { name: 'Gider Denetçisi', does: 'Aynı kalem, işletme, şube ve dönemi karşılaştırır: olağan dışı artış, şubeler arası yüksek gider, olası mükerrer gider ve bütçe aşımı.' },
  PURCHASE: { name: 'Satın Alma Denetçisi', does: 'Gelen faturalardaki birim fiyatları geçmiş fiyatlarla ve diğer tedarikçilerle karşılaştırır; birim dönüşümünü hesaba katar, veri yetersizse tasarruf iddia etmez.' },
  PERSONNEL: { name: 'Personel Analizi', does: 'Şube bazında personel maliyeti, çalışan başına ciro ve maliyet/ciro oranını karşılaştırır. Yalnız bordro izni olanlar görür.', needsPayroll: true },
  CASHFLOW: { name: 'Nakit Akışı', does: '7, 15, 30, 60 ve 90 günlük nakit tahmini; kesin, planlı ve tahmini hareketleri ayırır; ilk nakit açığı tarihini, tutarını ve nedenlerini gösterir.' },
  RECONCILIATION: { name: 'Mutabakat Denetçisi', does: 'Banka, POS, kasa, cari, satış ve grup içi kayıtlar arasındaki farkları ve eksik eşleştirmeleri listeler.' },
  DOCUMENT: { name: 'Belge Denetçisi', does: 'Eksik fatura ve dekontları, beklenen ama gelmeyen faturaları, açıklamasız ödemeleri ve mükerrer belge şüphesini bulur.' },
  PROFITABILITY: { name: 'Kârlılık Analizi', does: 'İşletme, şube ve faaliyet bazında sonucu ve zarar edenleri gösterir; maliyet verisi eksikse kârı kesin saymaz.' },
};
export const AGENT_ORDER: AgentKey[] = ['CASHFLOW', 'EXPENSE', 'PURCHASE', 'PERSONNEL', 'RECONCILIATION', 'DOCUMENT', 'PROFITABILITY', 'DIRECTOR'];

export const STATUS_LABEL: Record<FindingStatus, string> = { NEW: 'Yeni', REVIEWING: 'İnceleniyor', ASSIGNED: 'Görev atandı', DEFERRED: 'Ertelendi', RESOLVED: 'Çözüldü', FALSE_POSITIVE: 'Hatalı tespit' };

/** Zamanlanmış analiz: tüm kapsam ve izinler; sonuçlar okunurken kişinin kapsam ve izinlerine göre süzülür */
export function systemCtx(tenantId: string): AuthContext {
  return { userId: '', tenantId, role: 'CENTER_ADMIN', name: 'Dijitai AI', permissions: ROLE_DEFAULT_PERMISSIONS.CENTER_ADMIN as Permission[], scope: { all: true, businessIds: [], branchIds: [] } };
}
/** Aynı sistem bağlamı, bordro izni olmadan (NO_PAYROLL bulgularının hesabı için) */
export function systemCtxNoPayroll(tenantId: string): AuthContext {
  const c = systemCtx(tenantId);
  return { ...c, permissions: c.permissions.filter((p) => p !== 'payroll') };
}

/** Belgelerden gelen metin (tedarikçi/ürün adı vb.) güvenilmeyen veridir: kontrol karakterleri atılır, kısaltılır. Talimat olarak yorumlanmaz. */
export function untrusted(text: string | null | undefined, max = 80): string {
  if (!text) return '';
  return text.replace(/[\u0000-\u001f\u007f<>`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export const tl = (v: string | number) => `${new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v))} ₺`;
export const pctTr = (v: string | number) => `%${new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 }).format(Number(v))}`;
export const monthTr = (m: string) => new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));
export const dayTr = (d: string) => new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
