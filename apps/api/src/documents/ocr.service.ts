import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { AppConfig, CONFIG } from '../config';
import { asJson, findSimilar } from './doc-store';
import { OcrDeferred, OcrRejected, OcrRunner } from './ocr-runner';
import { draftToManual, fillDraftFromText } from '../branchops/expense-draft';

const MAX_ATTEMPTS = 3;
/** Okuma önerisi: kullanıcı onayı olmadan uygulanmaz */
export interface OcrSuggestion { suggestedType: core.DocType; suggestedConfidence: number; source: 'OCR'; reviewed: boolean; zpos?: core.ZPosRead; route?: core.RouteResult; rejected?: boolean; reviewedById?: string; reviewedAt?: string }
type Recognizer = (image: Buffer) => Promise<string>;

/**
 * Belge okuma kuyruğu. Yalnız sunucuda yerel okuma (tesseract, Türkçe dil verisi pakette) — belge dışarı gönderilmez.
 * Her iş: süre, sayfa ve maliyet kaydı; aylık sınır; artan aralıkla en çok 3 deneme. Okunan metin yalnız tür önerisi,
 * alan önerisi (tarih, toplam, belge no, vergi no) ve benzer belge tespiti için kullanılır. Kullanıcının seçtiği tür değişmez.
 */
@Injectable()
export class OcrService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('BelgeOkuma');
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /** Testte gerçek okuyucu yerine verilebilir */
  recognizer: Recognizer | null = null;
  /** Ayrı süreçte, sınırlı eşzamanlılık, bellek ve süre sınırıyla okuma */
  readonly runner: OcrRunner;

  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {
    this.runner = new OcrRunner({ concurrency: config.OCR_CONCURRENCY, timeoutMs: config.OCR_TIMEOUT_MS, maxRssMb: config.OCR_MAX_RSS_MB, minFreeMb: config.OCR_MIN_FREE_MB, maxPixels: config.OCR_MAX_PIXELS });
  }

  /** Yükleme sonrası beklemeden okumayı başlat (kuyruk ve sınırlar aynı) */
  kick(tenantId: string) {
    if (this.config.OCR_ENABLED !== 'on') return;
    void this.processTenant(tenantId).catch((e) => this.log.error(`Müşteri ${tenantId.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`));
  }

  onModuleInit() {
    if (this.config.NOTIFY_SCHEDULER !== 'on' || this.config.OCR_ENABLED !== 'on') return;
    this.timer = setInterval(() => void this.tick(), 20_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const ids = await this.db.client.$queryRaw<{ id: string }[]>`SELECT id FROM notify_tenant_ids()`;
      for (const { id } of ids) await this.processTenant(id).catch((e) => this.log.error(`Müşteri ${id.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      this.running = false;
    }
  }

  private async recognize(image: Buffer): Promise<string> {
    if (this.recognizer) return this.recognizer(image);
    return this.runner.run(image);
  }

  /** Bir müşterinin bekleyen işleri (en çok 5). İş kilitlenir, okuma işlem dışında yapılır, sonuç ayrı işlemde yazılır. */
  async processTenant(tenantId: string, now = new Date()) {
    const res = { done: 0, failed: 0, skipped: 0, deferred: 0 };
    const jobs = await this.db.tx({ tenantId }, async (tx) => {
      // Süreç yarıda kaldıysa (yeniden başlatma) takılan iş 10 dakika sonra kuyruğa döner
      await tx.ocrJob.updateMany({ where: { status: 'RUNNING', startedAt: { lt: new Date(now.getTime() - 600_000) } }, data: { status: 'QUEUED' } });
      const rows = await tx.$queryRaw<{ id: string; documentId: string; attempts: number }[]>`
        SELECT id, "documentId", attempts FROM ocr_job WHERE status = 'QUEUED' AND "nextAttemptAt" <= ${now}
        ORDER BY "createdAt" LIMIT 5 FOR UPDATE SKIP LOCKED`;
      if (rows.length) await tx.ocrJob.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: 'RUNNING', startedAt: now } });
      return rows;
    });
    for (const j of jobs) {
      const s = await this.db.tx({ tenantId }, async (tx) => {
        const set = await tx.integrationSetting.findFirst();
        const used = await tx.$queryRaw<{ pages: bigint }[]>`SELECT coalesce(sum(pages), 0) AS pages FROM ocr_job WHERE status = 'DONE' AND "createdAt" >= date_trunc('month', now())`;
        const content = await tx.documentContent.findUnique({ where: { documentId: j.documentId } });
        return { set, used: Number(used[0]?.pages ?? 0), content };
      });
      if (this.config.OCR_ENABLED !== 'on' || !s.set || s.set.ocrProvider === 'none' || !s.content) {
        await this.finish(tenantId, j.id, { status: 'SKIPPED', error: 'Belge okuma kapalı' }, j.documentId);
        res.skipped++;
        continue;
      }
      if (s.set.ocrMonthlyLimit !== null && s.used + 1 > s.set.ocrMonthlyLimit) {
        await this.finish(tenantId, j.id, { status: 'SKIPPED', error: 'Aylık okuma sınırı doldu' }, j.documentId);
        res.skipped++;
        continue;
      }
      const t0 = Date.now();
      try {
        const text = (await this.recognize(Buffer.from(s.content.data))).slice(0, 20000);
        const ms = Date.now() - t0;
        await this.db.tx({ tenantId }, async (tx) => {
          await tx.ocrJob.update({ where: { id: j.id }, data: { status: 'DONE', pages: 1, durationMs: ms, cost: s.set!.ocrUnitCost, text, finishedAt: new Date(), attempts: j.attempts + 1, error: null } });
          const doc = await tx.document.findUniqueOrThrow({ where: { id: j.documentId } });
          const fields = core.extractFields(text);
          const c = core.classifyDocument({ fileName: doc.fileName, text });
          // Okuma sonucu yalnız ÖNERİDİR: belge türü değiştirilmez. Gerçek belge doğruluk testi tamamlanana kadar
          // öneri, belge yetkisi olan bir merkez kullanıcısı onaylayınca uygulanır (POST /sube-belgeleri/:id/oneri).
          const simType = doc.docTypeSource === 'USER' ? doc.docType : c.type;
          // Paket 08: Z/POS raporu alanları (tarih, saat, terminal son 4, rapor no, brüt, iade, net, adet) ve belge yönlendirme.
          // Yalnız öneri: girilen tutar değişmez, terminal cihaza atanmaz.
          const zpos = simType === 'Z_RAPORU' || simType === 'POS_SLIP' || doc.posTerminalId ? core.extractZPos(text, (simType as core.DocType | null) ?? null) : undefined;
          const route = core.routeDocument((simType as core.DocType | null) ?? null, simType === 'FIS' || simType === 'FATURA' ? core.extractReceipt(text) : null, text);
          const extracted: core.Extracted & OcrSuggestion = { ...fields, suggestedType: c.type, suggestedConfidence: c.confidence, source: 'OCR', reviewed: false, ...(zpos ? { zpos } : {}), route };
          // Benzer belge yalnız işaretlenir (inceleme kuyruğu); hiçbir kayıt otomatik birleştirilmez veya silinmez
          const similar = await findSimilar(tx, { id: doc.id, docType: simType, extracted: fields });
          await tx.document.update({ where: { id: doc.id }, data: { extracted: asJson(extracted), duplicateOfId: similar?.id ?? null } });
          // Belgeden masraf taslağı varsa okunan alanlar ve öneriler taslağa yazılır (yalnız öneri; gönderim personelde, onay merkezde)
          await fillDraftFromText(tx, doc.id, text);
          if (similar) {
            await tx.reviewItem.create({ data: { tenantId, businessId: doc.businessId, branchId: doc.branchId, kind: 'DUPLICATE_DOCUMENT', title: `Benzer belge: ${core.DOC_TYPE_LABEL[(simType ?? 'DIGER') as core.DocType]} ${extracted.documentNo ?? ''}`.trim(), amount: extracted.total, refType: 'document', refId: doc.id } });
          }
        });
        res.done++;
      } catch (e) {
        const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        if (e instanceof OcrDeferred) {
          // Bellek yetersiz: deneme sayılmaz, 2 dakika sonra yeniden
          await this.finish(tenantId, j.id, { status: 'QUEUED', error: msg, nextAttemptAt: new Date(Date.now() + 120_000) });
          res.deferred++;
          continue;
        }
        const attempts = j.attempts + 1;
        const final = e instanceof OcrRejected || attempts >= MAX_ATTEMPTS;
        await this.finish(tenantId, j.id, { status: final ? 'FAILED' : 'QUEUED', error: msg, attempts, nextAttemptAt: new Date(now.getTime() + 2 ** attempts * 60_000) }, final ? j.documentId : undefined);
        if (final) res.failed++;
      }
    }
    return res;
  }

  /** documentId verilirse okuma kesin olarak yapılamadı: bekleyen taslak elle doldurulmaya düşer */
  private finish(tenantId: string, id: string, data: { status: string; error: string; attempts?: number; nextAttemptAt?: Date }, documentId?: string) {
    return this.db.tx({ tenantId }, async (tx) => {
      await tx.ocrJob.update({ where: { id }, data: { ...data, startedAt: data.status === 'QUEUED' ? null : undefined, finishedAt: data.status === 'QUEUED' ? null : new Date() } });
      if (documentId) await draftToManual(tx, documentId, data.error);
    });
  }
}
