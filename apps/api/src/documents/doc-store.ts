import * as core from '@dijitai-finans/core';
import { fileDigest } from '@dijitai-finans/core/import';
import { Prisma } from '../generated/prisma/client';
import { Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { assertDocumentSpace, CRITICAL_DOC_LABEL, CriticalDocType, DocumentSpaceFull, notifySpace } from '../common/quota';

export const MAX_DOC_BYTES = 10 * 1024 * 1024;
/** İzin verilen türler: içerik imzasına (magic bytes) göre doğrulanır, dosya uzantısına güvenilmez */
export const SIGNATURES: { mime: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  // Paket 09.4: iPhone HEIC/HEIF (okuma sırasında JPEG kopyaya çevrilir; orijinal saklanır)
  { mime: 'image/heic', ext: 'heic', test: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' && ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(b.subarray(8, 12).toString('latin1')) },
];
export const DOC_TYPES = ['FIS', 'FATURA', 'IRSALIYE', 'Z_RAPORU', 'POS_SLIP', 'DEKONT', 'DIGER'] as const;
/** Eski belge türü alanı (kind) ile yeni sınıf eşlemesi */
const KIND_OF: Record<core.DocType, 'INVOICE' | 'RECEIPT' | 'OTHER'> = { FIS: 'RECEIPT', FATURA: 'INVOICE', IRSALIYE: 'OTHER', Z_RAPORU: 'OTHER', POS_SLIP: 'RECEIPT', DEKONT: 'RECEIPT', DIGER: 'OTHER' };

export function safeFileName(original: string, ext: string): string {
  const decoded = Buffer.from(original, 'latin1').toString('utf8');
  return decoded.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 120) || `belge.${ext}`;
}

/**
 * Paket 10.2 — kritik belge sınıflandırması (sunucuda, belgenin bağlandığı kayda göre; istemci bayrağı kullanılmaz).
 * Masrafa bağlı veya masraf başlatan belge = gider belgesi. Vardiyaya bağlı Z raporu, POS gün sonu ve dekont kritiktir.
 * Teslimat fotoğrafı, irsaliye ve diğer belgeler normaldir.
 */
export function branchCriticalType(a: { branchExpenseId?: string | null; shiftId?: string | null; purpose?: 'expense' | null }, docType: core.DocType): CriticalDocType | null {
  if (a.branchExpenseId || a.purpose === 'expense') return 'GIDER_BELGESI';
  if (a.shiftId) {
    if (docType === 'Z_RAPORU') return 'Z_RAPORU';
    if (docType === 'POS_SLIP') return 'POS_SLIP';
    if (docType === 'DEKONT') return 'DEKONT';
  }
  return null;
}

/** Merkez kaydına eklenen belge: gider/maliyet hareketinin belgesi ve ödeme/avans dekontu kritiktir */
export function journalCriticalType(journalType: string): CriticalDocType | null {
  if (['EXPENSE', 'EXPENSE_ACCRUAL', 'COST', 'COST_ACCRUAL'].includes(journalType)) return 'GIDER_BELGESI';
  if (['PAYMENT', 'EMPLOYEE_ADVANCE'].includes(journalType)) return 'DEKONT';
  return null;
}

export interface GapTarget { businessId: string; branchId?: string | null; branchExpenseId?: string | null; shiftId?: string | null; journalId?: string | null }

/**
 * Paket 10.2 — belge alanı ve ek alan dolu olduğu için saklanamayan kritik belge için eksik belge kaydı. Aynı kayıt ve tür
 * için tek açık satır tutulur (tekrar denemeler yeni satır açmaz). Dosya, adı veya içeriği saklanmaz.
 */
export async function recordDocumentGap(tx: Tx, a: GapTarget & { tenantId: string; userId: string; docType: CriticalDocType; fileSize: number; limitMb?: number | null }) {
  const where = { branchExpenseId: a.branchExpenseId ?? null, shiftId: a.shiftId ?? null, journalId: a.journalId ?? null, docType: a.docType, resolvedAt: null };
  const open = await tx.documentGap.findFirst({ where });
  if (open) return { id: open.id, docType: open.docType as CriticalDocType, label: CRITICAL_DOC_LABEL[a.docType], createdAt: open.createdAt.toISOString(), repeated: true };
  // Belge alanı kilidi altında çalışır (aynı müşteride sıralı). Yine de tekil açık satır dizini çakışırsa işlem bozulmasın
  // diye ON CONFLICT DO NOTHING kullanılır ve var olan satır döner.
  const ins = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO document_gap ("tenantId", "businessId", "branchId", "branchExpenseId", "shiftId", "journalId", "docType", "fileSize", "createdById")
    VALUES (${a.tenantId}::uuid, ${a.businessId}::uuid, ${a.branchId ?? null}::uuid, ${a.branchExpenseId ?? null}::uuid, ${a.shiftId ?? null}::uuid, ${a.journalId ?? null}::uuid, ${a.docType}, ${a.fileSize}, ${a.userId}::uuid)
    ON CONFLICT DO NOTHING RETURNING id`;
  if (!ins.length) {
    const ex = await tx.documentGap.findFirstOrThrow({ where });
    return { id: ex.id, docType: a.docType, label: CRITICAL_DOC_LABEL[a.docType], createdAt: ex.createdAt.toISOString(), repeated: true };
  }
  const g = await tx.documentGap.findUniqueOrThrow({ where: { id: ins[0].id } });
  await tx.auditLog.create({ data: { tenantId: a.tenantId, userId: a.userId, action: 'document_gap.create', entity: 'document_gap', entityId: g.id, data: { docType: a.docType, size: a.fileSize, reason: 'QUOTA' } } });
  if (a.limitMb != null) await notifySpace(tx, a.limitMb, 110);
  return { id: g.id, docType: a.docType, label: CRITICAL_DOC_LABEL[a.docType], createdAt: g.createdAt.toISOString(), repeated: false };
}

/** Aynı kayda belge yüklenince açık eksik belge satırlarını kapatır */
export async function resolveDocumentGaps(tx: Tx, t: { branchExpenseId?: string | null; shiftId?: string | null; journalId?: string | null }, docType: CriticalDocType | null, documentId: string) {
  const or: Prisma.DocumentGapWhereInput[] = [];
  if (t.branchExpenseId) or.push({ branchExpenseId: t.branchExpenseId, docType: 'GIDER_BELGESI' });
  if (t.shiftId && docType) or.push({ shiftId: t.shiftId, docType });
  if (t.journalId) {
    or.push({ journalId: t.journalId });
    const exp = await tx.branchExpense.findMany({ where: { journalId: t.journalId }, select: { id: true } });
    if (exp.length) or.push({ branchExpenseId: { in: exp.map((e) => e.id) }, docType: 'GIDER_BELGESI' });
  }
  if (!or.length) return 0;
  const r = await tx.documentGap.updateMany({ where: { resolvedAt: null, OR: or }, data: { resolvedAt: new Date(), resolvedDocumentId: documentId } });
  return r.count;
}

/** Kritik belge için ek alan da dolu mu (eksik belge kaydı açılmalı mı); öyleyse sınır değerini döndürür */
export function criticalSpaceFull(err: unknown): { limitMb: number | null; docType: CriticalDocType } | null {
  if (!(err instanceof DocumentSpaceFull)) return null;
  const d = (err.getResponse() as { details?: { limit?: number; criticalType?: CriticalDocType | null } }).details;
  return d?.criticalType ? { limitMb: d.limit ?? null, docType: d.criticalType } : null;
}

export type DocumentGapInfo = Awaited<ReturnType<typeof recordDocumentGap>>;
export interface GapResult { gap: DocumentGapInfo }

/**
 * Eksik belge kaydı işlemle birlikte kaydedildikten sonra kullanıcıya açık hata döndürür. (Hata işlem içinde fırlatılsaydı
 * eksik belge kaydı da geri alınırdı; bu nedenle işlem sonucu olarak taşınır ve commit sonrası hataya çevrilir.)
 */
export function throwIfGap<T>(r: T | GapResult): T {
  if (r && typeof r === 'object' && 'gap' in r && !('id' in r)) {
    const g = (r as GapResult).gap;
    throw new DomainError(`${g.label} saklanamadı: belge alanı ve kritik belgeler için ayrılan ek alan dolu. Kayıt korunur; belge eksik olarak işaretlendi ve alan açıldığında aynı kayda yüklenebilir.`, 'QUOTA_EXCEEDED', 422, { kind: 'documentMb', critical: true, extraFull: true, gap: g });
  }
  return r as T;
}

export interface StoredDoc {
  id: string;
  docType: core.DocType;
  confidence: number;
  source: 'USER' | 'AUTO';
  reasons: string[];
  duplicateOf: { id: string; createdAt: string; fileName: string } | null;
  ocrQueued: boolean;
  critical?: CriticalDocType | null;
  extraSpace?: boolean;
}

/**
 * Şube belgesi kaydı: dosya imzası, aynı dosyanın (sha256) ikinci kez yüklenmesini engelleme, tür sınıflandırması ve
 * (açıksa) sunucuda okuma kuyruğu. Belge önce masrafa veya vardiyaya bağlanır.
 */
export async function storeBranchDocument(
  tx: Tx,
  a: { tenantId: string; userId: string; businessId: string; branchId: string; branchExpenseId?: string | null; shiftId?: string | null; userType?: core.DocType | null; note?: string | null; ocrEnabled: boolean; purpose?: 'expense' | null },
  file: { buffer: Buffer; originalname: string; size: number },
): Promise<StoredDoc> {
  if (file.size > MAX_DOC_BYTES) throw new DomainError('Belge en çok 10 MB olabilir', 'FILE_TOO_LARGE');
  const sig = SIGNATURES.find((s) => s.test(file.buffer));
  if (!sig) throw new DomainError('Yalnız fotoğraf (JPEG, PNG, WEBP, HEIC) veya PDF yüklenebilir', 'FILE_TYPE');
  const sha = fileDigest(file.buffer);
  const same = await tx.document.findFirst({ where: { sha256: sha, removedAt: null }, select: { id: true, createdAt: true, fileName: true, branchExpenseId: true, shiftId: true, journalId: true } });
  if (same) {
    throw new DomainError(`Bu belge ${same.createdAt.toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul' })} tarihinde zaten yüklenmiş. Aynı belge ikinci kez eklenmez.`, 'DUPLICATE_DOCUMENT', 409, { documentId: same.id });
  }
  const fileName = safeFileName(file.originalname, sig.ext);
  const c = core.classifyDocument({ fileName, userType: a.userType ?? null });
  const critical = branchCriticalType(a, c.type);
  const space = await assertDocumentSpace(tx, file.size, critical);
  const d = await tx.document.create({
    data: {
      tenantId: a.tenantId,
      businessId: a.businessId,
      branchId: a.branchId,
      branchExpenseId: a.branchExpenseId ?? null,
      shiftId: a.shiftId ?? null,
      kind: KIND_OF[c.type],
      docType: c.type,
      docTypeSource: c.source,
      docTypeConfidence: c.confidence,
      fileName,
      mimeType: sig.mime,
      size: file.size,
      sha256: sha,
      note: a.note ?? null,
      createdById: a.userId,
    },
  });
  await tx.documentContent.create({ data: { documentId: d.id, tenantId: a.tenantId, data: new Uint8Array(file.buffer) } });
  const ocrQueued = a.ocrEnabled ? await enqueueOcr(tx, a.tenantId, d.id, sig.mime) : false;
  const resolvedGaps = await resolveDocumentGaps(tx, { branchExpenseId: a.branchExpenseId, shiftId: a.shiftId }, critical, d.id);
  await tx.auditLog.create({ data: { tenantId: a.tenantId, userId: a.userId, action: 'document.upload', entity: 'document', entityId: d.id, data: { docType: c.type, source: c.source, size: file.size, target: a.branchExpenseId ? 'branch_expense' : 'shift', critical, extraSpace: space.extraUsed, resolvedGaps } } });
  return { id: d.id, docType: c.type, confidence: c.confidence, source: c.source, reasons: c.reasons, duplicateOf: null, ocrQueued, critical, extraSpace: space.extraUsed };
}

/** Okuma açıksa kuyruğa ekler. Paket 09.4: fotoğraf (HEIC dahil) ve PDF (metin katmanı veya taranmış sayfa) okunur. */
export async function enqueueOcr(tx: Tx, tenantId: string, documentId: string, mime: string): Promise<boolean> {
  const s = await tx.integrationSetting.findFirst({ select: { ocrProvider: true } });
  if (!s || s.ocrProvider === 'none') return false;
  if (!mime.startsWith('image/') && mime !== 'application/pdf') {
    await tx.ocrJob.create({ data: { tenantId, documentId, provider: s.ocrProvider, status: 'SKIPPED', error: 'Bu dosya türü okunmaz; tür seçime göre kalır' } });
    return false;
  }
  await tx.ocrJob.create({ data: { tenantId, documentId, provider: s.ocrProvider } });
  return true;
}

/** Benzer belge araması: aynı tür (kullanıcının seçtiği, yoksa okuma önerisi) + belge no + toplam (+ vergi no). Yalnız tarih ve tutar eşitliği yetmez. */
export async function findSimilar(tx: Tx, doc: { id: string; docType: string | null; extracted: core.Extracted | null }) {
  if (!doc.extracted?.documentNo || !doc.docType || doc.docType === 'DIGER') return null;
  const rows = await tx.$queryRaw<{ id: string; docType: string; extracted: core.Extracted }[]>`
    SELECT id, t AS "docType", extracted FROM (
      SELECT id, extracted, "removedAt", "createdAt",
             CASE WHEN "docTypeSource" = 'USER' THEN "docType" ELSE coalesce(extracted->>'suggestedType', "docType") END AS t
      FROM document WHERE id <> ${doc.id}::uuid) x
    WHERE "removedAt" IS NULL AND t = ${doc.docType}
      AND extracted->>'documentNo' = ${doc.extracted.documentNo}
    ORDER BY "createdAt" LIMIT 5`;
  return rows.find((r) => core.isLikelyDuplicate({ type: doc.docType as core.DocType, extracted: doc.extracted }, { type: r.docType as core.DocType, extracted: r.extracted })) ?? null;
}

/**
 * Paket 09.4: aynı faturanın e-Fatura (XML) kaydı var mı? Fatura numarası (veya ETTN) aynı ve — okunduysa — tutar
 * aynıysa eşleşir. Yalnız işaretlenir; belge e-Faturaya kendiliğinden bağlanmaz, kayıt birleştirilmez.
 */
export async function findEInvoiceTwin(tx: Tx, a: { number: string | null; ettn?: string | null; total: string | null }) {
  if (!a.number && !a.ettn) return null;
  const rows = await tx.eInvoice.findMany({ where: { OR: [...(a.number ? [{ number: a.number }] : []), ...(a.ettn ? [{ ettn: a.ettn }] : [])] }, select: { id: true, number: true, ettn: true, issueDate: true, partyName: true, partyTaxId: true, payable: true, taxAmount: true, taxExclusive: true }, take: 3 });
  const hit = rows.find((r) => !a.total || r.payable.toFixed(2) === Number(a.total).toFixed(2)) ?? null;
  return hit ? { ...hit, totalMatches: !!a.total && hit.payable.toFixed(2) === Number(a.total).toFixed(2) } : null;
}

/** e-Fatura aktarımında: aynı numaralı fotoğraf/PDF belgeleri (okunan alanlardan) */
export async function findDocumentsForInvoice(tx: Tx, number: string) {
  return tx.$queryRaw<{ id: string }[]>`SELECT id FROM document WHERE "removedAt" IS NULL AND (extracted->>'documentNo' = ${number} OR extracted->'structured'->>'number' = ${number}) LIMIT 5`;
}

export const asJson = (v: unknown) => v as Prisma.InputJsonValue;
