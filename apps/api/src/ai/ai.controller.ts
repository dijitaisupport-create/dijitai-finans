import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, hasPermission } from '../auth/context';
import { AiFindingsService } from './findings.service';
import { AiAssistantService, EXAMPLES } from './assistant.service';
import { AiGatewayService } from './gateway.service';
import { AiDataService } from './ai-data.service';
import { PROVIDERS, ProviderId } from './provider';
import { AGENT_ORDER, AGENTS, AgentKey, STATUS_LABEL } from './types';

const AgentEnum = z.enum(AGENT_ORDER as [AgentKey, ...AgentKey[]]);
const StatusEnum = z.enum(['NEW', 'REVIEWING', 'ASSIGNED', 'DEFERRED', 'RESOLVED', 'FALSE_POSITIVE']);
const money = z.union([z.string(), z.number()]).transform((v) => String(v).replace(',', '.')).refine((v) => /^\d+(\.\d{1,4})?$/.test(v), 'Geçerli bir tutar yazın').nullable();

const SettingsDto = z.object({
  provider: z.enum(Object.keys(PROVIDERS) as [ProviderId, ...ProviderId[]]).optional(),
  model: z.string().trim().max(80).nullable().optional(),
  apiKey: z.string().trim().min(8).max(400).optional(),
  clearKey: z.boolean().optional(),
  externalEnabled: z.boolean().optional(),
  testMode: z.boolean().optional(),
  inputPricePer1M: money.nullable().optional(),
  outputPricePer1M: money.nullable().optional(),
  dailyBudget: money.nullable().optional(),
  monthlyBudget: money.nullable().optional(),
  userDailyLimit: z.number().int().min(0).max(100000).nullable().optional(),
  businessMonthlyBudget: z.record(uuid, z.string().regex(/^\d+(\.\d{1,4})?$/)).optional(),
  cacheHours: z.number().int().min(0).max(720).optional(),
}).strict();

/**
 * Dijitai AI. Merkez ekibine açıktır; patron ve şube personeli erişemez (serbest soru ve kayıt ayrıntısı patrona kapalı).
 * AI kontrol merkezi yalnız merkez yöneticisinindir. Hiçbir uç finansal kayıt oluşturmaz, değiştirmez veya silmez;
 * bulgu durumu ve ayarlar dışında yazma yoktur.
 */
@Controller('ai')
export class AiController {
  constructor(
    private readonly db: PrismaService,
    private readonly findings: AiFindingsService,
    private readonly assistant: AiAssistantService,
    private readonly gateway: AiGatewayService,
    private readonly data: AiDataService,
  ) {}

  /** Günlük yönetici özeti + en önemli 3–5 bulgu. Rakamlar hesap motorundan. */
  @CenterStaff()
  @Get('ozet')
  async summary(@Auth() ctx: AuthContext) {
    const today = core.todayInTz();
    const y = core.addDays(today, -1);
    const brief = await this.data.brief(ctx);
    const top = await this.findings.top(ctx, 5);
    const f = await this.data.forecast(ctx, [7]);
    const todayOut = f.allItems.filter((i) => i.date === today && core.money(i.amount).lt(0));
    const yPanel = await this.data.panel(ctx, y, y);
    const names = await this.data.names(ctx);
    const branchPerf = yPanel.rows
      .filter((r) => r.branchId && core.money(r.netRevenue).gt(0))
      .map((r) => ({ business: names.business.get(r.businessId) ?? 'İşletme', branch: names.branch.get(r.branchId!) ?? 'Şube', netRevenue: r.netRevenue, result: r.result }))
      .sort((a, b) => Number(b.netRevenue) - Number(a.netRevenue));
    const counts = await this.data.pendingCountDiffs(ctx);
    const docs = await this.data.missingDocs(ctx, `${today.slice(0, 7)}-01`, today);
    const settings = await this.data.settings(ctx);
    const priceItem = brief.items.find((i) => i.key === 'PRICE_ALERT');
    const lastRun = await this.db.tx(ctx, (tx) => tx.aiAnalysisRun.findFirst({ orderBy: { startedAt: 'desc' } }));
    await this.gateway.recordRuleOnly(ctx, 'SUMMARY', 'gunluk-ozet');
    return {
      today,
      yesterday: y,
      digestHour: settings.digestHour,
      summary: brief.summary,
      metrics: brief.metrics,
      todayPayments: { count: todayOut.length, total: core.sum(todayOut.map((i) => core.money(i.amount).abs().toFixed(2))).toFixed(2), salaryIncluded: f.salaryIncluded },
      missingDocs: { count: docs.length, amount: core.sum(docs.map((d) => d.amount.toString())).toFixed(2) },
      cashDiffs: { pending: counts.length, amount: core.sum(counts.map((c) => c.amount ?? '0')).toFixed(2), yesterday: brief.items.find((i) => i.key === 'DAY_DIFF')?.amount ?? null },
      priceChanges: priceItem ? priceItem.count : 0,
      branchPerformance: { date: y, top: branchPerf.slice(0, 3), bottom: branchPerf.length > 3 ? branchPerf.slice(-3).reverse() : [] },
      priorities: top.items,
      openFindings: top.total,
      lastAnalysisAt: lastRun?.startedAt.toISOString() ?? null,
      method: 'Rakamlar hesap motorundan (panel, nakit tahmini, gün sonu, borç/alacak); öncelikler kurala dayalı denetçilerin bulgularından önem ve parasal etkiye göre sıralanır.',
    };
  }

  @CenterStaff()
  @Post('analiz')
  async analyze(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = z.object({ agents: z.array(AgentEnum).max(8).optional() }).parse(body ?? {});
    return this.findings.run(ctx.tenantId, { agents: d.agents, trigger: 'MANUAL', userId: ctx.userId });
  }

  @CenterStaff()
  @Get('bulgular')
  list(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ durum: z.union([z.enum(['open', 'closed', 'all']), StatusEnum]).optional(), ajan: AgentEnum.optional(), onem: z.enum(['critical', 'warning', 'info']).optional() }).strict().parse(q);
    return this.findings.list(ctx, { status: f.durum, agent: f.ajan, severity: f.onem });
  }

  @CenterStaff()
  @Get('bulgular/:id')
  get(@Auth() ctx: AuthContext, @Param('id') id: string) {
    return this.findings.get(ctx, uuid.parse(id));
  }

  @CenterStaff()
  @Put('bulgular/:id')
  update(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    const d = z.object({ status: StatusEnum.optional(), assignedToId: uuid.nullable().optional(), deferredUntil: isoDate.nullable().optional(), note: z.string().trim().max(500).optional() }).strict().parse(body);
    return this.findings.update(ctx, uuid.parse(id), d);
  }

  /** İsteğe bağlı sade açıklama: harici çağrı kapalıysa kurala dayalı açıklama döner */
  @CenterStaff()
  @Post('bulgular/:id/acikla')
  async explain(@Auth() ctx: AuthContext, @Param('id') id: string) {
    const f = await this.findings.get(ctx, uuid.parse(id));
    const g = await this.gateway.generate(ctx, { agent: f.agent as AgentKey, purpose: `bulgu:${f.rule}`, instruction: 'Bu bulgunun ne anlama geldiğini ve önce neye bakılması gerektiğini üç kısa cümleyle anlat.', data: { rule: f.rule, severity: f.severity, impact: f.impact, period: [f.periodFrom, f.periodTo] }, businessId: f.businessId });
    return { text: g.text ?? `${f.reason} Önerilen adım: ${f.action}`, external: !!g.text, reason: g.reason };
  }

  @CenterStaff()
  @Get('ajanlar')
  async agents(@Auth() ctx: AuthContext) {
    const ov = await this.findings.agentsOverview(ctx);
    const payroll = hasPermission(ctx, 'payroll');
    return { agents: ov.map((a) => ({ ...a, ...AGENTS[a.agent], available: !AGENTS[a.agent].needsPayroll || payroll })), statusLabels: STATUS_LABEL };
  }

  @CenterStaff()
  @Get('gecmis')
  history(@Auth() ctx: AuthContext) {
    return this.findings.history(ctx);
  }

  @CenterStaff()
  @Get('sor')
  examples() {
    return { examples: EXAMPLES };
  }

  @CenterStaff()
  @Post('sor')
  ask(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = z.object({ soru: z.string().trim().min(3, 'Sorunuzu yazın').max(300, 'Soru en çok 300 karakter olabilir') }).strict().parse(body);
    return this.assistant.ask(ctx, d.soru);
  }

  // ------------------------------------------------------------ AI Kontrol Merkezi (yalnız merkez yöneticisi)

  @Roles('CENTER_ADMIN')
  @Get('kontrol')
  async control(@Auth() ctx: AuthContext) {
    const now = new Date();
    const dayFrom = new Date(`${core.todayInTz()}T00:00:00+03:00`);
    const monthFrom = new Date(`${core.todayInTz().slice(0, 7)}-01T00:00:00+03:00`);
    return this.db.tx(ctx, async (tx) => {
      const s = await tx.aiSetting.findFirst();
      const usage = await tx.aiUsage.findMany({ where: { createdAt: { gte: new Date(monthFrom.getTime() - 0) } }, take: 20000 });
      const errors = await tx.aiError.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
      const users = await tx.user.findMany({ select: { id: true, name: true } });
      const biz = await tx.business.findMany({ select: { id: true, name: true } });
      const sum = (xs: typeof usage) => ({
        requests: xs.length,
        external: xs.filter((x) => x.external).length,
        ruleOnly: xs.filter((x) => x.outcome === 'RULE_ONLY').length,
        cached: xs.filter((x) => x.cached).length,
        blocked: xs.filter((x) => x.outcome === 'BLOCKED').length,
        errors: xs.filter((x) => x.outcome === 'ERROR').length,
        inputTokens: xs.reduce((a, x) => a + x.inputTokens, 0),
        outputTokens: xs.reduce((a, x) => a + x.outputTokens, 0),
        estimatedCost: core.sum(xs.map((x) => x.estimatedCost.toString())).toFixed(4),
        actualCost: core.sum(xs.map((x) => (x.actualCost ?? 0).toString())).toFixed(4),
        savedCost: core.sum(xs.map((x) => x.savedCost.toString())).toFixed(4),
      });
      const group = <K extends string>(key: (x: (typeof usage)[number]) => K | null, label: (k: K) => string) => {
        const m = new Map<K, typeof usage>();
        for (const u of usage) { const k = key(u); if (k) m.set(k, [...(m.get(k) ?? []), u]); }
        return [...m.entries()].map(([k, xs]) => ({ key: k, label: label(k), ...sum(xs) })).sort((a, b) => b.requests - a.requests);
      };
      return {
        settings: {
          provider: s?.provider ?? 'NONE', model: s?.model ?? null, hasKey: !!s?.apiKeySealed, keyHint: s?.apiKeyHint ?? null,
          externalEnabled: s?.externalEnabled ?? false, testMode: s?.testMode ?? true, killSwitch: s?.killSwitch ?? false, killedAt: s?.killedAt?.toISOString() ?? null,
          inputPricePer1M: s?.inputPricePer1M?.toString() ?? null, outputPricePer1M: s?.outputPricePer1M?.toString() ?? null,
          dailyBudget: s?.dailyBudget?.toString() ?? null, monthlyBudget: s?.monthlyBudget?.toString() ?? null, userDailyLimit: s?.userDailyLimit ?? null,
          businessMonthlyBudget: (s?.businessMonthlyBudget ?? {}) as Record<string, string>, cacheHours: s?.cacheHours ?? 24,
          lastTest: s?.lastTestAt ? { at: s.lastTestAt.toISOString(), ok: s.lastTestOk, message: s.lastTestMessage } : null,
          updatedAt: s?.updatedAt.toISOString() ?? null,
        },
        providers: Object.values(PROVIDERS).map((p) => ({ id: p.id, label: p.label, clientAvailable: p.clientAvailable, external: p.external })),
        businesses: biz,
        usage: {
          today: sum(usage.filter((u) => u.createdAt >= dayFrom)),
          month: sum(usage),
          byAgent: group((u) => u.agent, (k) => (AGENTS as Record<string, { name: string }>)[k]?.name ?? (k === 'ASSISTANT' ? 'Finans asistanı' : k === 'SUMMARY' ? 'Günlük özet' : k)),
          byUser: group((u) => u.userId, (k) => users.find((x) => x.id === k)?.name ?? 'Kullanıcı'),
          byBusiness: group((u) => u.businessId, (k) => biz.find((x) => x.id === k)?.name ?? 'İşletme'),
          currency: 'USD',
        },
        errors: errors.map((e) => ({ at: e.createdAt.toISOString(), provider: e.provider, agent: e.agent, code: e.code, message: e.message })),
        generatedAt: now.toISOString(),
      };
    });
  }

  @Roles('CENTER_ADMIN')
  @Put('kontrol')
  saveControl(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = SettingsDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const cur = await tx.aiSetting.findFirst();
      const next = {
        provider: d.provider ?? cur?.provider ?? 'NONE',
        testMode: d.testMode ?? cur?.testMode ?? true,
        externalEnabled: d.externalEnabled ?? cur?.externalEnabled ?? false,
        inputPricePer1M: d.inputPricePer1M !== undefined ? d.inputPricePer1M : cur?.inputPricePer1M?.toString() ?? null,
        outputPricePer1M: d.outputPricePer1M !== undefined ? d.outputPricePer1M : cur?.outputPricePer1M?.toString() ?? null,
      };
      const p = PROVIDERS[next.provider as ProviderId];
      if (next.externalEnabled) {
        if (next.provider === 'NONE') throw new DomainError('Yapay zekâ yorumunu açmak için önce sağlayıcı seçin', 'PROVIDER_REQUIRED');
        if (!next.testMode && !p.clientAvailable) throw new DomainError(`${p.label} için bu sürümde bağlantı istemcisi yok; yalnız test modunda açılabilir`, 'CLIENT_UNAVAILABLE');
        if (!next.testMode && p.external && (next.inputPricePer1M === null || next.outputPricePer1M === null)) throw new DomainError('Gerçek çağrı için birim fiyatları girin; fiyat olmadan bütçe denetlenemez', 'PRICE_REQUIRED');
      }
      const data = {
        provider: next.provider,
        model: d.model !== undefined ? d.model : cur?.model ?? null,
        externalEnabled: next.externalEnabled,
        testMode: next.testMode,
        inputPricePer1M: next.inputPricePer1M,
        outputPricePer1M: next.outputPricePer1M,
        dailyBudget: d.dailyBudget !== undefined ? d.dailyBudget : cur?.dailyBudget?.toString() ?? null,
        monthlyBudget: d.monthlyBudget !== undefined ? d.monthlyBudget : cur?.monthlyBudget?.toString() ?? null,
        userDailyLimit: d.userDailyLimit !== undefined ? d.userDailyLimit : cur?.userDailyLimit ?? null,
        businessMonthlyBudget: d.businessMonthlyBudget ?? ((cur?.businessMonthlyBudget ?? {}) as Record<string, string>),
        cacheHours: d.cacheHours ?? cur?.cacheHours ?? 24,
        ...(d.apiKey ? { apiKeySealed: this.gateway.box.seal(ctx.tenantId, d.apiKey), apiKeyHint: `…${d.apiKey.slice(-4)}` } : {}),
        ...(d.clearKey ? { apiKeySealed: null, apiKeyHint: null } : {}),
        updatedById: ctx.userId,
        updatedAt: new Date(),
      };
      await tx.aiSetting.upsert({ where: { tenantId: ctx.tenantId }, create: { tenantId: ctx.tenantId, ...data }, update: data });
      // Anahtar denetim kaydına yazılmaz
      const { apiKey: _k, ...logged } = d;
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'ai.settings', entity: 'ai_setting', entityId: ctx.tenantId, data: { ...logged, apiKeyChanged: !!d.apiKey } } });
      return { ok: true };
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('kontrol/baglanti-testi')
  async testConnection(@Auth() ctx: AuthContext) {
    await this.ensure(ctx);
    return this.gateway.testConnection(ctx);
  }

  /** Acil kapatma: tüm harici çağrıları anında durdurur; kurala dayalı denetim sürer */
  @Roles('CENTER_ADMIN')
  @Post('kontrol/acil-kapat')
  async kill(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = z.object({ on: z.boolean() }).strict().parse(body);
    await this.ensure(ctx);
    return this.db.tx(ctx, async (tx) => {
      await tx.aiSetting.update({ where: { tenantId: ctx.tenantId }, data: { killSwitch: d.on, killedAt: d.on ? new Date() : null, killedById: d.on ? ctx.userId : null, updatedById: ctx.userId, updatedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: d.on ? 'ai.kill' : 'ai.unkill', entity: 'ai_setting', entityId: ctx.tenantId, data: {} } });
      return { killSwitch: d.on };
    });
  }

  private async ensure(ctx: AuthContext) {
    await this.db.tx(ctx, (tx) => tx.aiSetting.upsert({ where: { tenantId: ctx.tenantId }, create: { tenantId: ctx.tenantId }, update: {} }));
  }
}
