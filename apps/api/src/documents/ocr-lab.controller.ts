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
      .map((f) => ({ key: f.key, correct: core.compareField(f.key, f.read, f.actual), read: f.read !== null, present: !!f.actual?.trim() }));
    if (!results.length) throw new DomainError('Karşılaştırmak için en az bir alanın gerçek değerini girin (belgede yoksa boş bırakıp "belgede yok" işaretleyin)', 'NOTHING_TO_COMPARE');
    const correct = results.filter((r) => r.correct).length;
    return this.db.tx(ctx, async (tx) => {
      const run = await tx.ocrTestRun.create({
        data: { tenantId: ctx.tenantId, createdById: ctx.userId, docKind: d.kind, sourceKind: d.sourceKind, method: d.method, durationMs: d.durationMs, peakRssMb: d.peakRssMb, fieldsChecked: results.length, fieldsCorrect: correct, fields: Object.fromEntries(results.map((r) => [r.key, { c: r.correct, r: r.read, p: r.present }])) },
      });
      return { id: run.id, checked: results.length, correct, pct: Math.round((100 * correct) / results.length), fields: results.map((r) => ({ key: r.key, label: core.FIELD_LABEL[r.key], correct: r.correct })) };
    });
  }

  /** Belge türüne ve alana göre doğruluk (yalnız bu ekranda karşılaştırılan belgeler; sentetik değil) */
  @Roles('CENTER_ADMIN')
  @Get('rapor')
  report(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const runs = await tx.ocrTestRun.findMany({ orderBy: { createdAt: 'desc' }, take: 2000 });
      const byKind = new Map<string, { runs: number; checked: number; correct: number; ms: number[]; rss: number[] }>();
      const byField = new Map<string, { checked: number; correct: number; misread: number; missed: number }>();
      for (const r of runs) {
        const k = byKind.get(r.docKind) ?? { runs: 0, checked: 0, correct: 0, ms: [], rss: [] };
        k.runs++;
        k.checked += r.fieldsChecked;
        k.correct += r.fieldsCorrect;
        if (r.durationMs !== null) k.ms.push(r.durationMs);
        if (r.peakRssMb !== null) k.rss.push(r.peakRssMb);
        byKind.set(r.docKind, k);
        for (const [key, v] of Object.entries(r.fields as Record<string, { c: boolean; r: boolean; p: boolean }>)) {
          const f = byField.get(key) ?? { checked: 0, correct: 0, misread: 0, missed: 0 };
          f.checked++;
          if (v.c) f.correct++;
          else if (v.r) f.misread++;
          else f.missed++;
          byField.set(key, f);
        }
      }
      const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)] : null);
      return {
        note: 'Yalnız bu ekranda gerçek değerle karşılaştırılan belgelerden hesaplanır. Örnek az ise oran genellenemez.',
        total: { runs: runs.length, checked: runs.reduce((s, r) => s + r.fieldsChecked, 0), correct: runs.reduce((s, r) => s + r.fieldsCorrect, 0) },
        byKind: [...byKind.entries()].map(([kind, k]) => ({ kind, label: core.DOC_TYPE_LABEL[kind as core.DocType] ?? kind, runs: k.runs, checked: k.checked, correct: k.correct, pct: k.checked ? Math.round((100 * k.correct) / k.checked) : null, medianMs: median(k.ms), maxRssMb: k.rss.length ? Math.max(...k.rss) : null })),
        byField: [...byField.entries()].map(([key, f]) => ({ key, label: core.FIELD_LABEL[key as core.FieldKey] ?? key, ...f, pct: f.checked ? Math.round((100 * f.correct) / f.checked) : null })).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0)),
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
