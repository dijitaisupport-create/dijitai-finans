import type { Tx } from './prisma.service';
import { storageUsageBytes } from './quota';

/**
 * Paket 10.1 — müşteri dosya alanı envanteri. Uygulamanın kalıcı sakladığı tüm müşteri dosyaları PostgreSQL içindedir
 * (nesne deposu veya sunucu diski kullanılmaz). Bu rapor yalnız sayı ve bayt döndürür; dosya adı, içerik veya kişi bilgisi
 * döndürmez. RLS nedeniyle yalnız işlemdeki müşterinin satırları görülür.
 */
const CATEGORY_LABEL: Record<string, string> = {
  FATURA: 'Fatura PDF ve fotoğrafları (şube)',
  INVOICE: 'Fatura belgeleri (merkez kaydına ekli)',
  FIS: 'Fiş fotoğrafları',
  RECEIPT: 'Fiş ve dekontlar (merkez kaydına ekli)',
  DEKONT: 'Dekontlar',
  Z_RAPORU: 'Z raporları',
  POS_SLIP: 'POS gün sonu belgeleri',
  IRSALIYE: 'İrsaliye ve sevk belgeleri',
  DIGER: 'Diğer belgeler',
  OTHER: 'Diğer belgeler (merkez kaydına ekli)',
};

/** Kalıcı dosya saklamayan akışlar: rapor bunları "saklanmıyor" olarak açıkça listeler */
export const NOT_STORED = [
  { key: 'einvoice_xml', label: 'e-Fatura XML dosyaları', note: 'XML okunur, yalnız ayrıştırılan alanlar ve dosya özeti (sha256) saklanır; dosyanın kendisi saklanmaz.' },
  { key: 'import_files', label: 'CSV/XLSX aktarım dosyaları', note: 'Satırlar ve dosya özeti saklanır; dosyanın kendisi saklanmaz.' },
  { key: 'ocr_lab', label: 'OCR Test Merkezi görselleri', note: 'Bellekte okunur, kaydedilmez (OCR kapalı).' },
  { key: 'staff_docs', label: 'Personel özlük belgeleri', note: 'Bu sürümde personel belge yükleme yok.' },
  { key: 'custody_docs', label: 'Zimmet belgeleri', note: 'Zimmet yalnız ad listesi; dosya yüklenmez.' },
  { key: 'company_logo', label: 'Şirket ve şube logoları', note: 'Yalnız Dijitai Pass kart logosu (işletme başına bir) saklanır; ayrı şube logosu yok.' },
];

export interface StorageReport {
  categories: { key: string; label: string; files: number; bytes: number; removedFiles: number; removedBytes: number }[];
  leaveAttachments: { files: number; bytes: number };
  passLogos: { files: number; bytes: number };
  totals: { physicalBytes: number; uniqueBytes: number; duplicateBytes: number };
  integrity: { missingContent: number; orphanContent: number; sizeMismatch: number };
  failedUploads30d: { code: string; count: number }[];
  notStored: typeof NOT_STORED;
}

export async function storageReport(tx: Tx): Promise<StorageReport> {
  const cats = await tx.$queryRaw<{ cat: string; removed: boolean; n: number; bytes: bigint }[]>`
    SELECT coalesce("docType", kind::text) AS cat, ("removedAt" IS NOT NULL) AS removed, count(*)::int AS n, coalesce(sum(size), 0)::bigint AS bytes
    FROM document GROUP BY 1, 2`;
  const byKey = new Map<string, StorageReport['categories'][number]>();
  for (const r of cats) {
    const c = byKey.get(r.cat) ?? { key: r.cat, label: CATEGORY_LABEL[r.cat] ?? 'Diğer belgeler', files: 0, bytes: 0, removedFiles: 0, removedBytes: 0 };
    c.files += r.n;
    c.bytes += Number(r.bytes);
    if (r.removed) { c.removedFiles += r.n; c.removedBytes += Number(r.bytes); }
    byKey.set(r.cat, c);
  }
  const [la] = await tx.$queryRaw<{ n: number; bytes: bigint }[]>`SELECT count(*)::int AS n, coalesce(sum(size), 0)::bigint AS bytes FROM leave_attachment`;
  const [lg] = await tx.$queryRaw<{ n: number; bytes: bigint }[]>`SELECT count(*)::int AS n, coalesce(sum(octet_length("passLogo")), 0)::bigint AS bytes FROM business WHERE "passLogo" IS NOT NULL`;
  const [integ] = await tx.$queryRaw<{ missing: number; orphan: number; mismatch: number }[]>`
    SELECT (SELECT count(*)::int FROM document d WHERE NOT EXISTS (SELECT 1 FROM document_content c WHERE c."documentId" = d.id)) AS missing,
           (SELECT count(*)::int FROM document_content c WHERE NOT EXISTS (SELECT 1 FROM document d WHERE d.id = c."documentId")) AS orphan,
           (SELECT count(*)::int FROM document d JOIN document_content c ON c."documentId" = d.id WHERE octet_length(c.data) <> d.size)
         + (SELECT count(*)::int FROM leave_attachment WHERE octet_length(content) <> size) AS mismatch`;
  const since = new Date(Date.now() - 30 * 86400_000);
  const failed = await tx.$queryRaw<{ code: string; n: number }[]>`
    SELECT coalesce(data->>'code', 'BILINMIYOR') AS code, count(*)::int AS n FROM audit_log
    WHERE action = 'document.upload_failed' AND "createdAt" >= ${since} GROUP BY 1 ORDER BY 2 DESC`;
  const docBytes = [...byKey.values()].reduce((s, c) => s + c.bytes, 0);
  const physical = docBytes + Number(la.bytes) + Number(lg.bytes);
  const unique = await storageUsageBytes(tx);
  return {
    categories: [...byKey.values()].sort((a, b) => b.bytes - a.bytes),
    leaveAttachments: { files: la.n, bytes: Number(la.bytes) },
    passLogos: { files: lg.n, bytes: Number(lg.bytes) },
    totals: { physicalBytes: physical, uniqueBytes: unique, duplicateBytes: Math.max(0, physical - unique) },
    integrity: { missingContent: integ.missing, orphanContent: integ.orphan, sizeMismatch: integ.mismatch },
    failedUploads30d: failed.map((f) => ({ code: f.code, count: f.n })),
    notStored: NOT_STORED,
  };
}
