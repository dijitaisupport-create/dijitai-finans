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
  const plan = await tx.tenantPlan.findFirst();
  const limit = plan?.[FIELD[kind]] ?? null;
  if (limit == null) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('quota:' || current_setting('app.tenant_id')), ${KIND_NO[kind]}::int)`;
  if (kind === 'documentMb') {
    const total = (await storageUsageBytes(tx)) + (opts.addBytes ?? 0);
    if (total > limit * 1024 * 1024) {
      throw new DomainError(`Belge alanı sınırına ulaşıldı (${limit} MB). Mevcut belgeleriniz korunur ve açılabilir; yeni belge eklemek için Dijitai ile görüşün.`, 'QUOTA_EXCEEDED', 422, { kind, limit });
    }
    return;
  }
  const used = await quotaUsage(tx, kind);
  if (used + (opts.add ?? 1) > limit) {
    throw new DomainError(`${QUOTA_LABEL[kind]} sınırına ulaşıldı (${used}/${limit}). Lisansı genişletmek için Dijitai ile görüşün.`, 'QUOTA_EXCEEDED', 422, { kind, used, limit });
  }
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
  return { planName: plan?.planName ?? null, validUntil, expired: validUntil != null && validUntil < today, items };
}
