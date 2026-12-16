import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { NotificationsService } from './notifications.service';

const ListQuery = z.object({ durum: z.enum(['acik', 'tumu']).optional() }).strict();
const PushDto = z
  .object({
    endpoint: z.string().url().max(1000).startsWith('https://'),
    keys: z.object({ p256dh: z.string().min(10).max(300), auth: z.string().min(8).max(100) }),
  })
  .strip();
const PrefDto = z
  .object({ email: z.boolean(), push: z.boolean(), mutedKinds: z.array(z.enum(['DUE_REMINDER', 'OVERDUE', 'ESCALATION', 'EXPECTED_INVOICE', 'DIGEST'])).max(5) })
  .strict();
const DeliveryQuery = z.object({ durum: z.enum(['FAILED', 'PENDING', 'SENT', 'SKIPPED']).optional() }).strict();
const RunDto = z.object({ digest: z.boolean().optional() }).strict();

/**
 * Bildirim merkezi uçları. Her kullanıcı yalnız kendi bildirimlerini görür. Teslim kayıtları, yeniden deneme ve elle
 * çalıştırma yalnız merkez yöneticisinde. Patron rolüne kapalıdır.
 */
@Controller('bildirimler')
export class NotificationsController {
  constructor(
    private readonly db: PrismaService,
    private readonly svc: NotificationsService,
  ) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = ListQuery.parse(raw);
    const since = new Date(Date.now() - 45 * 86400000);
    return this.db.tx(ctx, async (tx) => {
      const where = { userId: ctx.userId, createdAt: { gte: since }, ...(q.durum === 'tumu' ? {} : { resolvedAt: null }) };
      const items = await tx.notification.findMany({ where, orderBy: [{ readAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }], take: 100 });
      const unread = await tx.notification.count({ where: { userId: ctx.userId, readAt: null, resolvedAt: null } });
      return {
        unread,
        items: items.map((n) => ({ id: n.id, kind: n.kind, severity: n.severity, title: n.title, body: n.body, href: n.href, businessId: n.businessId, amount: n.amount?.toFixed(2) ?? null, createdAt: n.createdAt.toISOString(), read: !!n.readAt, resolved: !!n.resolvedAt })),
      };
    });
  }

  @CenterStaff()
  @Get('sayac')
  count(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => ({ unread: await tx.notification.count({ where: { userId: ctx.userId, readAt: null, resolvedAt: null } }) }));
  }

  @CenterStaff()
  @HttpCode(200)
  @Post(':id/okundu')
  read(@Auth() ctx: AuthContext, @Param('id') id: string) {
    const nid = uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const r = await tx.notification.updateMany({ where: { id: nid, userId: ctx.userId, readAt: null }, data: { readAt: new Date() } });
      if (!r.count && !(await tx.notification.findFirst({ where: { id: nid, userId: ctx.userId } }))) throw new NotFoundException();
      return { ok: true };
    });
  }

  @CenterStaff()
  @HttpCode(200)
  @Post('tumunu-oku')
  readAll(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => ({ updated: (await tx.notification.updateMany({ where: { userId: ctx.userId, readAt: null }, data: { readAt: new Date() } })).count }));
  }

  /** Kendi bildirim tercihlerim (uygulama içi her zaman açık) */
  @CenterStaff()
  @Get('tercihler')
  prefs(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const p = await tx.notificationPreference.findUnique({ where: { tenantId_userId: { tenantId: ctx.tenantId, userId: ctx.userId } } });
      return { email: p?.email ?? true, push: p?.push ?? true, mutedKinds: p?.mutedKinds ?? [], updatedAt: p?.updatedAt.toISOString() ?? null };
    });
  }

  @CenterStaff()
  @Put('tercihler')
  setPrefs(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = PrefDto.parse(body);
    const muted = [...new Set(d.mutedKinds)];
    return this.db.tx(ctx, async (tx) => {
      await tx.notificationPreference.upsert({ where: { tenantId_userId: { tenantId: ctx.tenantId, userId: ctx.userId } }, create: { tenantId: ctx.tenantId, userId: ctx.userId, email: d.email, push: d.push, mutedKinds: muted }, update: { email: d.email, push: d.push, mutedKinds: muted, updatedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'notification.preferences', entity: 'notification_preference', entityId: ctx.userId, data: { email: d.email, push: d.push, mutedKinds: muted } } });
      return { ok: true };
    });
  }

  /** Bildirim geçmişim (90 gün): her bildirimin kanal teslim durumlarıyla */
  @CenterStaff()
  @Get('gecmis')
  history(@Auth() ctx: AuthContext) {
    const since = new Date(Date.now() - 90 * 86400000);
    return this.db.tx(ctx, async (tx) => {
      const items = await tx.notification.findMany({ where: { userId: ctx.userId, createdAt: { gte: since } }, orderBy: { createdAt: 'desc' }, take: 200, include: { deliveries: { where: { channel: { not: 'IN_APP' } }, select: { channel: true, status: true, lastError: true, sentAt: true } } } });
      return items.map((n) => ({ id: n.id, kind: n.kind, severity: n.severity, title: n.title, href: n.href, createdAt: n.createdAt.toISOString(), read: !!n.readAt, resolved: !!n.resolvedAt, deliveries: n.deliveries.map((d) => ({ channel: d.channel, status: d.status, lastError: d.lastError, sentAt: d.sentAt?.toISOString() ?? null })) }));
    });
  }

  /** Kanalların durumu ve telefon bildirimi için açık anahtar (gizli anahtar asla dönmez) */
  @CenterStaff()
  @Get('kanallar')
  async channels(@Auth() ctx: AuthContext) {
    const ch = await this.svc.channelsAvailable(ctx.tenantId);
    const mine = await this.db.tx(ctx, (tx) => tx.pushSubscription.count({ where: { userId: ctx.userId } }));
    return { email: ch.email, push: ch.push, transport: ch.transport, vapidPublicKey: ch.vapidPublicKey, reasons: ch.reasons, pushSubscribed: mine > 0 };
  }

  @CenterStaff()
  @Post('telefon-abonelik')
  subscribe(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = PushDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const ex = await tx.pushSubscription.findUnique({ where: { tenantId_endpoint: { tenantId: ctx.tenantId, endpoint: d.endpoint } } });
      if (ex && ex.userId !== ctx.userId) await tx.pushSubscription.delete({ where: { id: ex.id } });
      if (!ex || ex.userId !== ctx.userId) await tx.pushSubscription.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, endpoint: d.endpoint, p256dh: d.keys.p256dh, auth: d.keys.auth } });
      return { ok: true };
    });
  }

  @CenterStaff()
  @Delete('telefon-abonelik')
  unsubscribe(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => ({ removed: (await tx.pushSubscription.deleteMany({ where: { userId: ctx.userId } })).count }));
  }

  /** Deneme bildirimi: yalnız çağıran kullanıcıya */
  @CenterStaff()
  @Post('deneme')
  test(@Auth() ctx: AuthContext) {
    return this.svc.test(ctx.tenantId, ctx.userId);
  }

  /** Kontrolü şimdi çalıştır (yönetici): hatırlatma, gecikme, beklenen fatura; istenirse yönetici özeti */
  @Roles('CENTER_ADMIN')
  @Post('calistir')
  run(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = RunDto.parse(body ?? {});
    return this.svc.runTenant(ctx.tenantId, { forceDigest: d.digest });
  }

  /** Teslim kayıtları (yönetici) */
  @Roles('CENTER_ADMIN')
  @Get('teslimler')
  deliveries(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = DeliveryQuery.parse(raw ?? {});
    return this.db.tx(ctx, async (tx) => {
      const counts = Object.fromEntries((await tx.notificationDelivery.groupBy({ by: ['status'], where: { channel: { not: 'IN_APP' } }, _count: true })).map((g) => [g.status, g._count]));
      const rows = await tx.notificationDelivery.findMany({ where: { channel: { not: 'IN_APP' }, ...(q.durum ? { status: q.durum } : {}) }, orderBy: { createdAt: 'desc' }, take: 100, include: { notification: { select: { kind: true, title: true, userId: true } } } });
      const users = new Map((await tx.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const runs = await tx.notificationRun.findMany({ orderBy: [{ runDate: 'desc' }], take: 6 });
      return {
        counts: { FAILED: counts.FAILED ?? 0, PENDING: counts.PENDING ?? 0, SENT: counts.SENT ?? 0, SKIPPED: counts.SKIPPED ?? 0 },
        channels: await this.svc.channelsAvailable(ctx.tenantId, tx),
        runs: runs.map((r) => ({ job: r.job, runDate: r.runDate.toISOString().slice(0, 10), finishedAt: r.finishedAt?.toISOString() ?? null, created: r.created, error: r.error })),
        items: rows.map((r) => ({ id: r.id, channel: r.channel, status: r.status, attempts: r.attempts, lastError: r.lastError, sentAt: r.sentAt?.toISOString() ?? null, nextAttemptAt: r.nextAttemptAt.toISOString(), createdAt: r.createdAt.toISOString(), kind: r.notification.kind, title: r.notification.title, user: users.get(r.notification.userId) ?? '—' })),
      };
    });
  }

  /** Başarısız teslimi güvenli yeniden dene: yalnız FAILED olan, deneme sayısı sıfırlanarak kuyruğa döner */
  @Roles('CENTER_ADMIN')
  @HttpCode(200)
  @Post('teslimler/:id/yeniden')
  async retry(@Auth() ctx: AuthContext, @Param('id') id: string) {
    const did = uuid.parse(id);
    await this.db.tx(ctx, async (tx) => {
      const r = await tx.notificationDelivery.updateMany({ where: { id: did, status: 'FAILED' }, data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null } });
      if (!r.count) throw new DomainError('Yalnız başarısız teslim yeniden denenebilir', 'NOT_FAILED', 409);
    });
    return this.svc.dispatch(ctx.tenantId);
  }
}
