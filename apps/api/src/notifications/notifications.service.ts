import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { AppConfig, CONFIG } from '../config';
import { AuthContext, inScope, Permission, ROLE_DEFAULT_PERMISSIONS, Scope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { BillsController } from '../bills/bills.controller';
import { controlSettings, ControlSettings } from '../settings/control-settings.controller';
import { ChannelConfig, IntegrationService } from '../settings/integration.service';
import { OpsStatusService } from '../ops/ops-status.service';
import { AiFindingsService } from '../ai/findings.service';
import { AiDataService } from '../ai/ai-data.service';

export type NotificationKind = 'DUE_REMINDER' | 'OVERDUE' | 'ESCALATION' | 'EXPECTED_INVOICE' | 'DIGEST' | 'TEST' | 'SYSTEM';
type Channel = 'EMAIL' | 'PUSH';

interface Draft {
  userId: string;
  kind: NotificationKind;
  dedupKey: string;
  refKey: string | null;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string;
  href: string | null;
  businessId: string | null;
  amount: string | null;
}
interface Recipient {
  id: string;
  email: string;
  role: 'CENTER_ADMIN' | 'FINANCE_STAFF';
  scope: Scope;
  permissions: Permission[];
}
/** Dışarı giden mesaj: tutar, cari veya kişi adı içermez; ayrıntı uygulamada görülür */
export interface OutboundMessage {
  channel: Channel;
  to: string;
  subject: string;
  text: string;
  url: string;
}
export interface RunResult {
  created: number;
  resolved: number;
  digest: boolean;
  dispatched: { sent: number; failed: number; skipped: number; retry: number };
}

const MAX_ATTEMPTS = 5;
/** Dışarı (e-posta/telefon) gönderilen türler; günlük gecikme listesi yalnız uygulama içidir */
const EXTERNAL: Record<Channel, NotificationKind[]> = {
  EMAIL: ['ESCALATION', 'DIGEST', 'TEST', 'SYSTEM'],
  PUSH: ['DUE_REMINDER', 'ESCALATION', 'EXPECTED_INVOICE', 'DIGEST', 'TEST', 'SYSTEM'],
};
const GENERIC: Record<NotificationKind, string> = {
  DUE_REMINDER: 'Vadesi yaklaşan ödeme var',
  OVERDUE: 'Vadesi geçmiş ödemeler var',
  ESCALATION: 'Gecikmiş ödeme yöneticiye bildirildi',
  EXPECTED_INVOICE: 'Beklenen fatura henüz kaydedilmedi',
  DIGEST: 'Günlük özet hazır',
  TEST: 'Deneme bildirimi',
  SYSTEM: 'Sistem uyarısı: yedek veya sunucu kontrol edilmeli',
};
const tl = (v: string | core.Decimal) => `${core.money(v.toString()).toNumber().toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`;
const trDate = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const hourInTz = (tz: string, now: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(now)) % 24;

/**
 * Bildirim merkezi: ödenecekler ve masraf kartlarından vade hatırlatması (7/3/1/0 gün, ayarlı), günlük gecikme kontrolü,
 * gecikme eşiğinde yöneticiye bildirim, beklenen ama gelmeyen fatura, yönetici özeti. Tekil anahtar mükerrer bildirimi
 * engeller; borç kapanınca bildirim sonlanır ve bekleyen teslimler iptal edilir. Dış kanallar kuyruktan, sınırlı ve
 * artan aralıklı yeniden denemeyle gönderilir. Test ve geliştirmede hiçbir şey dışarı gönderilmez (capture).
 */
@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Bildirim');
  private timer: NodeJS.Timeout | null = null;
  private readonly bills: BillsController;
  /** capture modunda "gönderilen" mesajlar (yalnız bellekte; test doğrulaması için) */
  readonly captured: OutboundMessage[] = [];

  constructor(
    private readonly db: PrismaService,
    ledger: LedgerService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly integrations: IntegrationService,
    private readonly ops: OpsStatusService,
    private readonly ai: AiFindingsService,
    private readonly aiData: AiDataService,
  ) {
    this.bills = new BillsController(db, ledger);
  }

  onModuleInit() {
    if (this.config.NOTIFY_SCHEDULER !== 'on') return;
    const every = this.config.NOTIFY_INTERVAL_MIN * 60_000;
    this.timer = setInterval(() => void this.tick(), every);
    this.timer.unref();
    setTimeout(() => void this.tick(), 30_000).unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Zamanlayıcı: her müşteri kendi bağlamında ve kendi kilidiyle işlenir; hata diğer müşteriyi durdurmaz */
  async tick(now = new Date()) {
    const ids = await this.db.client.$queryRaw<{ id: string }[]>`SELECT id FROM notify_tenant_ids()`;
    for (const { id } of ids) {
      try {
        await this.runTenant(id, { now });
      } catch (e) {
        this.log.error(`Müşteri ${id.slice(0, 8)} bildirim çalışması başarısız: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  /** Kanalların durumu (gizli değerler dönmez) */
  async channelsAvailable(tenantId: string, tx?: Tx) {
    const ch = await this.integrations.channels(tenantId, tx);
    return { transport: ch.transport, email: ch.email, push: ch.push, vapidPublicKey: ch.vapidPublicKey, reasons: ch.reasons };
  }

  /** Bir müşteri için: üret, kapananları sonlandır, gerekirse özet hazırla, kuyruğu gönder */
  async runTenant(tenantId: string, opts: { now?: Date; forceDigest?: boolean } = {}): Promise<RunResult> {
    const now = opts.now ?? new Date();
    const today = core.todayInTz(this.config.APP_TIMEZONE, now);
    const locked = await this.db.tx({ tenantId }, async (tx) => {
      const [{ ok }] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${`notify:${tenantId}`})) AS ok`;
      return ok;
    });
    if (!locked) return { created: 0, resolved: 0, digest: false, dispatched: { sent: 0, failed: 0, skipped: 0, retry: 0 } };
    const settings = await this.db.tx({ tenantId }, (tx) => controlSettings(tx));
    const recipients = await this.recipients(tenantId);
    const sys = this.systemCtx(tenantId);
    const due = await this.bills.due(sys, {});
    const { drafts, openRefs } = await this.build(tenantId, due, settings, recipients, today);
    await this.systemAlerts(tenantId, recipients, drafts, openRefs, now);
    const wantDigest = opts.forceDigest || hourInTz(this.config.APP_TIMEZONE, now) >= settings.digestHour;
    let digest = false;
    if (wantDigest) {
      const fresh = await this.db.tx({ tenantId }, async (tx) => {
        const r = await tx.$executeRaw`INSERT INTO notification_run ("tenantId", job, "runDate") VALUES (${tenantId}::uuid, 'DIGEST', ${today}::date) ON CONFLICT DO NOTHING`;
        return r === 1;
      });
      if (fresh || opts.forceDigest) {
        const aiOpen = await this.aiDigestCounts(tenantId, recipients);
        drafts.push(...this.digest(due, recipients, today, aiOpen));
        drafts.push(...(await this.ownerDigest(tenantId, today)));
        digest = true;
      }
    }
    const created = await this.save(tenantId, drafts, settings);
    const resolved = await this.resolveClosed(tenantId, openRefs);
    await this.db.tx({ tenantId }, (tx) => tx.$executeRaw`
      INSERT INTO notification_run ("tenantId", job, "runDate", "finishedAt", created) VALUES (${tenantId}::uuid, 'DAILY', ${today}::date, now(), ${created})
      ON CONFLICT ("tenantId", job, "runDate") DO UPDATE SET "finishedAt" = now(), created = notification_run.created + EXCLUDED.created`);
    // Bu çalıştırmada oluşan teslimler de gönderilsin: zaman, kayıtlar yazıldıktan sonra alınır
    const dispatched = await this.dispatch(tenantId, opts.now ?? new Date());
    return { created, resolved, digest, dispatched };
  }

  /**
   * Sistem uyarıları (Paket 06): yedek başarısız/gecikmiş, sunucu dışı kopya doğrulanmadı, geri yükleme doğrulaması
   * başarısız, disk dolu, hizmet durdu. Yalnız merkez yöneticilerine; sorun sürdükçe tek bildirim, sorun kalkınca sonlanır.
   */
  private async systemAlerts(tenantId: string, rcp: Recipient[], drafts: Draft[], openRefs: Set<string>, now: Date) {
    if (!this.ops.configured) return;
    const ids = (await this.db.client.$queryRaw<{ id: string }[]>`SELECT id FROM notify_tenant_ids()`).map((r) => r.id);
    if (!this.ops.alertTenants(ids).includes(tenantId)) return;
    const alerts = await this.ops.alerts(now);
    for (const a of alerts) {
      const ref = `sys:${a.key}`;
      openRefs.add(ref);
      for (const r of rcp.filter((x) => x.role === 'CENTER_ADMIN'))
        drafts.push({ userId: r.id, kind: 'SYSTEM', dedupKey: ref, refKey: ref, severity: a.severity, title: a.title, body: a.body, href: '/sistem-durumu', businessId: null, amount: null });
    }
  }

  private systemCtx(tenantId: string): AuthContext {
    return { userId: '', tenantId, role: 'CENTER_ADMIN', name: 'Sistem', permissions: ROLE_DEFAULT_PERMISSIONS.CENTER_ADMIN as Permission[], scope: { all: true, businessIds: [], branchIds: [] } };
  }

  private async recipients(tenantId: string): Promise<Recipient[]> {
    const users = await this.db.tx({ tenantId }, (tx) => tx.user.findMany({ where: { status: 'ACTIVE', role: { in: ['CENTER_ADMIN', 'FINANCE_STAFF'] } }, include: { scopes: true } }));
    return users
      .map((u) => {
        const businessIds = u.scopes.filter((s) => s.businessId && !s.branchId).map((s) => s.businessId!);
        const branchIds = u.scopes.filter((s) => s.branchId).map((s) => s.branchId!);
        const all = u.role === 'CENTER_ADMIN' && u.scopes.length === 0;
        const permissions = Array.from(new Set([...ROLE_DEFAULT_PERMISSIONS[u.role as Recipient['role']], ...(u.permissions as Permission[])]));
        return { id: u.id, email: u.email, role: u.role as Recipient['role'], scope: { all, businessIds, branchIds }, permissions };
      })
      .filter((r) => r.scope.all || r.scope.businessIds.length || r.scope.branchIds.length);
  }

  private async build(tenantId: string, due: Awaited<ReturnType<BillsController['due']>>, s: ControlSettings, rcp: Recipient[], today: string) {
    const drafts: Draft[] = [];
    const openRefs = new Set<string>();
    const admins = rcp.filter((r) => r.role === 'CENTER_ADMIN');
    const cardIds = [...new Set(due.cards.map((c) => c.cardId))];
    const invoiceDay = new Map(
      (await this.db.tx({ tenantId }, (tx) => tx.recurringExpense.findMany({ where: { id: { in: cardIds } }, select: { id: true, invoiceDay: true } }))).map((c) => [c.id, c.invoiceDay]),
    );
    const overdueByUser = new Map<string, { n: number; amount: core.Decimal }>();

    for (const p of due.payables) {
      const ref = `pay:${p.journalId}`;
      openRefs.add(ref);
      const left = core.daysBetween(today, p.dueDate);
      const who = p.counterparty ?? p.memo ?? 'Carisi belirtilmemiş borç';
      const partial = core.money(p.open).lt(core.money(p.amount));
      const amountText = `${tl(p.open)}${partial ? ` (kalan; toplam ${tl(p.amount)})` : ''}`;
      const to = rcp.filter((r) => inScope(r.scope, p.businessId, p.branchId));
      if (left >= 0 && s.reminderDays.includes(left)) {
        for (const r of to)
          drafts.push({ userId: r.id, kind: 'DUE_REMINDER', dedupKey: `due:${p.journalId}:${p.dueDate}:${left}`, refKey: ref, severity: left <= 1 ? 'warning' : 'info', title: left === 0 ? `Bugün vadesi dolan ödeme: ${who}` : `${left} gün sonra vadesi dolan ödeme: ${who}`, body: `${amountText}, vade ${trDate(p.dueDate)}.`, href: p.counterpartyId ? `/cariler/${p.counterpartyId}` : '/odenecekler', businessId: p.businessId, amount: p.open });
      }
      if (left < 0) {
        for (const r of to) {
          const o = overdueByUser.get(r.id) ?? { n: 0, amount: core.money(0) };
          o.n += 1;
          o.amount = o.amount.plus(core.money(p.open));
          overdueByUser.set(r.id, o);
        }
        if (-left >= s.escalateDays) {
          for (const r of admins.filter((a) => inScope(a.scope, p.businessId, p.branchId)))
            drafts.push({ userId: r.id, kind: 'ESCALATION', dedupKey: `esc:${p.journalId}:${p.dueDate}`, refKey: ref, severity: 'critical', title: `${-left} gündür ödenmemiş: ${who}`, body: `${amountText}, vade ${trDate(p.dueDate)}. Ödendiyse ödeme kaydını girin; ödenmediyse ödeme planı yapın.`, href: p.counterpartyId ? `/cariler/${p.counterpartyId}` : '/odenecekler', businessId: p.businessId, amount: p.open });
        }
      }
    }
    for (const c of due.cards) {
      const ref = `card:${c.cardId}:${c.period}`;
      openRefs.add(ref);
      const to = rcp.filter((r) => inScope(r.scope, c.businessId, c.branchId));
      const left = core.daysBetween(today, c.dueDate);
      const amt = c.expected ? `Tahmini ${tl(c.expected)}` : 'Tutar belirsiz';
      if (left >= 0 && s.reminderDays.includes(left)) {
        for (const r of to)
          drafts.push({ userId: r.id, kind: 'DUE_REMINDER', dedupKey: `due:card:${c.cardId}:${c.period}:${left}`, refKey: ref, severity: left <= 1 ? 'warning' : 'info', title: left === 0 ? `Bugün ödenecek: ${c.name}` : `${left} gün sonra ödenecek: ${c.name}`, body: `${amt}, son ödeme ${trDate(c.dueDate)}. Fatura henüz kaydedilmedi.`, href: `/masraf-kartlari?ay=${c.period}`, businessId: c.businessId, amount: c.expected });
      }
      const day = invoiceDay.get(c.cardId);
      const expectedBy = day ? `${c.period}-${String(day).padStart(2, '0')}` : c.dueDate;
      if (today > expectedBy) {
        for (const r of to)
          drafts.push({ userId: r.id, kind: 'EXPECTED_INVOICE', dedupKey: `exp:${c.cardId}:${c.period}`, refKey: ref, severity: 'warning', title: `Beklenen fatura gelmedi: ${c.name}`, body: `${c.period} dönemi faturası ${trDate(expectedBy)} tarihinde bekleniyordu. ${amt}.`, href: `/masraf-kartlari?ay=${c.period}`, businessId: c.businessId, amount: c.expected });
      }
    }
    // Mal kabul edildi, faturası 7 günden uzun süredir gelmedi (kısmi faturalanmış kabulde kalan miktar için)
    const receipts = await this.db.tx({ tenantId }, (tx) => tx.$queryRaw<{ id: string; businessId: string; branchId: string | null; waybillNo: string; receivedDate: Date; supplier: string }[]>`
      SELECT g.id, g."businessId", g."branchId", g."waybillNo", g."receivedDate", c.name supplier
      FROM goods_receipt g JOIN counterparty c ON c.id = g."counterpartyId" AND c."tenantId" = g."tenantId"
      WHERE g.kind = 'RECEIPT' AND g."cancelledAt" IS NULL AND EXISTS (
        SELECT 1 FROM goods_receipt_line l WHERE l."receiptId" = g.id AND l."tenantId" = g."tenantId" AND l.quantity
          - COALESCE((SELECT SUM(r.quantity) FROM goods_receipt_line r JOIN goods_receipt rg ON rg.id = r."receiptId" AND rg."tenantId" = r."tenantId" WHERE r."returnOfLineId" = l.id AND rg."cancelledAt" IS NULL), 0)
          - COALESCE((SELECT SUM(i.quantity) FROM goods_receipt_invoice i WHERE i."lineId" = l.id), 0) > 0.0005)`);
    for (const g of receipts) {
      const ref = `receipt:${g.id}`;
      openRefs.add(ref);
      const received = g.receivedDate.toISOString().slice(0, 10);
      const waited = core.daysBetween(received, today);
      if (waited <= 7) continue;
      for (const r of rcp.filter((x) => inScope(x.scope, g.businessId, g.branchId)))
        drafts.push({ userId: r.id, kind: 'EXPECTED_INVOICE', dedupKey: `exp:receipt:${g.id}`, refKey: ref, severity: 'warning', title: `İrsaliyenin faturası gelmedi: ${g.supplier}`, body: `${g.waybillNo} numaralı irsaliyeyle ${trDate(received)} tarihinde mal kabul edildi; ${waited} gündür faturası eşleşmedi.`, href: `/mal-kabul/${g.id}`, businessId: g.businessId, amount: null });
    }
    for (const [userId, o] of overdueByUser)
      drafts.push({ userId, kind: 'OVERDUE', dedupKey: `overdue:${today}`, refKey: null, severity: 'warning', title: `${o.n} ödemenin vadesi geçti`, body: `Toplam ${tl(o.amount)} gecikmiş borç var (günlük kontrol, ${trDate(today)}).`, href: '/odenecekler', businessId: null, amount: o.amount.toFixed(2) });
    return { drafts, openRefs };
  }

  /**
   * Dijitai AI (Paket 06/F): özet saatinde kurala dayalı denetçiler çalışır (harici çağrı yok); her alıcıya yalnız
   * kendi kapsamında ve izniyle görebildiği açık öncelikli bulgu sayısı yazılır.
   */
  private async aiDigestCounts(tenantId: string, rcp: Recipient[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (this.config.AI_SCHEDULE === 'off') return out;
    try {
      await this.ai.run(tenantId, { trigger: 'SCHEDULE' });
      for (const r of rcp) {
        const ctx: AuthContext = { userId: r.id, tenantId, role: r.role, name: '', permissions: r.permissions, scope: r.scope };
        const l = await this.ai.list(ctx, { status: 'open' });
        out.set(r.id, l.items.filter((i) => i.severity !== 'info').length);
      }
    } catch (e) {
      this.log.warn(`Dijitai AI günlük analizi çalışmadı: ${e instanceof Error ? e.message : String(e)}`);
    }
    return out;
  }

  /**
   * Patron günlük özeti: yalnız izinli toplu değerler (dünkü ve ay başından bugüne net satış, kullanılabilir nakit).
   * Satır, isim, kategori veya bulgu içermez. Kapsamı belirlenmemiş patron hesabına gönderilmez.
   */
  private async ownerDigest(tenantId: string, today: string): Promise<Draft[]> {
    const owners = await this.db.tx({ tenantId }, (tx) => tx.user.findMany({ where: { status: 'ACTIVE', role: 'OWNER' }, include: { scopes: true } }));
    const out: Draft[] = [];
    for (const o of owners) {
      const scope = { all: false, businessIds: o.scopes.filter((s) => s.businessId && !s.branchId).map((s) => s.businessId!), branchIds: o.scopes.filter((s) => s.branchId).map((s) => s.branchId!) };
      if (!scope.businessIds.length && !scope.branchIds.length) continue;
      const ctx: AuthContext = { userId: o.id, tenantId, role: 'OWNER', name: '', permissions: [], scope };
      try {
        const sm = await this.aiData.ownerSummary(ctx);
        const v = (k: { value: string | null }) => (k.value === null ? 'veri yok' : tl(k.value));
        const body = `Ay başından bugüne net satış ${v(sm.headline.netRevenue)}, yönetimsel sonuç ${v(sm.headline.managementResult)}, kullanılabilir nakit ${v(sm.headline.availableCash)}.${sm.missingSources.length ? ' Bazı kaynaklar eksik; sonuç geçicidir.' : ''}`;
        out.push({ userId: o.id, kind: 'DIGEST', dedupKey: `digest:${today}`, refKey: null, severity: 'info', title: `Günlük özet (${trDate(today)})`, body, href: '/ozet', businessId: null, amount: null });
      } catch (e) {
        this.log.warn(`Patron özeti hazırlanamadı: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return out;
  }

  private digest(due: Awaited<ReturnType<BillsController['due']>>, rcp: Recipient[], today: string, aiOpen: Map<string, number> = new Map()): Draft[] {
    const out: Draft[] = [];
    for (const r of rcp.filter((x) => x.role === 'CENTER_ADMIN')) {
      const pay = due.payables.filter((p) => inScope(r.scope, p.businessId, p.branchId));
      const over = pay.filter((p) => p.status === 'OVERDUE');
      const soon = pay.filter((p) => p.status === 'DUE_SOON');
      const cards = due.cards.filter((c) => inScope(r.scope, c.businessId, c.branchId) && c.status === 'OVERDUE');
      const alerts = due.alerts.invoices.filter((a) => inScope(r.scope, a.businessId)).length + due.alerts.cards.filter((a) => inScope(r.scope, a.businessId, a.branchId)).length;
      const sum = (xs: { open: string }[]) => tl(core.sum(xs.map((x) => x.open)));
      const parts = [
        over.length ? `${over.length} gecikmiş ödeme (${sum(over)})` : 'Gecikmiş ödeme yok',
        `7 gün içinde ${soon.length} ödeme (${sum(soon)})`,
        cards.length ? `${cards.length} masraf kartının faturası gelmedi` : null,
        alerts ? `${alerts} fiyat uyarısı` : null,
        due.summary.pendingInvoices.count ? `${due.summary.pendingInvoices.count} e-Fatura onay bekliyor` : null,
        aiOpen.get(r.id) ? `Dijitai AI'de ${aiOpen.get(r.id)} öncelikli bulgu` : null,
      ].filter(Boolean);
      out.push({ userId: r.id, kind: 'DIGEST', dedupKey: `digest:${today}`, refKey: null, severity: over.length ? 'warning' : 'info', title: `Günlük yönetici özeti (${trDate(today)})`, body: `${parts.join('. ')}.`, href: '/gunluk-ozet', businessId: null, amount: null });
    }
    return out;
  }

  /** Taslakları kaydeder; aynı tekil anahtar varsa yeni bildirim oluşmaz. Kanal teslim kayıtlarını açar. */
  private async save(tenantId: string, drafts: Draft[], s: ControlSettings): Promise<number> {
    if (!drafts.length) return 0;
    const ch = await this.channelsAvailable(tenantId);
    return this.db.tx({ tenantId }, async (tx) => {
      const subs = new Set((await tx.pushSubscription.findMany({ select: { userId: true } })).map((x) => x.userId));
      const prefs = new Map((await tx.notificationPreference.findMany()).map((p) => [p.userId, p]));
      let n = 0;
      for (const d of drafts) {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO notification ("tenantId", "userId", kind, "dedupKey", "refKey", severity, title, body, href, "businessId", amount)
          VALUES (${tenantId}::uuid, ${d.userId}::uuid, ${d.kind}, ${d.dedupKey}, ${d.refKey}, ${d.severity}, ${d.title}, ${d.body}, ${d.href}, ${d.businessId}::uuid, ${d.amount}::numeric)
          ON CONFLICT ("tenantId", "userId", "dedupKey") DO NOTHING RETURNING id`;
        if (!rows.length) continue;
        n++;
        await this.openDeliveries(tx, tenantId, rows[0].id, d.kind, d.userId, s, ch, subs, prefs.get(d.userId));
      }
      return n;
    });
  }

  private async openDeliveries(tx: Tx, tenantId: string, id: string, kind: NotificationKind, userId: string, s: Pick<ControlSettings, 'emailEnabled' | 'pushEnabled'>, ch: { email: boolean; push: boolean }, subs: Set<string>, pref?: { email: boolean; push: boolean; mutedKinds: string[] }) {
    const rows: Prisma.NotificationDeliveryCreateManyInput[] = [{ tenantId, notificationId: id, channel: 'IN_APP', status: 'SENT', sentAt: new Date() }];
    // Kullanıcı tercihi: kanal veya tür kapalıysa dış teslim açılmaz, nedeni kayda geçer (deneme bildirimi tercihten etkilenmez)
    const muted = kind !== 'TEST' && !!pref?.mutedKinds.includes(kind);
    const userOff = (c: 'email' | 'push') => kind !== 'TEST' && pref && !pref[c] ? `Kullanıcı tercihi: ${c === 'email' ? 'e-posta' : 'telefon bildirimi'} kapalı` : muted ? 'Kullanıcı tercihi: bu bildirim türü dış kanallarda kapalı' : null;
    if (s.emailEnabled && EXTERNAL.EMAIL.includes(kind)) {
      const off = userOff('email');
      rows.push(off ? { tenantId, notificationId: id, channel: 'EMAIL', status: 'SKIPPED', lastError: off } : ch.email ? { tenantId, notificationId: id, channel: 'EMAIL' } : { tenantId, notificationId: id, channel: 'EMAIL', status: 'SKIPPED', lastError: 'E-posta gönderim hizmeti tanımlı değil' });
    }
    if (s.pushEnabled && EXTERNAL.PUSH.includes(kind)) {
      const off = userOff('push');
      if (off) rows.push({ tenantId, notificationId: id, channel: 'PUSH', status: 'SKIPPED', lastError: off });
      else if (!ch.push) rows.push({ tenantId, notificationId: id, channel: 'PUSH', status: 'SKIPPED', lastError: 'Telefon bildirimi hizmeti tanımlı değil' });
      else if (!subs.has(userId)) rows.push({ tenantId, notificationId: id, channel: 'PUSH', status: 'SKIPPED', lastError: 'Kullanıcı telefon bildirimine izin vermedi' });
      else rows.push({ tenantId, notificationId: id, channel: 'PUSH' });
    }
    await tx.notificationDelivery.createMany({ data: rows, skipDuplicates: true });
  }

  /** Borç kapandı veya kart kaydedildi: bildirim sonlanır, bekleyen dış teslimler iptal edilir */
  private async resolveClosed(tenantId: string, openRefs: Set<string>): Promise<number> {
    return this.db.tx({ tenantId }, async (tx) => {
      const refs = [...openRefs];
      const closed = await tx.$queryRaw<{ id: string }[]>`
        UPDATE notification SET "resolvedAt" = now()
        WHERE "resolvedAt" IS NULL AND "refKey" IS NOT NULL AND NOT ("refKey" = ANY(${refs}::text[]))
        RETURNING id`;
      if (closed.length)
        await tx.notificationDelivery.updateMany({ where: { notificationId: { in: closed.map((c) => c.id) }, status: 'PENDING' }, data: { status: 'SKIPPED', lastError: 'Konu kapandı; bildirim sonlandı' } });
      return closed.length;
    });
  }

  /** Kuyruk: bekleyen dış teslimleri kilitleyerek (SKIP LOCKED) alır; başarısızlıkta artan aralıkla en çok 5 kez dener */
  async dispatch(tenantId: string, now = new Date()) {
    const res = { sent: 0, failed: 0, skipped: 0, retry: 0 };
    const cfg = await this.integrations.channels(tenantId);
    await this.db.tx(
      { tenantId },
      async (tx) => {
        const batch = await tx.$queryRaw<{ id: string; channel: Channel; attempts: number; kind: NotificationKind; userId: string; resolvedAt: Date | null; href: string | null; email: string }[]>`
          SELECT d.id, d.channel, d.attempts, n.kind, n."userId", n."resolvedAt", n.href, u.email
          FROM notification_delivery d JOIN notification n ON n.id = d."notificationId" JOIN app_user u ON u.id = n."userId"
          WHERE d.status = 'PENDING' AND d."nextAttemptAt" <= ${now}
          ORDER BY d."nextAttemptAt" LIMIT 50 FOR UPDATE OF d SKIP LOCKED`;
        for (const d of batch) {
          if (d.resolvedAt) {
            await tx.notificationDelivery.update({ where: { id: d.id }, data: { status: 'SKIPPED', lastError: 'Konu kapandı; bildirim sonlandı' } });
            res.skipped++;
            continue;
          }
          try {
            const url = `${this.config.PUBLIC_URL ?? ''}${d.href ?? '/'}`;
            if (d.channel === 'EMAIL') await this.send(cfg, { channel: 'EMAIL', to: d.email, subject: `Dijitai Finans: ${GENERIC[d.kind]}`, text: `${GENERIC[d.kind]}. Ayrıntıyı uygulamada görün: ${url}`, url });
            else {
              const subs = await tx.pushSubscription.findMany({ where: { userId: d.userId } });
              if (!subs.length) {
                await tx.notificationDelivery.update({ where: { id: d.id }, data: { status: 'SKIPPED', lastError: 'Kullanıcının telefon aboneliği kalmadı' } });
                res.skipped++;
                continue;
              }
              for (const sub of subs) await this.send(cfg, { channel: 'PUSH', to: sub.endpoint, subject: 'Dijitai Finans', text: GENERIC[d.kind], url: d.href ?? '/' }, sub, tx);
            }
            await tx.notificationDelivery.update({ where: { id: d.id }, data: { status: 'SENT', sentAt: new Date(), attempts: d.attempts + 1, lastError: null } });
            res.sent++;
          } catch (e) {
            const attempts = d.attempts + 1;
            const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
            const final = attempts >= MAX_ATTEMPTS;
            await tx.notificationDelivery.update({ where: { id: d.id }, data: { attempts, lastError: msg, status: final ? 'FAILED' : 'PENDING', nextAttemptAt: new Date(now.getTime() + 2 ** attempts * 60_000) } });
            if (final) res.failed++;
            else res.retry++;
          }
        }
      },
      { timeoutMs: 60_000 },
    );
    return res;
  }

  /** Tek gönderim noktası. capture modunda dışarı hiçbir şey çıkmaz. */
  async send(cfg: ChannelConfig, m: OutboundMessage, sub?: { endpoint: string; p256dh: string; auth: string; id: string }, tx?: Tx) {
    if (cfg.transport !== 'live') {
      if (m.to.startsWith('https://fail.')) throw new Error('Deneme: alıcı geçici olarak ulaşılamaz');
      if (cfg.transport === 'off') throw new Error('Dışarı gönderim kapalı');
      this.captured.push(m);
      return;
    }
    if (m.channel === 'EMAIL') {
      if (!cfg.smtp) throw new Error('E-posta gönderim hizmeti tanımlı değil');
      const nodemailer = await import('nodemailer');
      const s = cfg.smtp;
      const t = s.url
        ? nodemailer.createTransport(s.url)
        : nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: s.user ? { user: s.user, pass: s.pass ?? '' } : undefined, connectionTimeout: 15_000 });
      await t.sendMail({ from: s.from, to: m.to, subject: m.subject, text: m.text });
      return;
    }
    if (!cfg.vapid || !sub) throw new Error('Telefon bildirimi hizmeti tanımlı değil');
    const webpush = (await import('web-push')).default;
    webpush.setVapidDetails(cfg.vapid.subject, cfg.vapid.publicKey, cfg.vapid.privateKey);
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify({ title: m.subject, body: m.text, url: m.url }), { TTL: 3600 });
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      // Abonelik geçersiz: sil, yeniden denemeye gerek yok
      if ((status === 404 || status === 410) && tx) {
        await tx.pushSubscription.delete({ where: { id: sub.id } });
        return;
      }
      throw e;
    }
  }

  /** Kullanıcıya deneme bildirimi (uygulama içi + açık kanallar) */
  async test(tenantId: string, userId: string) {
    const s = await this.db.tx({ tenantId }, (tx) => controlSettings(tx));
    const key = `test:${Date.now()}`;
    await this.save(tenantId, [{ userId, kind: 'TEST', dedupKey: key, refKey: null, severity: 'info', title: 'Deneme bildirimi', body: 'Bildirimler çalışıyor. Bu mesaj yalnız size gönderildi.', href: '/kontrol-ayarlari', businessId: null, amount: null }], s);
    return this.dispatch(tenantId);
  }
}

