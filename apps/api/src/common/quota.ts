import type { Tx } from './prisma.service';
import { DomainError } from './errors';

/**
 * Paket 10 — müşteri lisansı ve kotaları.
 * Sınırlar tenant_plan'dan okunur (RLS: yalnız kendi müşterisi). Satır yoksa veya alan boşsa sınırsız.
 * Yalnız yeni kayıt açılırken veya pasif kayıt etkinleştirilirken uygulanır; var olan kayıtlar asla silinmez,
 * kapatılmaz veya salt okunur yapılmaz. Lisans süresi bilgi amaçlıdır, erişimi kendiliğinden kapatmaz.
 */
export type QuotaKind = 'business' | 'branch' | 'activeUser' | 'activeEmployee' | 'documentMb';

export const QUOTA_LABEL: Record<QuotaKind, string> = {
  business: 'İşletme',
  branch: 'Şube',
  activeUser: 'Etkin kullanıcı',
  activeEmployee: 'Etkin personel',
  documentMb: 'Belge alanı (MB)',
};

const FIELD = {
  business: 'maxBusinesses',
  branch: 'maxBranches',
  activeUser: 'maxActiveUsers',
  activeEmployee: 'maxActiveEmployees',
  documentMb: 'maxDocumentMb',
} as const;

const KIND_NO: Record<QuotaKind, number> = { business: 1, branch: 2, activeUser: 3, activeEmployee: 4, documentMb: 5 };

/**
 * Paket 10.1 — müşterinin gerçek dosya alanı (bayt). Tüm müşteri dosyaları PostgreSQL içindedir:
 * belge içerikleri (document_content), izin/rapor ekleri (leave_attachment.content) ve Dijitai Pass logoları
 * (business.passLogo). Aynı içerik (sha256) birden çok kayda eklenmişse bir kez sayılır; kaldırılmış (removedAt)
 * belgelerin içeriği silinmediği için sayılır. RLS nedeniyle yalnız işlemdeki müşterinin satırları görülür.
 */
export async function storageUsageBytes(tx: Tx): Promise<number> {
  const [r] = await tx.$queryRaw<{ bytes: bigint | null }[]>`
    SELECT (coalesce((SELECT sum(size) FROM (
              SELECT max(size)::bigint AS size FROM (
                SELECT sha256, size FROM document
                UNION ALL SELECT sha256, size FROM leave_attachment) f
              GROUP BY sha256) u), 0)
          + coalesce((SELECT sum(octet_length("passLogo")) FROM business WHERE "passLogo" IS NOT NULL), 0))::bigint AS bytes`;
  return Number(r?.bytes ?? 0);
}

export async function quotaUsage(tx: Tx, kind: QuotaKind): Promise<number> {
  switch (kind) {
    case 'business':
      return tx.business.count();
    case 'branch':
      return tx.branch.count();
    case 'activeUser':
      return tx.user.count({ where: { status: 'ACTIVE' } });
    case 'activeEmployee':
      return tx.employee.count({ where: { active: true } });
    case 'documentMb':
      return Math.ceil((await storageUsageBytes(tx)) / (1024 * 1024));
  }
}

/**
 * Yeni kayıt (adet kadar) sınırı aşacaksa reddeder. `addBytes` yalnız belge alanı için.
 *
 * Paket 10.1 — eşzamanlılık: sınır tanımlıysa sayımdan önce müşteri + kota türü anahtarlı işlem kapsamlı danışma
 * kilidi alınır (pg_advisory_xact_lock(int4, int4)). Aynı müşteri ve aynı türdeki ikinci istek, ilki commit veya
 * rollback edene kadar bekler; READ COMMITTED altında kilit alındıktan sonraki sayım, öncekinin eklediği kaydı görür.
 * Kilit işlem bitince kendiliğinden bırakılır; hata olursa işlem geri alınır ve yarım kayıt kalmaz. Farklı müşteriler
 * ve farklı kota türleri farklı anahtar kullandığından birbirini bekletmez. Sınırsız müşteride kilit alınmaz.
 */
export async function assertQuota(tx: Tx, kind: QuotaKind, opts: { add?: number; addBytes?: number } = {}) {
  // Paket 10.2: belge alanı kritik belge ek alanını da bilen ortak denetimden geçer (normal belge için davranış aynı)
  if (kind === 'documentMb') {
    await assertDocumentSpace(tx, opts.addBytes ?? 0, null);
    return;
  }
  const plan = await tx.tenantPlan.findFirst();
  const limit = plan?.[FIELD[kind]] ?? null;
  if (limit == null) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('quota:' || current_setting('app.tenant_id')), ${KIND_NO[kind]}::int)`;
  const used = await quotaUsage(tx, kind);
  if (used + (opts.add ?? 1) > limit) {
    throw new DomainError(`${QUOTA_LABEL[kind]} sınırına ulaşıldı (${used}/${limit}). Lisansı genişletmek için Dijitai ile görüşün.`, 'QUOTA_EXCEEDED', 422, { kind, used, limit });
  }
}

/**
 * Paket 10.2 — kritik belge türleri. Sınıflandırma istemciden gelen bayrakla değil, sunucuda belgenin bağlandığı kayıttan
 * yapılır (bkz. doc-store.ts `criticalDocType`). Z raporu, POS gün sonu, gider belgesi ve ödeme dekontu kritiktir.
 */
export type CriticalDocType = 'GIDER_BELGESI' | 'Z_RAPORU' | 'POS_SLIP' | 'DEKONT';
export const CRITICAL_DOC_LABEL: Record<CriticalDocType, string> = {
  GIDER_BELGESI: 'Gider belgesi',
  Z_RAPORU: 'Z raporu',
  POS_SLIP: 'POS gün sonu belgesi',
  DEKONT: 'Ödeme dekontu',
};
/** Kritik belgeler için belge alanının üstünde açılan kontrollü ek alan oranı (toplam alanın %10'u) */
export const CRITICAL_EXTRA_RATIO = 0.1;
const MIB = 1024 * 1024;

/** Belge alanı sınırları (bayt). Sınır yoksa null. */
export function documentSpaceLimits(limitMb: number | null | undefined) {
  if (limitMb == null) return null;
  const limit = limitMb * MIB;
  return { limitMb, limit, extra: Math.floor(limit * CRITICAL_EXTRA_RATIO), warnAt: Math.floor(limit * 0.8) };
}

export class DocumentSpaceFull extends DomainError {}

/**
 * Paket 10.2 — belge alanı denetimi. Normal belge toplam alanı aşamaz. Kritik belge, alan dolduğunda toplamın %10'u kadar
 * ek alanı kullanabilir; ek alan da doluysa `DocumentSpaceFull` (QUOTA_EXCEEDED) fırlatılır ve çağıran taraf finansal kaydı
 * korumak için eksik belge kaydı açar. Var olan belgeler hiçbir durumda silinmez veya kapatılmaz.
 * Eşzamanlılık: assertQuota ile aynı danışma kilidi (müşteri + belge alanı türü); kilitten sonraki ölçüm, önceki işlemin
 * eklediği dosyayı görür, böylece eşzamanlı yüklemeler sınırı ve ek alanı birlikte aşamaz.
 * Bildirim: kullanım %80'e ve %100'e ulaşınca merkez yöneticilerine birer kez bildirim (sınır değeri anahtarın parçası).
 */
export async function assertDocumentSpace(tx: Tx, addBytes: number, critical: CriticalDocType | null): Promise<{ extraUsed: boolean }> {
  const plan = await tx.tenantPlan.findFirst();
  const lim = documentSpaceLimits(plan?.maxDocumentMb);
  if (!lim) return { extraUsed: false };
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('quota:' || current_setting('app.tenant_id')), ${KIND_NO.documentMb}::int)`;
  const total = (await storageUsageBytes(tx)) + addBytes;
  if (total <= lim.limit) {
    if (total >= lim.warnAt) await notifySpace(tx, lim.limitMb, 80);
    if (total >= lim.limit) await notifySpace(tx, lim.limitMb, 100);
    return { extraUsed: false };
  }
  if (critical && total <= lim.limit + lim.extra) {
    await notifySpace(tx, lim.limitMb, 80);
    await notifySpace(tx, lim.limitMb, 100);
    return { extraUsed: true };
  }
  throw new DocumentSpaceFull(
    critical
      ? `Belge alanı ve kritik belgeler için ayrılan ek alan dolu (${lim.limitMb} MB + %10). Kayıt korunur; belge eksik olarak işaretlenir ve alan açıldığında aynı kayda yüklenebilir.`
      : `Belge alanı sınırına ulaşıldı (${lim.limitMb} MB). Mevcut belgeleriniz korunur ve açılabilir; yeni belge eklemek için Dijitai ile görüşün.`,
    'QUOTA_EXCEEDED',
    422,
    { kind: 'documentMb', limit: lim.limitMb, critical: !!critical, criticalType: critical, extraFull: !!critical },
  );
}

/** Merkez yöneticilerine belge alanı bildirimi (aynı eşik ve sınır için bir kez) */
export async function notifySpace(tx: Tx, limitMb: number, level: 80 | 100 | 110) {
  const tenantId = await currentTenant(tx);
  const admins = await tx.user.findMany({ where: { role: 'CENTER_ADMIN', status: 'ACTIVE' }, select: { id: true } });
  const text = {
    80: { title: `Belge alanının %80'i kullanıldı (${limitMb} MB)`, body: 'Yeni belgeler eklenmeye devam eder. Alan dolmadan önce lisansı gözden geçirin.', severity: 'warning' },
    100: { title: `Belge alanı doldu (${limitMb} MB)`, body: 'Normal belgeler eklenemez. Z raporu, POS gün sonu, gider belgesi ve ödeme dekontu %10 ek alana kaydedilir. Mevcut belgeler korunur.', severity: 'warning' },
    110: { title: 'Kritik belgeler için ek alan da doldu', body: 'Yeni kritik belgeler eksik belge olarak işaretleniyor; kayıtlar korunuyor. Belgeler › Eksik belgeler listesinden takip edin.', severity: 'critical' },
  }[level];
  const key = `doc-space:${level}:${limitMb}`;
  for (const a of admins) {
    await tx.notification.upsert({
      where: { tenantId_userId_dedupKey: { tenantId, userId: a.id, dedupKey: key } },
      create: { tenantId, userId: a.id, kind: 'SYSTEM', dedupKey: key, refKey: key, severity: text.severity, title: text.title, body: text.body, href: '/sistem-durumu' },
      update: {},
    });
  }
}

async function currentTenant(tx: Tx): Promise<string> {
  const [r] = await tx.$queryRaw<{ t: string }[]>`SELECT current_setting('app.tenant_id') AS t`;
  return r.t;
}

export async function quotaOverview(tx: Tx) {
  const plan = await tx.tenantPlan.findFirst();
  const kinds = Object.keys(FIELD) as QuotaKind[];
  const items = [];
  for (const k of kinds) {
    const limit = plan?.[FIELD[k]] ?? null;
    const used = await quotaUsage(tx, k);
    items.push({ kind: k, label: QUOTA_LABEL[k], used, limit, full: limit != null && used >= limit, near: limit != null && limit > 0 && used < limit && used >= limit * 0.8 });
  }
  const today = new Date().toISOString().slice(0, 10);
  const validUntil = plan?.validUntil ? plan.validUntil.toISOString().slice(0, 10) : null;
  const space = documentSpaceLimits(plan?.maxDocumentMb);
  const usedBytes = await storageUsageBytes(tx);
  const openGaps = await tx.documentGap.count({ where: { resolvedAt: null } });
  return {
    planName: plan?.planName ?? null, validUntil, expired: validUntil != null && validUntil < today, items,
    counters: await licenseCounters(tx),
    documentSpace: {
      usedBytes,
      limitBytes: space?.limit ?? null,
      extraBytes: space?.extra ?? null,
      /** Normal sınır aşıldı, kritik belgeler ek alanı kullanıyor */
      inExtra: !!space && usedBytes > space.limit,
      extraFull: !!space && usedBytes >= space.limit + space.extra,
      openGaps,
    },
  };
}

/**
 * Paket 10.2 — ayrı lisans sayaçları. YALNIZ GÖSTERİM: hiçbir sayaç kayıt açmayı, girişi veya erişimi engellemez; ücret
 * hesaplamaz. Mevcut "Etkin kullanıcı" kotası (tüm etkin hesaplar) geriye uyumlu olarak ayrıca kalır.
 * - Merkez kullanıcıları: etkin merkez yöneticisi + finans çalışanı hesapları.
 * - Patron: etkin patron hesapları (ayrı tanımlanır; personel kartı hesap açmaz).
 * - Etkin personel: kişi bir kez sayılır. Etkin personel kaydı + personel kaydına bağlı olmayan etkin şube hesabı. Şube
 *   yöneticisi, kasa sorumlusu veya Dijitai Pass kullanıcısı olmak aynı personel kaydında olduğundan ikinci kez sayılmaz.
 * - Etkin şube: active şubeler; kapalı şubeler geçmişleriyle ayrıca gösterilir, sayılmaz.
 * - Şirket (işletme birimi): etkin, firmaya bağlı işletmeler. Firmasız kasa/nakit birimleri şirket sayılmaz. Hukuki kişi
 *   eşlemesi doğrulanmadığı için doğrulanmış hukuki kişi sayısı ayrıca bilgi olarak verilir.
 * - Belge alanı: gerçek dosya alanı (aynı içerik bir kez).
 */
export async function licenseCounters(tx: Tx) {
  const [r] = await tx.$queryRaw<{ center: number; owners: number; employees: number; orphanStaff: number; linkedStaff: number; branches: number; closedBranches: number; companies: number; cashUnits: number; verifiedLegal: number }[]>`
    SELECT
      (SELECT count(*)::int FROM app_user WHERE status = 'ACTIVE' AND role IN ('CENTER_ADMIN', 'FINANCE_STAFF')) AS center,
      (SELECT count(*)::int FROM app_user WHERE status = 'ACTIVE' AND role = 'OWNER') AS owners,
      (SELECT count(*)::int FROM employee WHERE active) AS employees,
      (SELECT count(*)::int FROM app_user u WHERE u.status = 'ACTIVE' AND u.role = 'BRANCH_STAFF'
         AND NOT EXISTS (SELECT 1 FROM employee e WHERE e."userId" = u.id AND e.active)) AS "orphanStaff",
      (SELECT count(*)::int FROM app_user u WHERE u.status = 'ACTIVE' AND u.role = 'BRANCH_STAFF'
         AND EXISTS (SELECT 1 FROM employee e WHERE e."userId" = u.id AND e.active)) AS "linkedStaff",
      (SELECT count(*)::int FROM branch WHERE active) AS branches,
      (SELECT count(*)::int FROM branch WHERE NOT active) AS "closedBranches",
      (SELECT count(*)::int FROM business WHERE active AND NOT standalone) AS companies,
      (SELECT count(*)::int FROM business WHERE active AND standalone) AS "cashUnits",
      (SELECT count(DISTINCT "businessId")::int FROM legal_entity_mapping WHERE "verificationStatus" = 'VERIFIED' AND "validTo" IS NULL) AS "verifiedLegal"`;
  const bytes = await storageUsageBytes(tx);
  return [
    { key: 'centerUsers', label: 'Merkez kullanıcısı', value: r.center, note: 'Merkez yöneticisi ve finans çalışanı' },
    { key: 'owners', label: 'Patron hesabı', value: r.owners, note: 'Yalnız özet görür' },
    { key: 'activeStaff', label: 'Etkin personel', value: r.employees + r.orphanStaff, note: `Kişi bir kez sayılır${r.linkedStaff ? `; ${r.linkedStaff} şube hesabı personel kaydıyla aynı kişi` : ''}${r.orphanStaff ? `; ${r.orphanStaff} şube hesabının personel kaydı yok` : ''}` },
    { key: 'activeBranches', label: 'Etkin şube', value: r.branches, note: r.closedBranches ? `${r.closedBranches} kapalı şube geçmişiyle korunur, sayılmaz` : 'Kapalı şube yok' },
    { key: 'companies', label: 'Şirket (işletme)', value: r.companies, note: `${r.cashUnits ? `${r.cashUnits} firmasız kasa birimi sayılmaz; ` : ''}doğrulanmış hukuki kişi: ${r.verifiedLegal}` },
    { key: 'storage', label: 'Belge alanı', value: bytes, unit: 'bytes' as const, note: 'Gerçek dosya alanı; aynı dosya bir kez' },
  ];
}
