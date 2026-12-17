import { checkDayEndSources } from '../branchops/day-end.service';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { AppConfig, CONFIG } from '../config';
import { asJson, findEInvoiceTwin, findSimilar } from './doc-store';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { OcrDeferred, OcrRejected, OcrRunner, OcrStopped, type OcrLease, type OcrOutput } from './ocr-runner';
import { draftToManual, fillDraftFromText } from '../branchops/expense-draft';

const MAX_ATTEMPTS = 3;
/** Okuma önerisi: kullanıcı onayı olmadan uygulanmaz */
export interface OcrSuggestion { suggestedType: core.DocType; suggestedConfidence: number; source: 'OCR'; reviewed: boolean; zpos?: core.ZPosRead; route?: core.RouteResult; validation?: core.ValidationResult; reading?: OcrReading; structured?: StructuredInvoice; rejected?: boolean; reviewedById?: string; reviewedAt?: string }
/** Testte gerçek okuyucu yerine: düz metin veya satır güvenli sonuç */
type Recognizer = (image: Buffer) => Promise<string | Partial<OcrOutput>>;
/** Okuma kaydı: yöntem, uygulanan iyileştirmeler, kalite uyarıları, süre ve bellek (belge içeriği yok) */
export interface OcrReading { method: string | null; steps: string[]; warnings: string[]; ok: boolean | null; engineConf: number | null; ms: number; peakRssMb: number | null }

/** Paket 09.4: e-Fatura (XML) kaydından gelen yapılandırılmış alanlar; finansal alanlarda okumadan önce gelir */
export interface StructuredInvoice { source: 'XML'; eInvoiceId: string; number: string; issueDate: string; partyName: string; partyTaxId: string | null; payable: string; taxAmount: string; linked: boolean; differences: string[] }

/** Europe/Istanbul takvim günü (YYYY-AA-GG) */
export const istanbulDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(d);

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
    this.runner = new OcrRunner(
      { concurrency: config.OCR_CONCURRENCY, timeoutMs: config.OCR_TIMEOUT_MS, maxRssMb: config.OCR_MAX_RSS_MB, minFreeMb: config.OCR_MIN_FREE_MB, maxPixels: config.OCR_MAX_PIXELS, maxPdfPages: config.OCR_MAX_PDF_PAGES, leaseWaitMs: 0 },
      { lease: this.lease },
    );
  }

  // ---- Paket 09.14: sunucu genelinde tek okuma (veritabanı kirası) ve acil durdurma
  private readonly holder = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  private stopCache: { stopped: boolean; reason: string | null; at: number } = { stopped: false, reason: null, at: 0 };
  readonly lease: OcrLease = {
    acquire: async (ttlMs: number) => {
      const r = await this.db.client.$queryRaw<{ stopped: boolean; got: boolean }[]>`
        WITH c AS (SELECT stopped FROM ocr_control WHERE id = 1),
        u AS (UPDATE ocr_control SET "leaseHolder" = ${this.holder}, "leaseUntil" = now() + make_interval(secs => ${ttlMs / 1000}), "updatedAt" = now()
              WHERE id = 1 AND NOT stopped AND ("leaseUntil" IS NULL OR "leaseUntil" < now() OR "leaseHolder" = ${this.holder}) RETURNING id)
        SELECT (SELECT stopped FROM c) AS stopped, EXISTS (SELECT 1 FROM u) AS got`;
      const row = r[0];
      if (!row) return 'OK'; // denetim satırı yoksa (eski şema) yalnız süreç içi sınır geçerli
      this.stopCache = { ...this.stopCache, stopped: row.stopped, at: Date.now() };
      return row.stopped ? 'STOPPED' : row.got ? 'OK' : 'BUSY';
    },
    release: async () => {
      await this.db.client.$executeRaw`UPDATE ocr_control SET "leaseHolder" = NULL, "leaseUntil" = NULL WHERE id = 1 AND "leaseHolder" = ${this.holder}`;
    },
  };

  /** Acil durdurma açık mı (en çok 5 sn eski bilgi; her okuma başında veritabanından ayrıca denetlenir) */
  emergencyStopped(): boolean {
    if (Date.now() - this.stopCache.at > 5000) void this.refreshStop();
    return this.stopCache.stopped;
  }
  async refreshStop() {
    const r = await this.db.client.$queryRaw<{ stopped: boolean; stoppedReason: string | null }[]>`SELECT stopped, "stoppedReason" FROM ocr_control WHERE id = 1`.catch(() => []);
    this.stopCache = { stopped: !!r[0]?.stopped, reason: r[0]?.stoppedReason ?? null, at: Date.now() };
    return this.stopCache;
  }
  async control() {
    const r = await this.db.client.$queryRaw<{ stopped: boolean; stoppedReason: string | null; stoppedAt: Date | null; leaseHolder: string | null; leaseUntil: Date | null }[]>`SELECT stopped, "stoppedReason", "stoppedAt", "leaseHolder", "leaseUntil" FROM ocr_control WHERE id = 1`;
    const x = r[0];
    return { stopped: !!x?.stopped, reason: x?.stoppedReason ?? null, stoppedAt: x?.stoppedAt?.toISOString() ?? null, reading: !!x?.leaseUntil && x.leaseUntil > new Date(), mode: this.config.OCR_MODE };
  }
  async setStopped(stopped: boolean, reason: string | null, userId: string) {
    await this.db.client.$executeRaw`UPDATE ocr_control SET stopped = ${stopped}, "stoppedReason" = ${stopped ? reason : null}, "stoppedAt" = ${stopped ? new Date() : null}, "stoppedBy" = ${stopped ? userId : null}::uuid, "updatedAt" = now() WHERE id = 1`;
    await this.refreshStop();
  }

  /** Yükleme sonrası beklemeden okumayı başlat (kuyruk ve sınırlar aynı) */
  kick(tenantId: string) {
    if (this.config.OCR_ENABLED !== 'on' || this.config.OCR_MODE === 'worker') return;
    void this.processTenant(tenantId).catch((e) => this.log.error(`Müşteri ${tenantId.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`));
  }

  onModuleInit() {
    // worker kipinde işler ayrı okuma servisinde (dist/ocr-worker.js) işlenir
    if (this.config.NOTIFY_SCHEDULER !== 'on' || this.config.OCR_ENABLED !== 'on' || this.config.OCR_MODE === 'worker') return;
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

  private async recognize(image: Buffer): Promise<OcrOutput> {
    if (this.recognizer) {
      const r = await this.recognizer(image);
      return typeof r === 'string' ? { text: r, lines: [], conf: null, prep: null, ocrMs: null, totalMs: 0, peakRssMb: null } : { text: '', lines: [], conf: null, prep: null, ocrMs: null, totalMs: 0, peakRssMb: null, ...r };
    }
    return this.runner.read(image);
  }

  /** Bir müşterinin bekleyen işleri (en çok 5). İş kilitlenir, okuma işlem dışında yapılır, sonuç ayrı işlemde yazılır. */
  async processTenant(tenantId: string, now = new Date()) {
    const res = { done: 0, failed: 0, skipped: 0, deferred: 0 };
    // Acil durdurma: işler kuyrukta bekler (deneme sayılmaz)
    if ((await this.refreshStop()).stopped) return res;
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
        const out = await this.recognize(Buffer.from(s.content.data));
        const text = out.text.slice(0, 20000);
        const ms = Date.now() - t0;
        const reading: OcrReading = { method: out.prep?.method ?? null, steps: out.prep?.steps ?? [], warnings: out.prep?.quality.warnings ?? [], ok: out.prep?.quality.ok ?? null, engineConf: out.conf, ms, peakRssMb: out.peakRssMb };
        await this.db.tx({ tenantId }, async (tx) => {
          await tx.ocrJob.update({ where: { id: j.id }, data: { status: 'DONE', pages: 1, durationMs: ms, peakRssMb: out.peakRssMb, prepMethod: reading.method, cost: s.set!.ocrUnitCost, text, finishedAt: new Date(), attempts: j.attempts + 1, error: null } });
          const doc = await tx.document.findUniqueOrThrow({ where: { id: j.documentId } });
          const fields = core.extractFields(text);
          const c = core.classifyDocument({ fileName: doc.fileName, text });
          // Okuma sonucu yalnız ÖNERİDİR: belge türü değiştirilmez. Gerçek belge doğruluk testi tamamlanana kadar
          // öneri, belge yetkisi olan bir merkez kullanıcısı onaylayınca uygulanır (POST /sube-belgeleri/:id/oneri).
          const simType = doc.docTypeSource === 'USER' ? doc.docType : c.type;
          // Paket 08: Z/POS raporu alanları (tarih, saat, terminal son 4, rapor no, brüt, iade, net, adet) ve belge yönlendirme.
          // Yalnız öneri: girilen tutar değişmez, terminal cihaza atanmaz.
          const zread = simType === 'Z_RAPORU' || simType === 'POS_SLIP' || doc.posTerminalId ? core.extractZPos(text, (simType as core.DocType | null) ?? null) : undefined;
          // Paket 09.6: POS raporu şubenin kayıtlı cihazlarıyla eşleştirilir (yalnız öneri; cihaz kendiliğinden atanmaz)
          let zpos: (core.ZPosRead & { device?: ReturnType<typeof core.matchDevice> }) | undefined = zread;
          if (zread && zread.kind !== 'Z' && simType !== 'Z_RAPORU' && doc.branchId) {
            const ts = await tx.posTerminal.findMany({ where: { branchId: doc.branchId }, select: { id: true, terminalNo: true, bankName: true } });
            zpos = { ...zread, device: core.matchDevice(zread, ts.map((t) => ({ id: t.id, last4: t.terminalNo ? t.terminalNo.slice(-4) : null, bank: t.bankName }))) };
          }
          const route = core.routeDocument((simType as core.DocType | null) ?? null, simType === 'FIS' || simType === 'FATURA' ? core.extractReceipt(text) : null, text);
          // Paket 09.3: alan bazında doğrulama (biçim, çapraz kontrol, işlem günü, motor satır güveni). Yalnız uyarı üretir.
          const today = istanbulDate(doc.createdAt);
          const validation = core.validateDocument({ text, kind: (simType as core.DocType | null) ?? null, lines: out.lines, context: { today, businessDate: simType === 'Z_RAPORU' || simType === 'POS_SLIP' ? today : null } });
          // Paket 09.4: aynı faturanın e-Fatura (XML) kaydı varsa finansal alanlar oradan alınır; okuma farkları not edilir
          const vf = (k: core.FieldKey) => validation.fields.find((f) => f.key === k)?.value ?? null;
          const inv = doc.eInvoiceId
            ? await tx.eInvoice.findUnique({ where: { id: doc.eInvoiceId }, select: { id: true, number: true, ettn: true, issueDate: true, partyName: true, partyTaxId: true, payable: true, taxAmount: true, taxExclusive: true } }).then((r) => (r ? { ...r, totalMatches: true } : null))
            : await findEInvoiceTwin(tx, { number: vf('invoiceNo') ?? fields.documentNo, total: vf('total') ?? fields.total });
          let structured: StructuredInvoice | undefined;
          if (inv) {
            const differences: string[] = [];
            const xmlTotal = inv.payable.toFixed(2);
            const xmlDate = inv.issueDate.toISOString().slice(0, 10);
            if (fields.total && Number(fields.total).toFixed(2) !== xmlTotal) differences.push(`Okunan toplam ${fields.total}, e-Faturada ${xmlTotal}`);
            if (fields.date && fields.date !== xmlDate) differences.push(`Okunan tarih ${fields.date}, e-Faturada ${xmlDate}`);
            structured = { source: 'XML', eInvoiceId: inv.id, number: inv.number, issueDate: xmlDate, partyName: inv.partyName, partyTaxId: inv.partyTaxId, payable: xmlTotal, taxAmount: inv.taxAmount.toFixed(2), linked: !!doc.eInvoiceId, differences };
            Object.assign(fields, { total: xmlTotal, date: xmlDate, documentNo: inv.number, taxId: inv.partyTaxId ?? fields.taxId });
            validation.notes.push('Finansal alanlar e-Fatura (XML) kaydından alındı; okunan değerler yalnız karşılaştırma içindir');
          }
          const extracted: core.Extracted & OcrSuggestion = { ...fields, suggestedType: c.type, suggestedConfidence: c.confidence, source: 'OCR', reviewed: false, ...(zpos ? { zpos } : {}), route, validation, reading, ...(structured ? { structured } : {}) };
          // Benzer belge yalnız işaretlenir (inceleme kuyruğu); hiçbir kayıt otomatik birleştirilmez veya silinmez
          const similar = await findSimilar(tx, { id: doc.id, docType: simType, extracted: fields });
          await tx.document.update({ where: { id: doc.id }, data: { extracted: asJson(extracted), duplicateOfId: similar?.id ?? null } });
          // Belgeden masraf taslağı varsa okunan alanlar ve öneriler taslağa yazılır (yalnız öneri; gönderim personelde, onay merkezde)
          await fillDraftFromText(tx, doc.id, text, validation);
          // Paket 09.6: vardiyanın gün sonu gönderildiyse girilen tutarlar okunan raporla karşılaştırılır (fark → merkez incelemesi)
          if (zpos && doc.shiftId) await checkDayEndSources(tx, doc.shiftId);
          // Aynı fatura hem e-Fatura (XML) hem fotoğraf/PDF olarak geldiyse: inceleme kuyruğunda işaretlenir (kayıt birleştirilmez)
          if (structured && !structured.linked) {
            await tx.reviewItem.create({ data: { tenantId, businessId: doc.businessId, branchId: doc.branchId, kind: 'DUPLICATE_DOCUMENT', title: `Bu fatura e-Fatura olarak da aktarılmış: ${structured.number}`, amount: structured.payable, refType: 'document', refId: doc.id } });
          }
          if (similar) {
            await tx.reviewItem.create({ data: { tenantId, businessId: doc.businessId, branchId: doc.branchId, kind: 'DUPLICATE_DOCUMENT', title: `Benzer belge: ${core.DOC_TYPE_LABEL[(simType ?? 'DIGER') as core.DocType]} ${extracted.documentNo ?? ''}`.trim(), amount: extracted.total, refType: 'document', refId: doc.id } });
          }
        });
        res.done++;
      } catch (e) {
        const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        if (e instanceof OcrDeferred || e instanceof OcrStopped) {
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
