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
    case 'documentMb': {
      const r = await tx.document.aggregate({ _sum: { size: true } });
      return Math.ceil((r._sum.size ?? 0) / (1024 * 1024));
    }
  }
}

/**
 * Yeni kayıt (adet kadar) sınırı aşacaksa reddeder. `addBytes` yalnız belge alanı için.
 * Aynı işlem içinde sayım yapıldığından eşzamanlı iki istekte sınır en çok bir kayıt aşılabilir; ek kilit
 * kullanılmadı (sınır ticari bir eşik, finansal bütünlük kuralı değil).
 */
export async function assertQuota(tx: Tx, kind: QuotaKind, opts: { add?: number; addBytes?: number } = {}) {
  const plan = await tx.tenantPlan.findFirst();
  const limit = plan?.[FIELD[kind]] ?? null;
  if (limit == null) return;
  if (kind === 'documentMb') {
    const r = await tx.document.aggregate({ _sum: { size: true } });
    const total = (r._sum.size ?? 0) + (opts.addBytes ?? 0);
    if (total > limit * 1024 * 1024) {
      throw new DomainError(`Belge alanı sınırına ulaşıldı (${limit} MB). Lisansı genişletmek için Dijitai ile görüşün.`, 'QUOTA_EXCEEDED', 422, { kind, limit });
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
    items.push({ kind: k, label: QUOTA_LABEL[k], used, limit, full: limit != null && used >= limit });
  }
  const today = new Date().toISOString().slice(0, 10);
  const validUntil = plan?.validUntil ? plan.validUntil.toISOString().slice(0, 10) : null;
  return { planName: plan?.planName ?? null, validUntil, expired: validUntil != null && validUntil < today, items };
}
