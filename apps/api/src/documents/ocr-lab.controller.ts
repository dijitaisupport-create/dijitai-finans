import { Body, Controller, Delete, Get, HttpCode, Inject, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import * as core from '@dijitai-finans/core';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { Auth, RequirePermission, Roles } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { MAX_DOC_BYTES } from './doc-store';
import { detectInput } from './ocr-input';
import { OcrDeferred, OcrRejected, OcrStopped } from './ocr-runner';
import { OcrService } from './ocr.service';

const KINDS = ['FIS', 'FATURA', 'IRSALIYE', 'Z_RAPORU', 'POS_SLIP', 'DEKONT', 'DIGER'] as const;
const FIELD_KEYS = Object.keys(core.FIELD_LABEL) as [core.FieldKey, ...core.FieldKey[]];
const ReadDto = z.object({ kind: z.enum(KINDS).optional(), method: z.enum(['otomatik', 'yok', 'temel', 'tam']).optional() }).strict();
const CompareDto = z
  .object({
    kind: z.enum(KINDS),
    /** Paket 09.21: gerçek belge mi sentetik test belgesi mi (raporlarda ayrı tutulur; birleştirilmez) */
    sampleOrigin: z.enum(['REAL', 'SYNTHETIC'], { message: 'Belgenin gerçek mi sentetik mi olduğunu seçin' }),
    sourceKind: z.enum(['image', 'heic', 'pdf']),
    method: z.string().max(40).nullable(),
    durationMs: z.number().int().min(0).max(600_000).nullable(),
    peakRssMb: z.number().int().min(0).max(100_000).nullable(),
    fields: z.array(z.object({ key: z.enum(FIELD_KEYS), read: z.string().max(200).nullable(), actual: z.string().max(200).nullable() }).strict()).min(1).max(FIELD_KEYS.length),
  })
  .strict();

/**
 * Paket 09.5 — Belge Okuma ve OCR Test Merkezi (yalnız merkez yöneticisi).
 *
 * YALITIM: Bu denetleyici yalnız okuma motorunu (OcrService.runner: ortak kuyruk, aynı bellek/süre sınırları) ve
 * saf hesap işlevlerini (core) kullanır. Belge, okuma işi, masraf taslağı, kasa hareketi, cari, fatura, stok veya
 * muhasebe kaydı OLUŞTURMAZ. Yüklenen dosya yalnız bellekte işlenir, diske/veritabanına/günlüğe yazılmaz.
 * Karşılaştırmada yalnız alan bazında doğru/yanlış sayıları saklanır (değerler saklanmaz).
 */
@Controller('ocr-test-merkezi')
export class OcrLabController {
  constructor(
    private readonly db: PrismaService,
    private readonly ocr: OcrService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private assertOpen() {
    if (this.config.OCR_LAB_ENABLED !== 'on') throw new DomainError('OCR test merkezi bu sunucuda kapalı. Açmak için sistem yöneticisinin OCR_LAB_ENABLED=on ayarı gerekir.', 'OCR_LAB_DISABLED', 409);
    if (this.ocr.emergencyStopped()) throw new DomainError('Belge okuma acil durdurma ile kapatıldı; test yapılamaz.', 'OCR_STOPPED', 409);
  }

  @Roles('CENTER_ADMIN')
  @Get()
  async status(@Auth() ctx: AuthContext) {
    const control = await this.ocr.control();
    // Başarısız/ertelenen okuma geçmişi: yalnız zaman, durum, neden, süre, bellek (belge içeriği yok)
    const failures = await this.db.tx(ctx, (tx) =>
      tx.ocrJob.findMany({ where: { OR: [{ status: 'FAILED' }, { status: 'QUEUED', error: { not: null } }] }, orderBy: { createdAt: 'desc' }, take: 20, select: { createdAt: true, status: true, error: true, attempts: true, durationMs: true, peakRssMb: true, prepMethod: true } }),
    );
    const recent = await this.db.tx(ctx, (tx) => tx.ocrJob.findMany({ where: { status: 'DONE', peakRssMb: { not: null } }, orderBy: { createdAt: 'desc' }, take: 50, select: { durationMs: true, peakRssMb: true } }));
    return { control, failures, recent: { n: recent.length, maxRssMb: recent.length ? Math.max(...recent.map((r) => r.peakRssMb ?? 0)) : null, maxMs: recent.length ? Math.max(...recent.map((r) => r.durationMs ?? 0)) : null }, enabled: this.config.OCR_LAB_ENABLED === 'on', stopped: this.ocr.emergencyStopped(), liveOcr: this.config.OCR_ENABLED === 'on', limits: { maxBytes: MAX_DOC_BYTES, maxPixels: this.config.OCR_MAX_PIXELS, timeoutMs: this.config.OCR_TIMEOUT_MS, maxRssMb: this.config.OCR_MAX_RSS_MB, maxPdfPages: this.config.OCR_MAX_PDF_PAGES }, queue: this.ocr.runner.stats };
  }

  /** Paket 09.14: acil durdurma (tüm okumalar; yeniden başlatma gerekmez). Denetim kaydı tutulur. */
  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @HttpCode(200)
  @Post('acil-durdurma')
  async stop(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = z.object({ stopped: z.boolean(), reason: z.string().trim().min(3).max(300).optional() }).strict().parse(body);
    if (d.stopped && !d.reason) throw new DomainError('Durdurma nedenini yazın', 'REASON_REQUIRED');
    await this.ocr.setStopped(d.stopped, d.reason ?? null, ctx.userId);
    await this.db.tx(ctx, (tx) => tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: d.stopped ? 'ocr.emergency_stop' : 'ocr.resume', entity: 'ocr_control', entityId: null, data: { reason: d.reason ?? null } } }));
    return this.ocr.control();
  }

  /** Dosyayı okur; hiçbir kayıt oluşturmaz. Yanıt: iyileştirilmiş kopya, metin, tür, alanlar, doğrulama, öneriler, süre, bellek. */
  @Roles('CENTER_ADMIN')
  @HttpCode(200)
  @Post('oku')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOC_BYTES } }))
  async read(@Auth() ctx: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    this.assertOpen();
    const d = ReadDto.parse({ kind: body.kind || undefined, method: body.method || undefined });
    if (!file) throw new DomainError('Test için bir fiş, fatura veya rapor dosyası seçin', 'FILE_REQUIRED', 400);
    const sourceKind = detectInput(file.buffer);
    if (sourceKind === 'unknown') throw new DomainError('Yalnız fotoğraf (JPEG, PNG, WEBP, HEIC) veya PDF test edilebilir', 'FILE_TYPE');
    let out;
    try {
      out = await this.ocr.runner.read(file.buffer, { method: d.method ?? 'otomatik', returnImage: true, leaseWaitMs: 30_000 });
    } catch (e) {
      if (e instanceof OcrStopped) throw new DomainError(e.message, 'OCR_STOPPED', 409);
      if (e instanceof OcrDeferred) throw new DomainError(`${e.message}. Birkaç dakika sonra tekrar deneyin.`, 'OCR_BUSY', 503);
      if (e instanceof OcrRejected) throw new DomainError(e.message, 'OCR_REJECTED', 422);
      throw new DomainError(`Okuma tamamlanamadı: ${e instanceof Error ? e.message : String(e)}`, 'OCR_FAILED', 500);
    }
    const classified = core.classifyDocument({ fileName: '', text: out.text });
    const kind = (d.kind ?? classified.type) as core.DocType;
    const validation = core.validateDocument({ text: out.text, kind, lines: out.lines, context: { today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date()) } });
    const receipt = core.extractReceipt(out.text);
    const zpos = kind === 'Z_RAPORU' || kind === 'POS_SLIP' ? core.extractZPos(out.text, kind) : null;
    // Öneriler: yalnız okuma (salt okunur sorgu); hiçbir kayıt yazılmaz
    const sug = await this.db.tx(ctx, async (tx) => {
      const categories = await tx.expenseCategory.findMany({ where: { active: true, kind: 'OPEX' }, select: { id: true, name: true } });
      const cps = await tx.counterparty.findMany({ where: { active: true }, select: { id: true, name: true, taxId: true } });
      const cat = core.suggestCategory(receipt, out.text, categories, []);
      const cp = core.matchCounterparty(receipt, cps);
      return {
        category: cat ? { name: categories.find((c) => c.id === cat.categoryId)?.name ?? null, confidence: cat.confidence, reason: cat.reason } : null,
        counterparty: cp ? { name: cps.find((c) => c.id === cp.counterpartyId)?.name ?? null, confidence: cp.confidence, reason: cp.reason } : null,
      };
    });
    return {
      sourceKind,
      kind,
      kindLabel: core.DOC_TYPE_LABEL[kind],
      kindGuess: { type: classified.type, confidence: classified.confidence, reasons: classified.reasons },
      text: out.text,
      lines: out.lines,
      engineConf: out.conf,
      processedImage: out.image ? `data:image/jpeg;base64,${out.image}` : null,
      prep: out.prep,
      validation,
      zpos,
      receiptLines: receipt.lines.value ?? [],
      suggestions: sug,
      durationMs: out.totalMs,
      ocrMs: out.ocrMs,
      peakRssMb: out.peakRssMb,
      stored: false,
    };
  }

  /** Okunan değerleri kullanıcının girdiği gerçek değerlerle karşılaştırır; yalnız doğru/yanlış sayıları saklanır */
  @Roles('CENTER_ADMIN')
  @HttpCode(201)
  @Post('karsilastir')
  compare(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = CompareDto.parse(body);
    const results = d.fields
      .filter((f) => f.actual !== null)
      .map((f) => ({ key: f.key, correct: core.compareField(f.key, f.read, f.actual), read: f.read !== null && f.read.trim() !== '', present: !!f.actual?.trim(), readValue: f.read, actualValue: f.actual }));
    if (!results.length) throw new DomainError('Karşılaştırmak için en az bir alanın gerçek değerini girin (belgede yoksa boş bırakıp "belgede yok" işaretleyin)', 'NOTHING_TO_COMPARE');
    const correct = results.filter((r) => r.correct).length;
    return this.db.tx(ctx, async (tx) => {
      const run = await tx.ocrTestRun.create({
        data: { tenantId: ctx.tenantId, createdById: ctx.userId, docKind: d.kind, sampleOrigin: d.sampleOrigin, sourceKind: d.sourceKind, method: d.method, durationMs: d.durationMs, peakRssMb: d.peakRssMb, fieldsChecked: results.length, fieldsCorrect: correct, fields: Object.fromEntries(results.map((r) => [r.key, { c: r.correct, r: r.read, p: r.present }])) },
      });
      // Değerler yalnız bu yanıtta döner (saklanmaz, günlüğe yazılmaz)
      return {
        id: run.id,
        sampleOrigin: d.sampleOrigin,
        checked: results.length,
        correct,
        wrong: results.filter((r) => fieldStatus(r) === 'WRONG').length,
        empty: results.filter((r) => fieldStatus(r) === 'EMPTY').length,
        pct: Math.round((100 * correct) / results.length),
        durationMs: d.durationMs,
        peakRssMb: d.peakRssMb,
        fields: results.map((r) => ({ key: r.key, label: core.FIELD_LABEL[r.key], correct: r.correct, status: fieldStatus(r), statusLabel: FIELD_STATUS_LABEL[fieldStatus(r)], read: r.readValue, actual: r.actualValue })),
      };
    });
  }

  /**
   * Belge türüne ve alana göre doğruluk. Gerçek (REAL), sentetik (SYNTHETIC) ve türü belirtilmemiş eski (UNKNOWN) sonuçlar
   * ayrı bölümlerdir; birbirine karıştırılmaz ve gerçek doğruluk yalnız REAL bölümünden okunur. Alan değerleri saklanmaz.
   */
  @Roles('CENTER_ADMIN')
  @Get('rapor')
  report(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const runs = await tx.ocrTestRun.findMany({ orderBy: { createdAt: 'desc' }, take: 5000 });
      const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)] : null);
      const section = (origin: 'REAL' | 'SYNTHETIC' | 'UNKNOWN') => {
        const own = runs.filter((r) => (r.sampleOrigin ?? 'UNKNOWN') === origin);
        const byKind = new Map<string, { runs: number; checked: number; correct: number; wrong: number; empty: number; ms: number[]; rss: number[] }>();
        const byField = new Map<string, { checked: number; correct: number; wrong: number; empty: number }>();
        for (const r of own) {
          const k = byKind.get(r.docKind) ?? { runs: 0, checked: 0, correct: 0, wrong: 0, empty: 0, ms: [], rss: [] };
          k.runs++;
          k.checked += r.fieldsChecked;
          k.correct += r.fieldsCorrect;
          if (r.durationMs !== null) k.ms.push(r.durationMs);
          if (r.peakRssMb !== null) k.rss.push(r.peakRssMb);
          for (const [key, v] of Object.entries(r.fields as Record<string, { c: boolean; r: boolean; p: boolean }>)) {
            const f = byField.get(key) ?? { checked: 0, correct: 0, wrong: 0, empty: 0 };
            f.checked++;
            const st = fieldStatus({ correct: v.c, read: v.r, present: v.p });
            if (st === 'CORRECT') f.correct++;
            else if (st === 'WRONG') (f.wrong++, k.wrong++);
            else (f.empty++, k.empty++);
            byField.set(key, f);
          }
          byKind.set(r.docKind, k);
        }
        const checked = own.reduce((s2, r) => s2 + r.fieldsChecked, 0);
        const correct = own.reduce((s2, r) => s2 + r.fieldsCorrect, 0);
        return {
          origin,
          label: origin === 'REAL' ? 'Gerçek belgeler' : origin === 'SYNTHETIC' ? 'Sentetik test belgeleri' : 'Türü belirtilmemiş eski sonuçlar',
          total: { runs: own.length, checked, correct, pct: checked ? Math.round((100 * correct) / checked) : null, medianMs: median(own.map((r) => r.durationMs).filter((x): x is number => x !== null)), maxRssMb: own.some((r) => r.peakRssMb !== null) ? Math.max(...own.map((r) => r.peakRssMb ?? 0)) : null },
          byKind: [...byKind.entries()].map(([kind, k]) => ({ kind, label: core.DOC_TYPE_LABEL[kind as core.DocType] ?? kind, runs: k.runs, checked: k.checked, correct: k.correct, wrong: k.wrong, empty: k.empty, pct: k.checked ? Math.round((100 * k.correct) / k.checked) : null, medianMs: median(k.ms), maxRssMb: k.rss.length ? Math.max(...k.rss) : null })),
          byField: [...byField.entries()].map(([key, f]) => ({ key, label: core.FIELD_LABEL[key as core.FieldKey] ?? key, ...f, pct: f.checked ? Math.round((100 * f.correct) / f.checked) : null })).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0)),
        };
      };
      const sections = (['REAL', 'SYNTHETIC', 'UNKNOWN'] as const).map(section).filter((x) => x.origin !== 'UNKNOWN' || x.total.runs > 0);
      return {
        note: 'Gerçek ve sentetik sonuçlar ayrı hesaplanır ve birleştirilmez. Gerçek doğruluk yalnız "Gerçek belgeler" bölümüdür. Örnek az ise oran genellenemez.',
        sections,
        // Geriye uyumluluk: eski ekran alanları yalnız gerçek belge bölümünden
        total: sections[0].total,
        byKind: sections[0].byKind,
        byField: sections[0].byField.map((f) => ({ ...f, misread: f.wrong, missed: f.empty })),
      };
    });
  }

  /** Test sonuçlarını temizler (belge yoktur; yalnız sayılar) */
  @Roles('CENTER_ADMIN')
  @HttpCode(200)
  @Delete('rapor')
  clear(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => ({ deleted: (await tx.ocrTestRun.deleteMany({})).count }));
  }
}

type FieldStatus = 'CORRECT' | 'WRONG' | 'EMPTY';
const FIELD_STATUS_LABEL: Record<FieldStatus, string> = { CORRECT: 'Doğru', WRONG: 'Hatalı okundu', EMPTY: 'Okunamadı (boş)' };
/** Doğru; okundu ama yanlış (finansal risk); boş (okunamadı veya belgede olmayan alana değer verilmedi) */
function fieldStatus(r: { correct: boolean; read: boolean; present: boolean }): FieldStatus {
  if (r.correct) return 'CORRECT';
  return r.read ? 'WRONG' : 'EMPTY';
}
