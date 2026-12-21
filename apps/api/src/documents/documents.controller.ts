import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { fileDigest } from '@dijitai-finans/core/import';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, hasPermission, inScope } from '../auth/context';
import { assertDocumentSpace, CRITICAL_DOC_LABEL, CriticalDocType } from '../common/quota';
import { criticalSpaceFull, GapResult, journalCriticalType, recordDocumentGap, resolveDocumentGaps, throwIfGap } from './doc-store';

const MAX_BYTES = 10 * 1024 * 1024;
/** İzin verilen türler: içerik imzasına (magic bytes) göre doğrulanır, dosya uzantısına güvenilmez */
const SIGNATURES: { mime: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];
const KIND_LABEL = { INVOICE: 'Fatura', RECEIPT: 'Dekont / makbuz', CONTRACT: 'Sözleşme', OTHER: 'Diğer' } as const;
/** Belge beklenen hareket türleri (gider/maliyet, borç ödemesi, vadeli satış) */
const NEEDS_DOC = ['EXPENSE', 'EXPENSE_ACCRUAL', 'COST', 'COST_ACCRUAL', 'PAYMENT', 'CREDIT_SALE', 'EMPLOYEE_ADVANCE'];

/** Belgesi eksik hareketler (kapsam ve maaş gizliliği uygulanmış). Ay kapanışı da bunu kullanır. */
export async function missingDocuments(tx: Tx, ctx: AuthContext, from: string, to: string, businessId?: string) {
  const payroll = hasPermission(ctx, 'payroll');
  const rows = await tx.$queryRaw<{ id: string; businessId: string; type: string; date: Date; memo: string | null; employeeId: string | null; amount: core.Decimal; branchId: string | null }[]>`
    SELECT j.id, j."businessId", j.type, j.date, j.memo, j."employeeId",
           (SELECT SUM(l.amount) FROM journal_line l WHERE l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.amount > 0) AS amount,
           (SELECT l."branchId" FROM journal_line l WHERE l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l."branchId" IS NOT NULL LIMIT 1) AS "branchId"
    FROM journal j
    WHERE j.type = ANY(${NEEDS_DOC}) AND j.date BETWEEN ${from}::date AND ${to}::date
      AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
      AND NOT j.invoiceless
      AND NOT EXISTS (SELECT 1 FROM document d WHERE d."journalId" = j.id AND d."tenantId" = j."tenantId" AND d."removedAt" IS NULL)
      AND NOT EXISTS (SELECT 1 FROM e_invoice e WHERE e."journalId" = j.id AND e."tenantId" = j."tenantId")
    ORDER BY j.date DESC
    LIMIT 5000`;
  return rows.filter((r) => (!businessId || r.businessId === businessId) && inScope(ctx.scope, r.businessId, r.branchId) && (payroll || !r.employeeId));
}

const UploadDto = z
  .object({
    journalId: uuid.optional(),
    eInvoiceId: uuid.optional(),
    leaseId: uuid.optional(),
    kind: z.enum(['INVOICE', 'RECEIPT', 'CONTRACT', 'OTHER']),
    note: z.string().trim().max(200).optional(),
  })
  .refine((d) => [d.journalId, d.eInvoiceId, d.leaseId].filter(Boolean).length === 1, { message: 'Belge tek bir kayda eklenir' });

/**
 * Belge ve dekontlar. Ayrı "belge" izni gerekir (merkez yöneticisinde rol gereği açık). Maaş kayıtlarının belgeleri
 * ayrıca bordro izni ister. Patron hiçbir belge ucuna erişemez. Belge silinmez; gerekçeyle kaldırılır.
 */
@Controller('belgeler')
export class DocumentsController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @RequirePermission('documents')
  @Get()
  list(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ journalId: uuid.optional(), eInvoiceId: uuid.optional(), leaseId: uuid.optional() }).refine((d) => d.journalId || d.eInvoiceId || d.leaseId, 'Kayıt seçin').parse(q);
    return this.db.tx(ctx, async (tx) => {
      await this.target(tx, ctx, f);
      const docs = await tx.document.findMany({ where: { journalId: f.journalId, eInvoiceId: f.eInvoiceId, leaseId: f.leaseId }, orderBy: { createdAt: 'asc' } });
      const users = await tx.user.findMany({ where: { id: { in: docs.flatMap((d) => [d.createdById, d.removedById]).filter(Boolean) as string[] } }, select: { id: true, name: true } });
      return docs.map((d) => ({
        id: d.id, kind: d.kind, kindLabel: KIND_LABEL[d.kind], fileName: d.fileName, mimeType: d.mimeType, size: d.size, note: d.note, createdAt: d.createdAt,
        createdBy: users.find((u) => u.id === d.createdById)?.name ?? null,
        removed: d.removedAt ? { at: d.removedAt, by: users.find((u) => u.id === d.removedById)?.name ?? null, reason: d.removeReason } : null,
      }));
    });
  }

  @CenterStaff()
  @RequirePermission('documents')
  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES } }))
  upload(@Auth() ctx: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    if (!file) throw new DomainError('Dosya seçin', 'FILE_REQUIRED', 400);
    const dto = UploadDto.parse({ ...body, journalId: body.journalId || undefined, eInvoiceId: body.eInvoiceId || undefined, leaseId: body.leaseId || undefined, note: body.note || undefined });
    const sig = SIGNATURES.find((s) => s.test(file.buffer));
    if (!sig) throw new DomainError('Yalnız PDF, JPEG, PNG veya WEBP belge yüklenebilir', 'FILE_TYPE');
    const sha = fileDigest(file.buffer);
    return this.db.tx(ctx, async (tx) => {
      const t = await this.target(tx, ctx, dto);
      const same = await tx.document.findFirst({ where: { sha256: sha, journalId: dto.journalId, eInvoiceId: dto.eInvoiceId, leaseId: dto.leaseId, removedAt: null }, select: { id: true } });
      if (same) throw new DomainError('Bu dosya bu kayda zaten eklenmiş', 'DUPLICATE_DOCUMENT', 409);
      // Dosya adı yalnız gösterim için; yol ve denetim karakterleri temizlenir
      const decoded = Buffer.from(file.originalname, "latin1").toString("utf8");
      const base = decoded.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 120) || `belge.${sig.ext}`;
      // Paket 10.2: gider/maliyet hareketinin belgesi ve ödeme dekontu kritik (sunucuda hareket türünden belirlenir)
      const jType = dto.journalId ? (await tx.journal.findUnique({ where: { id: dto.journalId }, select: { type: true } }))?.type ?? null : null;
      const critical = jType ? journalCriticalType(jType) : null;
      let space;
      try {
        space = await assertDocumentSpace(tx, file.size, critical);
      } catch (err) {
        const full = criticalSpaceFull(err);
        if (!full || !dto.journalId) throw err;
        return { gap: await recordDocumentGap(tx, { tenantId: ctx.tenantId, userId: ctx.userId, businessId: t.businessId, journalId: dto.journalId, docType: full.docType, fileSize: file.size, limitMb: full.limitMb }) } as GapResult;
      }
      const d = await tx.document.create({ data: { tenantId: ctx.tenantId, businessId: t.businessId, journalId: dto.journalId ?? null, eInvoiceId: dto.eInvoiceId ?? null, leaseId: dto.leaseId ?? null, kind: dto.kind, fileName: base, mimeType: sig.mime, size: file.size, sha256: sha, note: dto.note ?? null, createdById: ctx.userId } });
      await tx.documentContent.create({ data: { documentId: d.id, tenantId: ctx.tenantId, data: new Uint8Array(file.buffer) } });
      const resolvedGaps = dto.journalId ? await resolveDocumentGaps(tx, { journalId: dto.journalId }, critical, d.id) : 0;
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'document.upload', entity: 'document', entityId: d.id, data: { kind: dto.kind, size: file.size, target: dto.journalId ? 'journal' : dto.eInvoiceId ? 'e_invoice' : 'lease', critical, extraSpace: space.extraUsed, resolvedGaps } } });
      return { id: d.id, critical, extraSpace: space.extraUsed };
    }).then(throwIfGap);
  }

  @CenterStaff()
  @RequirePermission('documents')
  @Get(':id/indir')
  async download(@Auth() ctx: AuthContext, @Param('id') id: string, @Res() res: Response) {
    uuid.parse(id);
    const doc = await this.db.tx(ctx, async (tx) => {
      const d = await tx.document.findUnique({ where: { id } });
      if (!d) throw new NotFoundException({ message: 'Belge bulunamadı', code: 'NOT_FOUND' });
      await this.target(tx, ctx, d);
      if (d.removedAt) throw new DomainError('Belge kaldırılmış', 'REMOVED', 410);
      const c = await tx.documentContent.findUniqueOrThrow({ where: { documentId: id } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'document.download', entity: 'document', entityId: id } });
      return { name: d.fileName, mime: d.mimeType, data: Buffer.from(c.data) };
    });
    res.setHeader('Content-Type', doc.mime);
    res.setHeader('Content-Disposition', `attachment; filename="belge"; filename*=UTF-8''${encodeURIComponent(doc.name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(doc.data);
  }

  @CenterStaff()
  @RequirePermission('documents')
  @Post(':id/kaldir')
  remove(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const { reason } = z.object({ reason: z.string().trim().min(5, 'Gerekçe en az 5 karakter').max(200) }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const d = await tx.document.findUnique({ where: { id } });
      if (!d) throw new NotFoundException({ message: 'Belge bulunamadı', code: 'NOT_FOUND' });
      await this.target(tx, ctx, d);
      if (d.removedAt) return { ok: true };
      await tx.document.update({ where: { id }, data: { removedAt: new Date(), removedById: ctx.userId, removeReason: reason } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'document.remove', entity: 'document', entityId: id, data: { reason } } });
      return { ok: true };
    });
  }

  /** Eksik belge listesi: belge beklenen, ters çevrilmemiş, belgesi ve e-Faturası olmayan hareketler */
  @CenterStaff()
  @RequirePermission('documents')
  @Get('eksik')
  missing(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ month: month.optional(), businessId: uuid.optional() }).parse(q);
    const m = f.month ?? core.todayInTz().slice(0, 7);
    const [y, mm] = m.split('-').map(Number);
    const from = `${m}-01`;
    const to = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    return this.db.tx(ctx, async (tx) => {
      const visible = await missingDocuments(tx, ctx, from, to, f.businessId);
      const tally = new Map<string, number>();
      for (const r of visible) tally.set(r.businessId, (tally.get(r.businessId) ?? 0) + 1);
      // Paket 10.2: belge alanı dolduğu için saklanamayan kritik belgeler (kayıt korunmuş, belge bekleniyor)
      const gaps = (await tx.documentGap.findMany({ where: { resolvedAt: null, ...(f.businessId ? { businessId: f.businessId } : {}) }, orderBy: { createdAt: 'desc' }, take: 300 }))
        .filter((g) => inScope(ctx.scope, g.businessId, g.branchId));
      return {
        quotaGaps: gaps.map((g) => ({ id: g.id, businessId: g.businessId, branchId: g.branchId, docType: g.docType, label: CRITICAL_DOC_LABEL[g.docType as CriticalDocType] ?? 'Belge', target: g.branchExpenseId ? 'Şube masrafı' : g.shiftId ? 'Vardiya / gün sonu' : 'Merkez kaydı', journalId: g.journalId, createdAt: g.createdAt.toISOString() })),
        month: m,
        total: visible.length,
        byBusiness: [...tally.entries()].map(([businessId, count]) => ({ businessId, count })),
        items: visible.slice(0, 300).map((r) => ({ journalId: r.id, businessId: r.businessId, branchId: r.branchId, type: r.type, date: fmtDate(r.date), memo: r.employeeId ? 'Maaş ödemesi' : r.memo, amount: r.amount ? core.money(r.amount.toString()).toFixed(2) : null })),
      };
    });
  }

  /** Hedef kaydı bulur, kapsamı ve maaş gizliliğini denetler */
  private async target(tx: Tx, ctx: AuthContext, t: { journalId?: string | null; eInvoiceId?: string | null; leaseId?: string | null; branchId?: string | null; businessId?: string | null; branchExpenseId?: string | null; shiftId?: string | null }): Promise<{ businessId: string }> {
    // Şube belgesi (henüz deftere bağlanmamış masraf veya vardiya belgesi): şube kapsamı
    if (!t.journalId && !t.eInvoiceId && !t.leaseId && t.branchId && t.businessId && (t.branchExpenseId || t.shiftId)) {
      if (!inScope(ctx.scope, t.businessId, t.branchId)) throw new NotFoundException({ message: 'Belge bulunamadı', code: 'NOT_FOUND' });
      return { businessId: t.businessId };
    }
    if (t.journalId) {
      const j = await tx.journal.findUnique({ where: { id: t.journalId }, include: { lines: { select: { businessId: true, branchId: true } } } });
      if (!j || !j.lines.every((l) => inScope(ctx.scope, l.businessId, l.branchId))) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
      if (j.employeeId && !hasPermission(ctx, 'payroll')) throw new ForbiddenException({ message: 'Maaş kaydının belgeleri bordro izni gerektirir', code: 'PERMISSION_REQUIRED' });
      return { businessId: j.businessId };
    }
    if (t.eInvoiceId) {
      const e = await tx.eInvoice.findUnique({ where: { id: t.eInvoiceId } });
      if (!e || !inScope(ctx.scope, e.businessId)) throw new NotFoundException({ message: 'Fatura bulunamadı', code: 'NOT_FOUND' });
      return { businessId: e.businessId };
    }
    const l = t.leaseId ? await tx.leaseContract.findUnique({ where: { id: t.leaseId } }) : null;
    if (!l || !inScope(ctx.scope, l.businessId)) throw new NotFoundException({ message: 'Sözleşme bulunamadı', code: 'NOT_FOUND' });
    return { businessId: l.businessId };
  }
}
