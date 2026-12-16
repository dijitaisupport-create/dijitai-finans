import { Body, Controller, Get, NotFoundException, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { Auth, Roles } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { uuid } from '../common/validate';
import { scenarioOf, UAT_SCENARIOS } from './scenarios';

const RunDto = z.object({
  scenarioKey: z.string().refine((k) => !!scenarioOf(k), 'Senaryo bulunamadı'),
  testerLabel: z.string().trim().min(2, 'Test eden kişiyi tanımlayın (ör. "Şube personeli 1")').max(60),
  testerRole: z.string().trim().min(2).max(40),
  environment: z.enum(['PILOT', 'TEST', 'DEMO']),
  note: z.string().trim().max(500).optional(),
});
const StepDto = z.object({
  result: z.enum(['PASS', 'FAIL', 'BLOCKED', 'SKIPPED']),
  durationSec: z.number().int().min(0).max(86400).nullable().optional(),
  helpNeeded: z.boolean().default(false),
  errorCount: z.number().int().min(0).max(1000).default(0),
  clicks: z.number().int().min(0).max(10000).nullable().optional(),
  note: z.string().trim().max(1000).optional(),
});

/**
 * Gerçek kullanıcı kabul testi (Paket 06/A7): senaryolar, adım adım sonuç kaydı ve ölçümler. Otomatik testlerin yerine
 * geçmez; yalnız gözlemcinin girdiği sonuçlardan oran üretir (kayıt yoksa oran gösterilmez). Yalnız merkez yöneticisi.
 */
@Controller('kabul-testi')
export class UatController {
  constructor(private readonly db: PrismaService) {}

  @Roles('CENTER_ADMIN')
  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const runs = await tx.uatRun.findMany({ orderBy: { startedAt: 'desc' }, take: 50 });
      const results = runs.length ? await tx.uatStepResult.findMany({ where: { runId: { in: runs.map((r) => r.id) } } }) : [];
      const metrics = UAT_SCENARIOS.map((s) => {
        const done = runs.filter((r) => r.scenarioKey === s.key && ['PASSED', 'FAILED', 'BLOCKED'].includes(r.status));
        const steps = results.filter((x) => done.some((r) => r.id === x.runId));
        const timed = steps.filter((x) => x.durationSec !== null);
        return {
          scenarioKey: s.key,
          runs: done.length,
          /** Görev başarı oranı yalnız tamamlanmış oturum varsa */
          successPct: done.length ? Math.round((100 * done.filter((r) => r.status === 'PASSED').length) / done.length) : null,
          helpPct: steps.length ? Math.round((100 * steps.filter((x) => x.helpNeeded).length) / steps.length) : null,
          errors: steps.reduce((a, x) => a + x.errorCount, 0),
          avgStepSec: timed.length ? Math.round(timed.reduce((a, x) => a + (x.durationSec ?? 0), 0) / timed.length) : null,
        };
      });
      return {
        scenarios: UAT_SCENARIOS,
        runs: runs.map((r) => ({ ...r, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null, results: results.filter((x) => x.runId === r.id).map((x) => ({ stepKey: x.stepKey, result: x.result, durationSec: x.durationSec, helpNeeded: x.helpNeeded, errorCount: x.errorCount, clicks: x.clicks, note: x.note, recordedAt: x.recordedAt.toISOString() })) })),
        metrics,
      };
    });
  }

  @Roles('CENTER_ADMIN')
  @Post()
  start(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = RunDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const r = await tx.uatRun.create({ data: { tenantId: ctx.tenantId, scenarioKey: d.scenarioKey, testerLabel: d.testerLabel, testerRole: d.testerRole, environment: d.environment, note: d.note ?? null, createdById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'uat.start', entity: 'uat_run', entityId: r.id, data: { scenarioKey: d.scenarioKey, environment: d.environment } } });
      return { id: r.id };
    });
  }

  private async open(tx: Parameters<Parameters<PrismaService['tx']>[1]>[0], id: string) {
    const r = await tx.uatRun.findUnique({ where: { id } });
    if (!r) throw new NotFoundException({ message: 'Kabul testi bulunamadı', code: 'NOT_FOUND' });
    if (r.status !== 'IN_PROGRESS') throw new DomainError('Bu kabul testi tamamlandı; yeni oturum açın', 'UAT_CLOSED', 409);
    return r;
  }

  @Roles('CENTER_ADMIN')
  @Put(':id/adim/:step')
  step(@Auth() ctx: AuthContext, @Param('id') id: string, @Param('step') step: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = StepDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const r = await this.open(tx, id);
      if (!scenarioOf(r.scenarioKey)!.steps.some((s) => s.key === step)) throw new DomainError('Adım bu senaryoda yok', 'UNKNOWN_STEP');
      const data = { result: d.result, durationSec: d.durationSec ?? null, helpNeeded: d.helpNeeded, errorCount: d.errorCount, clicks: d.clicks ?? null, note: d.note || null, recordedById: ctx.userId, recordedAt: new Date() };
      await tx.uatStepResult.upsert({ where: { tenantId_runId_stepKey: { tenantId: ctx.tenantId, runId: id, stepKey: step } }, create: { tenantId: ctx.tenantId, runId: id, stepKey: step, ...data }, update: data });
      return { ok: true };
    });
  }

  /** Bitir: bütün adımlar girilmiş olmalı. Herhangi biri başarısızsa FAILED, engellendiyse BLOCKED, aksi halde PASSED. */
  @Roles('CENTER_ADMIN')
  @Post(':id/bitir')
  finish(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = z.object({ cancel: z.boolean().default(false), note: z.string().trim().max(500).optional() }).parse(body ?? {});
    return this.db.tx(ctx, async (tx) => {
      const r = await this.open(tx, id);
      const sc = scenarioOf(r.scenarioKey)!;
      let status = 'CANCELLED';
      if (!d.cancel) {
        const res = await tx.uatStepResult.findMany({ where: { runId: id } });
        const missing = sc.steps.filter((s) => !res.some((x) => x.stepKey === s.key));
        if (missing.length) throw new DomainError(`Sonucu girilmemiş adım var: ${missing.map((m) => m.task).join(' / ')}`, 'UAT_INCOMPLETE');
        status = res.some((x) => x.result === 'FAIL') ? 'FAILED' : res.some((x) => x.result === 'BLOCKED') ? 'BLOCKED' : 'PASSED';
      }
      await tx.uatRun.update({ where: { id }, data: { status, finishedAt: new Date(), note: d.note ? [r.note, d.note].filter(Boolean).join(' · ') : r.note } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'uat.finish', entity: 'uat_run', entityId: id, data: { status } } });
      return { status };
    });
  }
}
