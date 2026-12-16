import { Injectable } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate } from '../common/validate';
import { AuthContext, hasPermission, inScope } from '../auth/context';
import { AiDataService } from './ai-data.service';
import { AGENT_FN, AgentEnv } from './agents';
import { AGENT_ORDER, AgentKey, FindingDraft, FindingStatus, STATUS_LABEL, systemCtx, systemCtxNoPayroll } from './types';
import { AiGatewayService } from './gateway.service';

const OPEN: FindingStatus[] = ['NEW', 'REVIEWING', 'ASSIGNED'];
const SEV_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };
const d = (s: string | null) => (s ? new Date(`${s}T00:00:00Z`) : null);

type Row = Prisma.AiFindingGetPayload<object>;

/**
 * Bulgu merkezi. Ajanlar sistem bağlamında (tam kapsam) çalışır; okurken her kişiye yalnız yetki kapsamındaki işletme
 * ve şubelerin bulguları, bordro izni varsa bordrodan türeyen bulgular gösterilir. Grup toplamından türeyen (işletmesiz)
 * bulguları yalnız tüm grubu gören kişi görür. Aynı koşul (parmak izi) tekrar görülünce yeni bulgu oluşmaz.
 */
@Injectable()
export class AiFindingsService {
  private readonly running = new Set<string>();
  constructor(
    private readonly db: PrismaService,
    private readonly data: AiDataService,
    private readonly gateway: AiGatewayService,
  ) {}

  /** Bulgunun kişi tarafından görülebilirliği */
  visible(ctx: AuthContext, f: { businessId: string | null; branchId: string | null; audience: string }) {
    if (ctx.role !== 'CENTER_ADMIN' && ctx.role !== 'FINANCE_STAFF') return false;
    const payroll = hasPermission(ctx, 'payroll');
    if (f.audience === 'PAYROLL' && !payroll) return false;
    if (f.audience === 'NO_PAYROLL' && payroll) return false;
    if (!f.businessId) return ctx.scope.all;
    return inScope(ctx.scope, f.businessId, f.branchId);
  }

  async run(tenantId: string, opts: { agents?: AgentKey[]; trigger: 'MANUAL' | 'SCHEDULE' | 'TEST'; userId?: string | null; today?: string }) {
    // Aynı müşteride aynı anda tek analiz (uygulama tek süreçte çalışır; işlem kapsamlı kilit analiz boyunca tutulamaz)
    if (this.running.has(tenantId)) throw new DomainError('Analiz şu anda çalışıyor; biraz sonra yeniden deneyin', 'AI_RUNNING', 409);
    this.running.add(tenantId);
    try {
      return await this.runLocked(tenantId, opts);
    } finally {
      this.running.delete(tenantId);
    }
  }

  private async runLocked(tenantId: string, opts: { agents?: AgentKey[]; trigger: 'MANUAL' | 'SCHEDULE' | 'TEST'; userId?: string | null; today?: string }) {
    const ctx = systemCtx(tenantId);
    const today = opts.today ?? core.todayInTz();
    const month = today.slice(0, 7);
    const env: AgentEnv = {
      data: this.data,
      ctx,
      ctxNoPayroll: systemCtxNoPayroll(tenantId),
      today,
      month,
      lastMonth: core.addMonths(month, -1),
      names: await this.data.names(ctx),
      minEffect: core.money((await this.data.settings(ctx)).minEffect.toString()),
    };
    const want = opts.agents?.length ? AGENT_ORDER.filter((a) => opts.agents!.includes(a)) : AGENT_ORDER;
    const results: { agent: AgentKey; status: 'OK' | 'FAILED'; detected: number; created: number; cleared: number; notes: string[]; error: string | null }[] = [];
    for (const agent of want) {
      const t0 = Date.now();
      const runRow = await this.db.tx({ tenantId }, (tx) => tx.aiAnalysisRun.create({ data: { tenantId, agent, trigger: opts.trigger, status: 'OK', userId: opts.userId || null } }));
      try {
        const r = await AGENT_FN[agent](env);
        const { created, cleared } = await this.persist(tenantId, agent, r.findings, today);
        await this.db.tx({ tenantId }, (tx) => tx.aiAnalysisRun.update({ where: { id: runRow.id }, data: { finishedAt: new Date(), durationMs: Date.now() - t0, detected: r.findings.length, created, cleared, notes: r.notes } }));
        results.push({ agent, status: 'OK', detected: r.findings.length, created, cleared, notes: r.notes, error: null });
      } catch (e) {
        const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        await this.db.tx({ tenantId }, (tx) => tx.aiAnalysisRun.update({ where: { id: runRow.id }, data: { status: 'FAILED', finishedAt: new Date(), durationMs: Date.now() - t0, error: msg } }));
        await this.db.tx({ tenantId }, (tx) => tx.aiError.create({ data: { tenantId, provider: 'NONE', agent, code: 'AGENT_FAILED', message: msg, userId: opts.userId || null } }));
        results.push({ agent, status: 'FAILED', detected: 0, created: 0, cleared: 0, notes: [], error: msg });
      }
      await this.gateway.recordRuleOnly({ tenantId, userId: opts.userId ?? '' }, agent, 'analiz');
    }
    return { today, results };
  }

  /** Bulguları yazar: yeni parmak izi → yeni bulgu; var olan → güncellenir (yeni bulgu yok); artık görülmeyen → pasif */
  private async persist(tenantId: string, agent: AgentKey, drafts: FindingDraft[], today: string) {
    // Aynı çalıştırmada aynı parmak izi iki kez gelirse ilki geçerli
    const uniq = [...new Map(drafts.map((x) => [x.fingerprint, x])).values()];
    return this.db.tx({ tenantId }, async (tx) => {
      const existing = await tx.aiFinding.findMany({ where: { agent } });
      const byFp = new Map(existing.map((e) => [e.fingerprint, e]));
      let created = 0;
      const now = new Date();
      for (const f of uniq) {
        const content = {
          rule: f.rule, title: f.title.slice(0, 300), severity: f.severity, businessId: f.businessId, branchId: f.branchId,
          periodFrom: d(f.periodFrom), periodTo: d(f.periodTo), reason: f.reason.slice(0, 2000), impact: f.impact, impactLabel: f.impactLabel,
          method: f.method, sources: f.sources as unknown as Prisma.InputJsonValue, details: (f.details ?? Prisma.DbNull) as Prisma.InputJsonValue, action: f.action, audience: f.audience ?? 'ALL',
        };
        const e = byFp.get(f.fingerprint);
        if (!e) {
          const n = await tx.aiFinding.create({ data: { tenantId, fingerprint: f.fingerprint, agent, ...content } });
          await tx.aiFindingEvent.create({ data: { tenantId, findingId: n.id, action: 'CREATED', toStatus: 'NEW' } });
          created++;
          continue;
        }
        let status = e.status;
        const events: { action: string; fromStatus?: string; toStatus?: string; note?: string }[] = [];
        if (!e.active) events.push({ action: 'RECURRED', note: e.status === 'RESOLVED' ? 'Çözüldü olarak kapatılan koşul yeniden görüldü' : 'Koşul yeniden görüldü' });
        if (e.status === 'DEFERRED' && e.deferredUntil && fmtDate(e.deferredUntil)! <= today) {
          status = 'NEW';
          events.push({ action: 'DEFER_ENDED', fromStatus: 'DEFERRED', toStatus: 'NEW', note: 'Erteleme süresi doldu' });
        }
        if (e.severity !== f.severity) events.push({ action: 'UPDATED', note: `Önem: ${e.severity} → ${f.severity}` });
        await tx.aiFinding.update({ where: { id: e.id }, data: { ...content, status, active: true, lastSeenAt: now, updatedAt: now } });
        for (const ev of events) await tx.aiFindingEvent.create({ data: { tenantId, findingId: e.id, ...ev } });
      }
      const seen = new Set(uniq.map((x) => x.fingerprint));
      const gone = existing.filter((e) => e.active && !seen.has(e.fingerprint));
      for (const g of gone) {
        await tx.aiFinding.update({ where: { id: g.id }, data: { active: false, updatedAt: now } });
        await tx.aiFindingEvent.create({ data: { tenantId, findingId: g.id, action: 'CLEARED', note: 'Son analizde koşul artık görülmedi' } });
      }
      return { created, cleared: gone.length };
    });
  }

  private present(f: Row, names: { users: Map<string, string>; business: Map<string, string>; branch: Map<string, string> }, ctx: AuthContext) {
    const details = (f.details ?? null) as Record<string, unknown> | null;
    // Nakit bulgusunda maaş kaynaklı nedenler yalnız bordro izniyle (bu sürümde NO_PAYROLL sürümü zaten maaşsız hesaplanır)
    if (details && Array.isArray(details.causes) && !hasPermission(ctx, 'payroll')) details.causes = (details.causes as { payroll?: boolean }[]).filter((c) => !c.payroll);
    return {
      id: f.id,
      agent: f.agent,
      rule: f.rule,
      title: f.title,
      severity: f.severity,
      businessId: f.businessId,
      business: f.businessId ? names.business.get(f.businessId) ?? null : null,
      branchId: f.branchId,
      branch: f.branchId ? names.branch.get(f.branchId) ?? null : null,
      periodFrom: fmtDate(f.periodFrom),
      periodTo: fmtDate(f.periodTo),
      reason: f.reason,
      impact: f.impact?.toFixed(2) ?? null,
      impactLabel: f.impactLabel,
      method: f.method,
      sources: f.sources,
      details,
      action: f.action,
      status: f.status,
      statusLabel: STATUS_LABEL[f.status as FindingStatus],
      assignedToId: f.assignedToId,
      assignedTo: f.assignedToId ? names.users.get(f.assignedToId) ?? null : null,
      deferredUntil: fmtDate(f.deferredUntil),
      active: f.active,
      firstSeenAt: f.firstSeenAt.toISOString(),
      lastSeenAt: f.lastSeenAt.toISOString(),
      createdAt: f.createdAt.toISOString(),
    };
  }

  private async lookups(ctx: AuthContext) {
    const n = await this.data.names(ctx);
    const users = await this.db.tx(ctx, (tx) => tx.user.findMany({ where: { role: { in: ['CENTER_ADMIN', 'FINANCE_STAFF'] } }, select: { id: true, name: true, status: true } }));
    return { users: new Map(users.map((u) => [u.id, u.name])), business: n.business, branch: n.branch, assignable: users.filter((u) => u.status === 'ACTIVE').map((u) => ({ id: u.id, name: u.name })) };
  }

  static score(f: { severity: string; impact: { toString(): string } | null }) {
    return [SEV_RANK[f.severity] ?? 3, -Math.abs(Number(f.impact?.toString() ?? 0))] as const;
  }

  async list(ctx: AuthContext, q: { status?: 'open' | 'closed' | 'all' | FindingStatus; agent?: AgentKey; severity?: string; active?: boolean }) {
    const where: Prisma.AiFindingWhereInput = {};
    if (q.agent) where.agent = q.agent;
    if (q.severity) where.severity = q.severity;
    if (q.status === 'open' || !q.status) Object.assign(where, { status: { in: OPEN }, active: true });
    else if (q.status === 'closed') where.status = { in: ['RESOLVED', 'FALSE_POSITIVE', 'DEFERRED'] };
    else if (q.status !== 'all') where.status = q.status;
    const rows = await this.db.tx(ctx, (tx) => tx.aiFinding.findMany({ where, take: 1000 }));
    const lk = await this.lookups(ctx);
    const visible = rows.filter((r) => this.visible(ctx, r)).sort((a, b) => {
      const sa = AiFindingsService.score(a), sb = AiFindingsService.score(b);
      return sa[0] - sb[0] || sa[1] - sb[1] || b.lastSeenAt.getTime() - a.lastSeenAt.getTime();
    });
    return { items: visible.slice(0, 300).map((r) => this.present(r, lk, ctx)), total: visible.length, assignable: lk.assignable };
  }

  async top(ctx: AuthContext, n = 5) {
    const l = await this.list(ctx, { status: 'open' });
    // Öncelik listesi çeşitli olsun: aynı kuraldan en çok iki bulgu; yer kalırsa sıradakilerle tamamlanır
    const picked: typeof l.items = [];
    const perRule = new Map<string, number>();
    for (const f of l.items) {
      if (picked.length >= n) break;
      if ((perRule.get(f.rule) ?? 0) >= 2) continue;
      perRule.set(f.rule, (perRule.get(f.rule) ?? 0) + 1);
      picked.push(f);
    }
    for (const f of l.items) if (picked.length < n && !picked.includes(f)) picked.push(f);
    return { items: picked, total: l.total };
  }

  async get(ctx: AuthContext, id: string) {
    const f = await this.db.tx(ctx, (tx) => tx.aiFinding.findUnique({ where: { id } }));
    if (!f || !this.visible(ctx, f)) throw new DomainError('Bulgu bulunamadı', 'NOT_FOUND', 404);
    const lk = await this.lookups(ctx);
    const events = await this.db.tx(ctx, (tx) => tx.aiFindingEvent.findMany({ where: { findingId: id }, orderBy: { at: 'asc' } }));
    return { ...this.present(f, lk, ctx), history: events.map((e) => ({ at: e.at.toISOString(), action: e.action, fromStatus: e.fromStatus, toStatus: e.toStatus, note: e.note, user: e.userId ? lk.users.get(e.userId) ?? null : 'Dijitai AI' })), assignable: lk.assignable };
  }

  /** Durum, sorumlu, erteleme ve not. Finansal kayda dokunmaz. Başkasına atama onay izni ister. */
  async update(ctx: AuthContext, id: string, p: { status?: FindingStatus; assignedToId?: string | null; deferredUntil?: string | null; note?: string }) {
    const today = core.todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const f = await tx.aiFinding.findUnique({ where: { id } });
      if (!f || !this.visible(ctx, f)) throw new DomainError('Bulgu bulunamadı', 'NOT_FOUND', 404);
      const data: Prisma.AiFindingUpdateInput = { updatedAt: new Date() };
      const events: { action: string; fromStatus?: string; toStatus?: string; note?: string }[] = [];
      let status = p.status ?? f.status;
      if (p.assignedToId !== undefined && p.assignedToId !== f.assignedToId) {
        if (p.assignedToId) {
          if (p.assignedToId !== ctx.userId && !hasPermission(ctx, 'approve')) throw new DomainError('Başkasına görev atamak için onay izni gerekir', 'FORBIDDEN', 403);
          const u = await tx.user.findUnique({ where: { id: p.assignedToId } });
          if (!u || u.status !== 'ACTIVE' || (u.role !== 'CENTER_ADMIN' && u.role !== 'FINANCE_STAFF')) throw new DomainError('Sorumlu merkez ekibinden aktif bir kullanıcı olmalı', 'BAD_ASSIGNEE');
          if (!p.status) status = 'ASSIGNED';
        }
        data.assignedToId = p.assignedToId;
        events.push({ action: 'ASSIGNED', note: p.assignedToId ? 'Sorumlu atandı' : 'Sorumlu kaldırıldı' });
      }
      if (status === 'ASSIGNED' && !(p.assignedToId ?? f.assignedToId)) throw new DomainError('Görev atamak için sorumlu seçin', 'ASSIGNEE_REQUIRED');
      if (status === 'DEFERRED') {
        const until = p.deferredUntil ?? fmtDate(f.deferredUntil);
        if (!until || until <= today) throw new DomainError('Erteleme için bugünden sonraki bir tarih seçin', 'DEFER_DATE');
        data.deferredUntil = new Date(`${until}T00:00:00Z`);
      } else if (f.deferredUntil) data.deferredUntil = null;
      if (status === 'FALSE_POSITIVE' && !p.note?.trim()) throw new DomainError('Hatalı tespit için kısa bir gerekçe yazın', 'NOTE_REQUIRED');
      if (status !== f.status) {
        data.status = status;
        events.push({ action: 'STATUS', fromStatus: f.status, toStatus: status, note: p.note?.trim() || undefined });
      } else if (p.note?.trim()) events.push({ action: 'NOTE', note: p.note.trim() });
      if (!events.length) return { ok: true, changed: false };
      await tx.aiFinding.update({ where: { id }, data });
      for (const e of events) await tx.aiFindingEvent.create({ data: { tenantId: ctx.tenantId, findingId: id, userId: ctx.userId, ...e, note: e.note?.slice(0, 500) } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'ai.finding.update', entity: 'ai_finding', entityId: id, data: { status, assignedToId: p.assignedToId ?? null } } });
      return { ok: true, changed: true };
    });
  }

  async agentsOverview(ctx: AuthContext) {
    const runs = await this.db.tx(ctx, (tx) => tx.aiAnalysisRun.findMany({ orderBy: { startedAt: 'desc' }, take: 200 }));
    const open = await this.list(ctx, { status: 'open' });
    return AGENT_ORDER.map((a) => {
      const last = runs.find((r) => r.agent === a);
      return { agent: a, lastRun: last ? { at: last.startedAt.toISOString(), status: last.status, durationMs: last.durationMs, notes: last.notes as string[], error: last.error } : null, open: open.items.filter((i) => i.agent === a).length };
    });
  }

  async history(ctx: AuthContext) {
    const [runs, questions] = await this.db.tx(ctx, async (tx) => [
      await tx.aiAnalysisRun.findMany({ orderBy: { startedAt: 'desc' }, take: 100 }),
      await tx.aiQuestion.findMany({ where: ctx.role === 'CENTER_ADMIN' ? {} : { userId: ctx.userId }, orderBy: { createdAt: 'desc' }, take: 100 }),
    ] as const);
    const lk = await this.lookups(ctx);
    return {
      runs: runs.map((r) => ({ id: r.id, agent: r.agent, trigger: r.trigger, status: r.status, startedAt: r.startedAt.toISOString(), durationMs: r.durationMs, detected: r.detected, created: r.created, cleared: r.cleared, notes: r.notes as string[], error: r.error, user: r.userId ? lk.users.get(r.userId) ?? null : null })),
      questions: questions.map((q) => ({ id: q.id, question: q.question, intent: q.intent, answered: q.answered, usedExternal: q.usedExternal, at: q.createdAt.toISOString(), user: lk.users.get(q.userId) ?? null })),
    };
  }
}
