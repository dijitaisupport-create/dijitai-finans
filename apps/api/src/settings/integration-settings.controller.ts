import { Body, Controller, Get, HttpCode, Inject, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { OcrService } from '../documents/ocr.service';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { Auth, RequirePermission, Roles } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { IntegrationService } from './integration.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AppConfig, CONFIG } from '../config';

const text = (max: number) => z.string().trim().max(max);
/** Gizli alan: verilmezse değişmez, boş metin silinir, dolu metin şifrelenip kaydedilir */
const secret = z.string().max(500).optional();
const SettingsDto = z
  .object({
    smtpHost: text(200).nullable().optional(),
    smtpPort: z.number().int().min(1).max(65535).nullable().optional(),
    smtpSecure: z.boolean().optional(),
    smtpUser: text(200).nullable().optional(),
    smtpPassword: secret,
    mailFrom: text(200).nullable().optional(),
    vapidSubject: text(200).nullable().optional(),
    deliveryEnabled: z.boolean().optional(),
    ocrProvider: z.enum(['none', 'local']).optional(),
    ocrUnitCost: z.number().min(0).max(1000).optional(),
    ocrMonthlyLimit: z.number().int().min(0).max(1_000_000).nullable().optional(),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.smtpHost && !/^[a-z0-9.-]+$/i.test(v.smtpHost)) c.addIssue({ code: 'custom', path: ['smtpHost'], message: 'Sunucu adı yalnız harf, rakam, nokta ve tire içerebilir' });
    if (v.mailFrom && !/<?[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>?$/.test(v.mailFrom)) c.addIssue({ code: 'custom', path: ['mailFrom'], message: 'Gönderen adresini e-posta biçiminde girin (ör. Dijitai Finans <bildirim@alanadi.tr>)' });
    if (v.vapidSubject && !/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(v.vapidSubject)) c.addIssue({ code: 'custom', path: ['vapidSubject'], message: 'mailto:adres@alanadi.tr veya https:// adresi girin' });
  });

/**
 * Bağlantı ayarları (yalnız merkez yöneticisi + kullanıcı yönetimi izni). Gizli değerler hiçbir yanıtta, günlükte veya
 * denetim kaydında yer almaz; yalnız "tanımlı" bilgisi döner.
 */
@Controller('baglanti-ayarlari')
export class IntegrationSettingsController {
  constructor(
    private readonly db: PrismaService,
    private readonly svc: IntegrationService,
    private readonly notifications: NotificationsService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly ocrSvc: OcrService,
  ) {}

  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @Get()
  get(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const r = await this.svc.row(tx);
      const ch = await this.svc.channels(ctx.tenantId, tx);
      const usage = await tx.$queryRaw<{ jobs: bigint; pages: bigint; cost: string | null }[]>`
        SELECT count(*) AS jobs, coalesce(sum(pages), 0) AS pages, sum(cost)::text AS cost FROM ocr_job
        WHERE "createdAt" >= date_trunc('month', now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul' AND status = 'DONE'`;
      return {
        email: { host: r?.smtpHost ?? null, port: r?.smtpPort ?? null, secure: r?.smtpSecure ?? true, user: r?.smtpUser ?? null, hasPassword: !!r?.smtpPasswordEnc, mailFrom: r?.mailFrom ?? null, source: ch.source.email, ready: ch.email, reason: ch.reasons.email },
        push: { publicKey: r?.vapidPublicKey ?? null, hasPrivateKey: !!r?.vapidPrivateKeyEnc, subject: r?.vapidSubject ?? null, source: ch.source.push, ready: ch.push, reason: ch.reasons.push },
        delivery: { enabled: !!r?.deliveryEnabled, transport: ch.transport },
        ocr: { serverEnabled: this.config.OCR_ENABLED === 'on', queue: await this.ocrQueue(tx), provider: r?.ocrProvider ?? 'none', unitCost: r ? r.ocrUnitCost.toString() : '0', monthlyLimit: r?.ocrMonthlyLimit ?? null, monthJobs: Number(usage[0]?.jobs ?? 0), monthPages: Number(usage[0]?.pages ?? 0), monthCost: usage[0]?.cost ?? '0' },
        keyDerived: this.svc.box.derived,
        updatedAt: r?.updatedAt.toISOString() ?? null,
      };
    });
  }

  /** Okuma kuyruğu: bekleyen, çalışan, başarısız işler, son ertelenme nedeni ve sunucu sınırları (belge içeriği yok) */
  private async ocrQueue(tx: Tx) {
    const rows = await tx.$queryRaw<{ status: string; n: bigint }[]>`SELECT status, count(*) n FROM ocr_job WHERE "createdAt" >= now() - interval '30 days' GROUP BY 1`;
    const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
    const last = await tx.ocrJob.findFirst({ where: { status: { in: ['QUEUED', 'FAILED'] }, error: { not: null } }, orderBy: { createdAt: 'desc' }, select: { status: true, error: true, createdAt: true } });
    const c = this.config;
    return {
      queued: by.QUEUED ?? 0,
      running: by.RUNNING ?? 0,
      done: by.DONE ?? 0,
      failed: by.FAILED ?? 0,
      skipped: by.SKIPPED ?? 0,
      lastProblem: last ? { status: last.status, reason: last.error, at: last.createdAt.toISOString() } : null,
      limits: { concurrency: c.OCR_CONCURRENCY, timeoutSec: Math.round(c.OCR_TIMEOUT_MS / 1000), maxMemoryMb: c.OCR_MAX_RSS_MB, minFreeMb: c.OCR_MIN_FREE_MB, maxMegapixels: Math.round(c.OCR_MAX_PIXELS / 1e6) },
      process: { lastMs: this.ocrSvc.runner.stats.lastMs, peakMemoryMb: this.ocrSvc.runner.stats.peakRssMb },
    };
  }

  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @Put()
  put(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = SettingsDto.parse(body);
    if (d.ocrProvider === 'local' && this.config.OCR_ENABLED !== 'on') {
      throw new DomainError('Belge okuma sunucuda kapalı (özellik bayrağı). Sunucu belleği ölçülüp bayrak açılmadan etkinleştirilemez.', 'OCR_DISABLED', 409);
    }
    return this.db.tx(ctx, async (tx) => {
      const data: Record<string, unknown> = { updatedById: ctx.userId, updatedAt: new Date() };
      const changed: string[] = [];
      for (const k of ['smtpHost', 'smtpPort', 'smtpSecure', 'smtpUser', 'mailFrom', 'vapidSubject', 'deliveryEnabled', 'ocrProvider', 'ocrUnitCost', 'ocrMonthlyLimit'] as const) {
        if (d[k] === undefined) continue;
        data[k] = d[k] === '' ? null : d[k];
        changed.push(k);
      }
      if (d.smtpPassword !== undefined) {
        data.smtpPasswordEnc = d.smtpPassword === '' ? null : this.svc.box.seal(ctx.tenantId, d.smtpPassword);
        changed.push('smtpPassword');
      }
      await tx.integrationSetting.upsert({ where: { tenantId: ctx.tenantId }, create: { tenantId: ctx.tenantId, ...data }, update: data });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'integration.update', entity: 'integration_setting', entityId: ctx.tenantId, data: { fields: changed } } });
      return { ok: true, changed };
    });
  }

  /** Telefon bildirimi anahtar çifti sunucuda üretilir; özel anahtar şifreli saklanır, ekrana dönmez */
  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @HttpCode(200)
  @Post('vapid-uret')
  async generateVapid(@Auth() ctx: AuthContext) {
    const webpush = (await import('web-push')).default;
    const k = webpush.generateVAPIDKeys();
    return this.db.tx(ctx, async (tx) => {
      const data = { vapidPublicKey: k.publicKey, vapidPrivateKeyEnc: this.svc.box.seal(ctx.tenantId, k.privateKey), updatedById: ctx.userId, updatedAt: new Date() };
      await tx.integrationSetting.upsert({ where: { tenantId: ctx.tenantId }, create: { tenantId: ctx.tenantId, ...data }, update: data });
      // Eski anahtarla alınmış abonelikler yeni anahtarla çalışmaz
      const removed = (await tx.pushSubscription.deleteMany({})).count;
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'integration.vapid_generate', entity: 'integration_setting', entityId: ctx.tenantId, data: { removedSubscriptions: removed } } });
      return { publicKey: k.publicKey, removedSubscriptions: removed };
    });
  }

  /** Deneme e-postası yalnız işlemi yapan yöneticinin kendi adresine gider */
  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @HttpCode(200)
  @Post('eposta-dene')
  async testEmail(@Auth() ctx: AuthContext) {
    const cfg = await this.svc.channels(ctx.tenantId);
    if (!cfg.email) throw new DomainError(cfg.reasons.email ?? 'E-posta kanalı kapalı', 'EMAIL_UNAVAILABLE');
    const me = await this.db.tx(ctx, (tx) => tx.user.findUnique({ where: { id: ctx.userId }, select: { email: true } }));
    try {
      await this.notifications.send(cfg, { channel: 'EMAIL', to: me!.email, subject: 'Dijitai Finans: deneme e-postası', text: 'E-posta bağlantısı çalışıyor. Bu mesaj yalnız size gönderildi.', url: '/kontrol-ayarlari' });
    } catch (e) {
      throw new DomainError(`Gönderilemedi: ${(e instanceof Error ? e.message : String(e)).replace(/\S+@\S+/g, '…').slice(0, 200)}`, 'EMAIL_FAILED');
    }
    return { ok: true, transport: cfg.transport };
  }
}
