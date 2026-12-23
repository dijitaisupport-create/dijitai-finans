import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate, isoDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission, Roles } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';
import { linkHash } from '../auth/auth.service';
import { AppConfig, CONFIG } from '../config';
import { branchHours, branchSetting, businessOfBranch, timeOf } from './common';
import { BranchExpenseService } from './branch-expense.service';
import { approvalLimitOf } from '../common/approval-limit';
import { BranchCashService } from './branch-cash.service';

const money = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim().replace(',', '.'))
  .refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Tutarı girin (0 veya daha büyük)');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Saat SS:DD olmalı');
const SettingDto = z
  .object({ cashAccountId: uuid.nullable(), autoApproveLimit: money, dailyAutoLimit: money.nullable(), documentRequiredAbove: money, requireQr: z.boolean() })
  .strict();
const HoursDto = z
  .object({
    days: z
      .array(z.object({ weekday: z.number().int().min(1).max(7), closed: z.boolean(), opensAt: time.nullable(), closesAt: time.nullable() }).strict())
      .length(7)
      .refine((d) => new Set(d.map((x) => x.weekday)).size === 7, 'Her gün bir kez girilmeli'),
  })
  .strict()
  .superRefine((v, c) => {
    v.days.forEach((d, i) => {
      if (!d.closed && (!d.opensAt || !d.closesAt)) c.addIssue({ code: 'custom', path: ['days', i], message: 'Açık günde açılış ve kapanış saati gerekli' });
      if (!d.closed && d.opensAt && d.opensAt === d.closesAt) c.addIssue({ code: 'custom', path: ['days', i], message: 'Açılış ve kapanış aynı olamaz' });
    });
  });
const LinkDto = z.object({ label: z.string().trim().min(2).max(60), expiresInDays: z.number().int().min(1).max(730).nullable().optional() }).strict();
const DecideDto = z.object({ note: z.string().trim().max(300).optional(), categoryId: uuid.optional(), counterpartyId: uuid.nullable().optional(), documentNo: z.string().trim().max(40).nullable().optional() }).strict();
const RejectDto = z.object({ note: z.string().trim().min(5, 'Red gerekçesi en az 5 karakter').max(300) }).strict();
const SuggestionDto = z.object({ action: z.enum(['accept', 'reject']), docType: z.enum(['FIS', 'FATURA', 'IRSALIYE', 'Z_RAPORU', 'POS_SLIP', 'DEKONT', 'DIGER']).optional() }).strict();
const DayDto = z
  .object({ action: z.enum(['post', 'skip']), activityId: uuid.nullable().optional(), zReportTotal: money.optional(), cardTotal: money.optional(), allowExisting: z.boolean().optional(), note: z.string().trim().max(300).optional() })
  .strict()
  .superRefine((v, c) => {
    if (v.action === 'skip' && (!v.note || v.note.length < 5)) c.addIssue({ code: 'custom', path: ['note'], message: 'Satışın nereden girildiğini yazın (en az 5 karakter)' });
  });
const ReceiveRemitDto = z.object({ toAccountId: uuid, counted: money, note: z.string().trim().max(300).optional() }).strict();
const PayDto = z.object({ accountId: uuid, amount: money, date: isoDate, idempotencyKey: z.string().min(8).max(100) }).strict();

/**
 * Merkez: şube ayarları (kasa, onay limitleri, çalışma saatleri, QR bağlantıları), şube masrafı onayları ve personel
 * masraf iadeleri, şube belgeleri (eksik ve benzer/mükerrer) ve şube operasyon performansı.
 */
@Controller()
export class BranchCenterController {
  constructor(
    private readonly db: PrismaService,
    private readonly expenses: BranchExpenseService,
    private readonly cashOps: BranchCashService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  // ------------------------------------------------------------ şube ayarları

  @CenterStaff()
  @Get('sube-ayarlari')
  settings(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const today = core.todayInTz(this.config.APP_TIMEZONE);
      const branches = await tx.branch.findMany({ where: { active: true }, orderBy: { name: 'asc' } });
      const out = [];
      for (const b of branches) {
        const businessId = await businessOfBranch(tx, b.id, today);
        if (!businessId || !inScope(ctx.scope, businessId, b.id)) continue;
        const accounts = await tx.moneyAccount.findMany({ where: { branchId: b.id, businessId, kind: 'CASH', active: true }, select: { id: true, name: true, informal: true } });
        const links = await tx.branchAccessLink.findMany({ where: { branchId: b.id }, orderBy: { createdAt: 'desc' } });
        const staff = await tx.user.count({ where: { status: 'ACTIVE', role: 'BRANCH_STAFF', scopes: { some: { branchId: b.id } } } });
        out.push({
          id: b.id,
          name: b.name,
          code: b.code,
          businessId,
          setting: await branchSetting(tx, b.id),
          hours: await branchHours(tx, b.id),
          cashAccounts: accounts,
          staff,
          links: links.map((l) => ({ id: l.id, label: l.label, createdAt: l.createdAt.toISOString(), expiresAt: l.expiresAt?.toISOString() ?? null, revokedAt: l.revokedAt?.toISOString() ?? null, lastUsedAt: l.lastUsedAt?.toISOString() ?? null, useCount: l.useCount, active: !l.revokedAt && (!l.expiresAt || l.expiresAt > new Date()) })),
        });
      }
      const control = await tx.controlSetting.findUnique({ where: { tenantId: ctx.tenantId }, select: { branchAutoApprove: true } });
      return { canEdit: ctx.role === 'CENTER_ADMIN', autoApproveEnabled: control?.branchAutoApprove ?? false, branches: out };
    });
  }

  /**
   * Şube masraflarında kendiliğinden onayın ana anahtarı (müşteri geneli). Kapalıyken şube limitleri saklanır ama
   * uygulanmaz; her şube masrafı merkez onayına gider. Pilot başlangıçta kapalıdır.
   */
  @Roles('CENTER_ADMIN')
  @Put('sube-ayarlari/kendiliginden-onay')
  putAutoApprove(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = z.object({ enabled: z.boolean() }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const before = await tx.controlSetting.findUnique({ where: { tenantId: ctx.tenantId }, select: { branchAutoApprove: true } });
      await tx.controlSetting.upsert({ where: { tenantId: ctx.tenantId }, create: { tenantId: ctx.tenantId, branchAutoApprove: d.enabled, updatedById: ctx.userId }, update: { branchAutoApprove: d.enabled, updatedById: ctx.userId, updatedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'control_setting.branch_auto_approve', entity: 'control_setting', entityId: ctx.tenantId, data: { before: before?.branchAutoApprove ?? false, after: d.enabled } } });
      return { autoApproveEnabled: d.enabled };
    });
  }

  private async ownBranch(tx: Tx, ctx: AuthContext, branchId: string) {
    const b = await tx.branch.findUnique({ where: { id: branchId } });
    const businessId = b ? await businessOfBranch(tx, b.id, core.todayInTz(this.config.APP_TIMEZONE)) : null;
    if (!b || !businessId || !inScope(ctx.scope, businessId, b.id)) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
    return { branch: b, businessId };
  }

  @Roles('CENTER_ADMIN')
  @Put('sube-ayarlari/:branchId')
  putSetting(@Auth() ctx: AuthContext, @Param('branchId') branchId: string, @Body() body: unknown) {
    uuid.parse(branchId);
    const d = SettingDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const { businessId } = await this.ownBranch(tx, ctx, branchId);
      if (d.cashAccountId) {
        const a = await tx.moneyAccount.findUnique({ where: { id: d.cashAccountId } });
        if (!a || a.kind !== 'CASH' || !a.active || a.branchId !== branchId || a.businessId !== businessId) throw new DomainError('Şube kasası bu şubeye bağlı etkin bir kasa olmalı', 'BRANCH_CASH');
      }
      if (d.dailyAutoLimit !== null && core.money(d.dailyAutoLimit).lt(d.autoApproveLimit)) throw new DomainError('Günlük toplam sınırı tek masraf sınırından küçük olamaz', 'LIMIT_ORDER');
      const before = await branchSetting(tx, branchId);
      const data = { cashAccountId: d.cashAccountId, autoApproveLimit: d.autoApproveLimit, dailyAutoLimit: d.dailyAutoLimit, documentRequiredAbove: d.documentRequiredAbove, requireQr: d.requireQr, updatedById: ctx.userId, updatedAt: new Date() };
      await tx.branchSetting.upsert({ where: { tenantId_branchId: { tenantId: ctx.tenantId, branchId } }, create: { tenantId: ctx.tenantId, branchId, ...data }, update: data });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_setting.update', entity: 'branch', entityId: branchId, data: { before, after: d } } });
      return { ok: true };
    });
  }

  @Roles('CENTER_ADMIN')
  @Put('sube-ayarlari/:branchId/saatler')
  putHours(@Auth() ctx: AuthContext, @Param('branchId') branchId: string, @Body() body: unknown) {
    uuid.parse(branchId);
    const d = HoursDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.ownBranch(tx, ctx, branchId);
      await tx.branchHours.deleteMany({ where: { branchId } });
      await tx.branchHours.createMany({ data: d.days.map((x) => ({ tenantId: ctx.tenantId, branchId, weekday: x.weekday, closed: x.closed, opensAt: x.closed || !x.opensAt ? null : timeOf(x.opensAt), closesAt: x.closed || !x.closesAt ? null : timeOf(x.closesAt) })) });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_hours.update', entity: 'branch', entityId: branchId, data: { days: d.days } } });
      return { ok: true };
    });
  }

  /** QR bağlantısı: belirteç yalnız bir kez gösterilir; veritabanında özeti tutulur */
  @Roles('CENTER_ADMIN')
  @Post('sube-ayarlari/:branchId/baglanti')
  createLink(@Auth() ctx: AuthContext, @Param('branchId') branchId: string, @Body() body: unknown) {
    uuid.parse(branchId);
    const d = LinkDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const { branch } = await this.ownBranch(tx, ctx, branchId);
      const token = randomBytes(32).toString('base64url');
      const l = await tx.branchAccessLink.create({ data: { tenantId: ctx.tenantId, branchId, tokenHash: linkHash(token), label: d.label, createdById: ctx.userId, expiresAt: d.expiresInDays ? new Date(Date.now() + d.expiresInDays * 86400000) : null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_link.create', entity: 'branch_access_link', entityId: l.id, data: { branchId, label: d.label, expiresInDays: d.expiresInDays ?? null } } });
      return { id: l.id, branch: branch.name, path: `/sube/giris?b=${token}`, url: `${this.config.PUBLIC_URL ?? ''}/sube/giris?b=${token}` };
    });
  }

  @Roles('CENTER_ADMIN')
  @HttpCode(200)
  @Post('sube-baglantilari/:id/iptal')
  revokeLink(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const l = await tx.branchAccessLink.findUnique({ where: { id } });
      if (!l) throw new NotFoundException({ message: 'Bağlantı bulunamadı', code: 'NOT_FOUND' });
      await this.ownBranch(tx, ctx, l.branchId);
      if (!l.revokedAt) await tx.branchAccessLink.update({ where: { id }, data: { revokedAt: new Date(), revokedById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_link.revoke', entity: 'branch_access_link', entityId: id } });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ onaylar ve iadeler

  @CenterStaff()
  @Get('sube-onaylari')
  approvals(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ durum: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'ALL']).default('PENDING'), branchId: uuid.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const items = await this.expenses.listForCenter(tx, ctx, { status: f.durum, branchId: f.branchId });
      const reimburse = await this.expenses.listForCenter(tx, ctx, { reimbursement: true });
      const pending = f.durum === 'PENDING' ? items.length : (await this.expenses.listForCenter(tx, ctx, { status: 'PENDING' })).length;
      const categories = await tx.expenseCategory.findMany({ where: { active: true, kind: 'OPEX' }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
      const counterparties = await tx.counterparty.findMany({ where: { active: true, kind: { in: ['SUPPLIER', 'BOTH'] } }, select: { id: true, name: true, taxId: true }, orderBy: { name: 'asc' } });
      const limit = await approvalLimitOf(tx, ctx);
      return { items, pending, reimbursements: reimburse, categories, counterparties, canDecide: ctx.permissions.includes('approve'), approvalLimit: limit == null ? null : limit.toFixed(2) };
    });
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('sube-onaylari/:id/onayla')
  approve(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    return this.expenses.approve(ctx, id, DecideDto.parse(body ?? {}));
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('sube-onaylari/:id/reddet')
  reject(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    return this.expenses.reject(ctx, id, RejectDto.parse(body).note);
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('sube-onaylari/:id/iade-ode')
  reimburse(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    return this.expenses.reimburse(ctx, id, PayDto.parse(body));
  }

  // ------------------------------------------------------------ gün sonu satışları ve merkeze nakit teslimi (Paket 05)

  @CenterStaff()
  @Get('sube-gun-sonlari')
  dayReports(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ durum: z.enum(['PENDING', 'DONE']).default('PENDING') }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const items = await this.cashOps.listDayReports(tx, ctx, f.durum);
      const activities = await tx.activity.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } });
      const remittances = await this.cashOps.listForCenter(tx, ctx);
      const bizIds = [...new Set(remittances.filter((r) => r.status === 'PENDING').map((r) => r.businessId))];
      const accounts = (await tx.moneyAccount.findMany({ where: { active: true, kind: { in: ['CASH', 'BANK'] }, businessId: { in: bizIds } }, select: { id: true, name: true, kind: true, businessId: true, branchId: true }, orderBy: { name: 'asc' } })).filter((a) => inScope(ctx.scope, a.businessId, a.branchId));
      return { items, activities, remittances, accounts, canDecide: ctx.permissions.includes('approve') };
    });
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('sube-gun-sonlari/:id/karar')
  decideDay(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    return this.cashOps.decideDay(ctx, id, DayDto.parse(body));
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('sube-nakit-teslimleri/:id/teslim-al')
  receiveRemittance(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    return this.cashOps.receive(ctx, id, ReceiveRemitDto.parse(body));
  }

  // ------------------------------------------------------------ şube belgeleri: eksik ve benzer

  @CenterStaff()
  @RequirePermission('documents')
  @Get('sube-belgeleri')
  documents(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ month: month.optional(), branchId: uuid.optional() }).parse(q);
    const m = f.month ?? core.todayInTz(this.config.APP_TIMEZONE).slice(0, 7);
    const [y, mm] = m.split('-').map(Number);
    const from = `${m}-01`;
    const to = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    return this.db.tx(ctx, async (tx) => {
      const docs = (await tx.$queryRaw<{ id: string; businessId: string; branchId: string; fileName: string; docType: string | null; docTypeSource: string | null; docTypeConfidence: number | null; extracted: core.Extracted | null; duplicateOfId: string | null; createdAt: Date; branchExpenseId: string | null; shiftId: string | null; journalId: string | null; ocr: string | null; createdBy: string | null }[]>`
        SELECT d.id, d."businessId", d."branchId", d."fileName", d."docType", d."docTypeSource", d."docTypeConfidence", d.extracted, d."duplicateOfId", d."createdAt", d."branchExpenseId", d."shiftId", d."journalId",
               (SELECT o.status FROM ocr_job o WHERE o."documentId" = d.id) AS ocr, u.name AS "createdBy"
        FROM document d LEFT JOIN app_user u ON u.id = d."createdById"
        WHERE d."branchId" IS NOT NULL AND d."removedAt" IS NULL AND (d."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Istanbul')::date BETWEEN ${from}::date AND ${to}::date
        ORDER BY d."createdAt" DESC LIMIT 1000`).filter((d) => inScope(ctx.scope, d.businessId, d.branchId) && (!f.branchId || d.branchId === f.branchId));
      // Eksik: belge sınırının üstünde belgesiz masraflar; kart toplamı girilip POS slipi, Z toplamı girilip Z raporu eklenmemiş gün sonları
      const exp = (await tx.$queryRaw<{ id: string; businessId: string; branchId: string; date: Date; amount: string; description: string; status: string; limit: string | null }[]>`
        SELECT e.id, e."businessId", e."branchId", e.date, e.amount::text, e.description, e.status, s."documentRequiredAbove"::text AS "limit"
        FROM branch_expense e LEFT JOIN branch_setting s ON s."branchId" = e."branchId" AND s."tenantId" = e."tenantId"
        WHERE e.date BETWEEN ${from}::date AND ${to}::date AND e.status IN ('PENDING', 'APPROVED')
          AND e.amount > coalesce(s."documentRequiredAbove", 0)
          AND NOT EXISTS (SELECT 1 FROM document d WHERE d."branchExpenseId" = e.id AND d."removedAt" IS NULL)`).filter((e) => inScope(ctx.scope, e.businessId, e.branchId) && (!f.branchId || e.branchId === f.branchId));
      const shifts = (await tx.$queryRaw<{ id: string; businessId: string; branchId: string; businessDate: Date; zReportTotal: string | null; cardTotal: string | null; hasZ: boolean; hasPos: boolean }[]>`
        SELECT s.id, s."businessId", s."branchId", s."businessDate", s."zReportTotal"::text, s."cardTotal"::text,
               EXISTS (SELECT 1 FROM document d WHERE d."shiftId" = s.id AND d."docType" = 'Z_RAPORU' AND d."removedAt" IS NULL) AS "hasZ",
               EXISTS (SELECT 1 FROM document d WHERE d."shiftId" = s.id AND d."docType" = 'POS_SLIP' AND d."removedAt" IS NULL) AS "hasPos"
        FROM shift s WHERE s."closingKind" = 'DAY_END' AND s."businessDate" BETWEEN ${from}::date AND ${to}::date`).filter((s) => inScope(ctx.scope, s.businessId, s.branchId) && (!f.branchId || s.branchId === f.branchId));
      const branchNames = new Map((await tx.branch.findMany({ select: { id: true, name: true } })).map((b) => [b.id, b.name]));
      const missing = [
        ...exp.map((e) => ({ kind: 'EXPENSE' as const, refId: e.id, branch: branchNames.get(e.branchId) ?? '—', date: fmtDate(e.date), amount: e.amount, title: `Masraf belgesi yok: ${e.description}` })),
        ...shifts.filter((s) => s.zReportTotal !== null && !s.hasZ).map((s) => ({ kind: 'Z_RAPORU' as const, refId: s.id, branch: branchNames.get(s.branchId) ?? '—', date: fmtDate(s.businessDate), amount: s.zReportTotal, title: 'Z raporu toplamı girildi, Z raporu belgesi yok' })),
        ...shifts.filter((s) => s.cardTotal !== null && core.money(s.cardTotal).gt(0) && !s.hasPos).map((s) => ({ kind: 'POS_SLIP' as const, refId: s.id, branch: branchNames.get(s.branchId) ?? '—', date: fmtDate(s.businessDate), amount: s.cardTotal, title: 'Kart toplamı girildi, POS gün sonu slipi yok' })),
      ];
      const ocrMonth = await tx.$queryRaw<{ status: string; n: bigint; pages: bigint; cost: string | null; ms: number | null }[]>`
        SELECT status, count(*) n, coalesce(sum(pages),0) pages, sum(cost)::text cost, avg("durationMs")::int ms FROM ocr_job
        WHERE ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Istanbul')::date BETWEEN ${from}::date AND ${to}::date GROUP BY status`;
      return {
        month: m,
        documents: docs.map((d) => ({ ...d, branch: branchNames.get(d.branchId) ?? '—', createdAt: d.createdAt.toISOString(), target: d.branchExpenseId ? 'Masraf' : 'Vardiya' })),
        duplicates: docs.filter((d) => d.duplicateOfId).length,
        missing,
        ocr: ocrMonth.map((o) => ({ status: o.status, count: Number(o.n), pages: Number(o.pages), cost: o.cost ?? '0', avgMs: o.ms })),
      };
    });
  }

  /**
   * Okuma önerisinin kullanıcı kontrolü: öneri (tür) ancak belge yetkili bir merkez kullanıcısı onaylayınca uygulanır.
   * "Yok say" öneriyi reddeder; okunan alanlar ekranda "reddedildi" olarak kalır, hiçbir kayıt değişmez.
   */
  @CenterStaff()
  @RequirePermission('documents')
  @HttpCode(200)
  @Post('sube-belgeleri/:id/oneri')
  reviewSuggestion(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = SuggestionDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM document WHERE id = ${id}::uuid FOR UPDATE`;
      const doc = await tx.document.findUnique({ where: { id } });
      if (!doc || !doc.branchId || doc.removedAt || !inScope(ctx.scope, doc.businessId, doc.branchId)) throw new NotFoundException({ message: 'Belge bulunamadı', code: 'NOT_FOUND' });
      const ex = (doc.extracted ?? {}) as Record<string, unknown>;
      if (ex.source !== 'OCR' || !ex.suggestedType) throw new DomainError('Bu belge için okuma önerisi yok', 'NO_SUGGESTION');
      if (ex.reviewed) throw new DomainError('Öneri zaten kontrol edildi', 'ALREADY_REVIEWED', 409);
      const reviewed = { ...ex, reviewed: true, rejected: d.action === 'reject', reviewedById: ctx.userId, reviewedAt: new Date().toISOString() };
      const type = d.action === 'accept' ? (d.docType ?? (ex.suggestedType as string)) : null;
      await tx.document.update({ where: { id }, data: { extracted: reviewed as object, ...(type ? { docType: type, docTypeSource: 'USER', docTypeConfidence: null } : {}) } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: `document.ocr_${d.action}`, entity: 'document', entityId: id, data: { suggested: ex.suggestedType as string, applied: type } } });
      return { ok: true, docType: type ?? doc.docType };
    });
  }

  // ------------------------------------------------------------ şube operasyon performansı

  @CenterStaff()
  @Get('sube-performansi')
  performance(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ month: month.optional() }).parse(q);
    const m = f.month ?? core.todayInTz(this.config.APP_TIMEZONE).slice(0, 7);
    const [y, mm] = m.split('-').map(Number);
    const from = `${m}-01`;
    const to = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<
        { branchId: string; name: string; shifts: bigint; lateOpen: bigint; lateClose: bigint; dayEnds: bigint; countDiffs: bigint; diffSum: string | null; handovers: bigint; disputed: bigint; expenses: bigint; expenseSum: string | null; autoApproved: bigint; pending: bigint; rejected: bigint; avgApprovalMin: number | null; docs: bigint; missingDocs: bigint }[]
      >`
        SELECT b.id AS "branchId", b.name,
          (SELECT count(*) FROM shift s WHERE s."branchId" = b.id AND s."businessDate" BETWEEN ${from}::date AND ${to}::date) AS shifts,
          (SELECT count(*) FROM shift s WHERE s."branchId" = b.id AND s."lateOpen" AND s."businessDate" BETWEEN ${from}::date AND ${to}::date) AS "lateOpen",
          (SELECT count(*) FROM shift s WHERE s."branchId" = b.id AND s."lateClose" AND s."businessDate" BETWEEN ${from}::date AND ${to}::date) AS "lateClose",
          (SELECT count(*) FROM shift s WHERE s."branchId" = b.id AND s."closingKind" = 'DAY_END' AND s."businessDate" BETWEEN ${from}::date AND ${to}::date) AS "dayEnds",
          (SELECT count(*) FROM shift s JOIN cash_count c ON c.id = s."cashCountId" WHERE s."branchId" = b.id AND c.difference <> 0 AND s."businessDate" BETWEEN ${from}::date AND ${to}::date) AS "countDiffs",
          (SELECT sum(c.difference)::text FROM shift s JOIN cash_count c ON c.id = s."cashCountId" WHERE s."branchId" = b.id AND s."businessDate" BETWEEN ${from}::date AND ${to}::date) AS "diffSum",
          (SELECT count(*) FROM cash_handover h WHERE h."branchId" = b.id AND h.status IN ('ACCEPTED','DISPUTED') AND (h."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Istanbul')::date BETWEEN ${from}::date AND ${to}::date) AS handovers,
          (SELECT count(*) FROM cash_handover h WHERE h."branchId" = b.id AND h.status = 'DISPUTED' AND (h."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Istanbul')::date BETWEEN ${from}::date AND ${to}::date) AS disputed,
          (SELECT count(*) FROM branch_expense e WHERE e."branchId" = b.id AND e.date BETWEEN ${from}::date AND ${to}::date AND e.status <> 'CANCELLED') AS expenses,
          (SELECT sum(e.amount)::text FROM branch_expense e WHERE e."branchId" = b.id AND e.date BETWEEN ${from}::date AND ${to}::date AND e.status = 'APPROVED') AS "expenseSum",
          (SELECT count(*) FROM branch_expense e WHERE e."branchId" = b.id AND e.date BETWEEN ${from}::date AND ${to}::date AND e.status = 'APPROVED' AND e."autoApproved") AS "autoApproved",
          (SELECT count(*) FROM branch_expense e WHERE e."branchId" = b.id AND e.status = 'PENDING') AS pending,
          (SELECT count(*) FROM branch_expense e WHERE e."branchId" = b.id AND e.date BETWEEN ${from}::date AND ${to}::date AND e.status = 'REJECTED') AS rejected,
          (SELECT avg(EXTRACT(EPOCH FROM (e."decidedAt" - e."createdAt")) / 60)::int FROM branch_expense e WHERE e."branchId" = b.id AND e.date BETWEEN ${from}::date AND ${to}::date AND e.status IN ('APPROVED','REJECTED') AND NOT e."autoApproved") AS "avgApprovalMin",
          (SELECT count(*) FROM document d WHERE d."branchId" = b.id AND d."removedAt" IS NULL AND (d."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Istanbul')::date BETWEEN ${from}::date AND ${to}::date) AS docs,
          (SELECT count(*) FROM branch_expense e LEFT JOIN branch_setting st ON st."branchId" = e."branchId" WHERE e."branchId" = b.id AND e.date BETWEEN ${from}::date AND ${to}::date AND e.status IN ('PENDING','APPROVED') AND e.amount > coalesce(st."documentRequiredAbove", 0) AND NOT EXISTS (SELECT 1 FROM document d WHERE d."branchExpenseId" = e.id AND d."removedAt" IS NULL)) AS "missingDocs"
        FROM branch b WHERE b.active ORDER BY b.name`;
      const today = core.todayInTz(this.config.APP_TIMEZONE);
      const out = [];
      for (const r of rows) {
        const businessId = await businessOfBranch(tx, r.branchId, today);
        if (!businessId || !inScope(ctx.scope, businessId, r.branchId)) continue;
        const shifts = Number(r.shifts);
        out.push({
          branchId: r.branchId,
          name: r.name,
          shifts,
          lateOpen: Number(r.lateOpen),
          lateClose: Number(r.lateClose),
          dayEnds: Number(r.dayEnds),
          countDiffs: Number(r.countDiffs),
          diffSum: r.diffSum ? core.money(r.diffSum).toFixed(2) : '0.00',
          handovers: Number(r.handovers),
          disputed: Number(r.disputed),
          expenses: Number(r.expenses),
          expenseSum: r.expenseSum ? core.money(r.expenseSum).toFixed(2) : '0.00',
          autoApproved: Number(r.autoApproved),
          pending: Number(r.pending),
          rejected: Number(r.rejected),
          avgApprovalMin: r.avgApprovalMin,
          docs: Number(r.docs),
          missingDocs: Number(r.missingDocs),
          // Oran yalnız ölçülebilir payda varsa (vardiya sayısı > 0)
          onTimeOpenPct: shifts > 0 ? Math.round((100 * (shifts - Number(r.lateOpen))) / shifts) : null,
        });
      }
      return { month: m, branches: out };
    });
  }
}
