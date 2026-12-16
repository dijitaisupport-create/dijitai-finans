import { Body, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission, Roles } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';
import { businessOfBranch } from './common';
import { CloseMissingDto, CorrectionDto, DayEndService, DecideDto } from './day-end.service';

const rate = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim().replace(',', '.'))
  .refine((v) => /^\d{1,2}(\.\d{1,3})?$/.test(v) && Number(v) <= 20, 'Komisyon oranı 0–20 arasında, en çok 3 ondalık');
const TerminalDto = z
  .object({
    name: z.string().trim().min(2, 'Cihaz adını yazın').max(60),
    bankName: z.string().trim().max(60).nullable().optional(),
    terminalNo: z.string().trim().regex(/^[A-Za-z0-9-]{4,20}$/, 'Terminal numarası 4–20 harf/rakam').nullable().optional(),
    posAccountId: uuid,
    settlementAccountId: uuid.nullable().optional(),
    commissionRate: rate.nullable().optional(),
    settlementDays: z.number().int().min(0).max(60).nullable().optional(),
    activeFrom: isoDate,
  })
  .strict();
const TerminalPatchDto = TerminalDto.pick({ name: true, bankName: true, settlementAccountId: true, commissionRate: true, settlementDays: true }).partial().strict();
const EndDto = z.object({ activeTo: isoDate }).strict();

/**
 * Paket 08 — merkez: şube POS cihazları ve şube gün sonu kontrolü (tek satır özet, ayrıntı, satış kararı, düzeltme
 * isteği, eksik belge takibi). Satış onayı, teslim teyidi ve kasa farkı kararı ayrı izlenir.
 */
@Controller()
export class DayEndCenterController {
  constructor(
    private readonly db: PrismaService,
    private readonly dayEnd: DayEndService,
  ) {}

  // ------------------------------------------------------------ POS cihazları

  private async branchInScope(tx: Tx, ctx: AuthContext, branchId: string) {
    const b = await tx.branch.findUnique({ where: { id: branchId } });
    if (!b) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
    const businessId = await businessOfBranch(tx, b.id, core.todayInTz());
    if (!inScope(ctx.scope, businessId ?? '', b.id)) throw new NotFoundException({ message: 'Şube bulunamadı', code: 'NOT_FOUND' });
    return { branch: b, businessId };
  }

  private async checkAccounts(tx: Tx, businessId: string, posAccountId: string | undefined, settlementAccountId: string | null | undefined) {
    if (posAccountId) {
      const a = await tx.moneyAccount.findUnique({ where: { id: posAccountId } });
      if (!a || a.kind !== 'POS_PENDING' || a.businessId !== businessId || !a.active) throw new DomainError('Kart satışlarının biriktiği hesap, bu işletmenin etkin bekleyen POS hesabı olmalı', 'POS_ACCOUNT_INVALID');
    }
    if (settlementAccountId) {
      const s = await tx.moneyAccount.findUnique({ where: { id: settlementAccountId } });
      if (!s || s.kind !== 'BANK' || s.businessId !== businessId) throw new DomainError('Paranın geçeceği hesap bu işletmenin banka hesabı olmalı', 'SETTLEMENT_ACCOUNT_INVALID');
    }
  }

  @CenterStaff()
  @Get('sube-ayarlari/:branchId/pos-cihazlari')
  terminals(@Auth() ctx: AuthContext, @Param('branchId') branchId: string) {
    uuid.parse(branchId);
    return this.db.tx(ctx, async (tx) => {
      const { businessId } = await this.branchInScope(tx, ctx, branchId);
      const list = await tx.posTerminal.findMany({ where: { branchId }, orderBy: [{ activeTo: { sort: 'desc', nulls: 'first' } }, { name: 'asc' }] });
      const accounts = await tx.moneyAccount.findMany({ where: { businessId: businessId ?? undefined, kind: { in: ['POS_PENDING', 'BANK'] }, active: true }, select: { id: true, name: true, kind: true }, orderBy: { name: 'asc' } });
      const names = new Map(accounts.map((a) => [a.id, a.name]));
      const today = core.todayInTz();
      return {
        items: list.map((t) => ({ id: t.id, name: t.name, bankName: t.bankName, terminalNo: t.terminalNo, last4: t.terminalNo?.slice(-4) ?? null, posAccountId: t.posAccountId, posAccount: names.get(t.posAccountId) ?? '—', settlementAccountId: t.settlementAccountId, settlementAccount: t.settlementAccountId ? (names.get(t.settlementAccountId) ?? '—') : null, commissionRate: t.commissionRate?.toFixed(3) ?? null, settlementDays: t.settlementDays, activeFrom: fmtDate(t.activeFrom), activeTo: fmtDate(t.activeTo), active: !t.activeTo || fmtDate(t.activeTo)! >= today })),
        posAccounts: accounts.filter((a) => a.kind === 'POS_PENDING').map((a) => ({ id: a.id, name: a.name })),
        bankAccounts: accounts.filter((a) => a.kind === 'BANK').map((a) => ({ id: a.id, name: a.name })),
        canEdit: ctx.role === 'CENTER_ADMIN',
      };
    });
  }

  @Roles('CENTER_ADMIN')
  @HttpCode(201)
  @Post('sube-ayarlari/:branchId/pos-cihazlari')
  addTerminal(@Auth() ctx: AuthContext, @Param('branchId') branchId: string, @Body() body: unknown) {
    uuid.parse(branchId);
    const d = TerminalDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.branchInScope(tx, ctx, branchId);
      const businessId = await businessOfBranch(tx, branchId, d.activeFrom);
      if (!businessId) throw new DomainError('Şube başlangıç tarihinde bir işletmeye bağlı değil', 'BRANCH_BUSINESS');
      await this.checkAccounts(tx, businessId, d.posAccountId, d.settlementAccountId);
      const t = await tx.posTerminal.create({ data: { tenantId: ctx.tenantId, businessId, branchId, name: d.name, bankName: d.bankName ?? null, terminalNo: d.terminalNo ?? null, posAccountId: d.posAccountId, settlementAccountId: d.settlementAccountId ?? null, commissionRate: d.commissionRate ?? null, settlementDays: d.settlementDays ?? null, activeFrom: dateOf(d.activeFrom), createdById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'pos_terminal.create', entity: 'pos_terminal', entityId: t.id, data: { branchId } } });
      return { id: t.id };
    });
  }

  /** Geçmiş bildirimleri etkilemeyen alanlar (ad, banka, hedef hesap, komisyon, vade) düzenlenebilir */
  @Roles('CENTER_ADMIN')
  @Patch('pos-cihazlari/:id')
  editTerminal(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = TerminalPatchDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const t = await tx.posTerminal.findUnique({ where: { id } });
      if (!t || !inScope(ctx.scope, t.businessId, t.branchId)) throw new NotFoundException({ message: 'Cihaz bulunamadı', code: 'NOT_FOUND' });
      await this.checkAccounts(tx, t.businessId, undefined, d.settlementAccountId);
      await tx.posTerminal.update({ where: { id }, data: { ...(d.name ? { name: d.name } : {}), ...(d.bankName !== undefined ? { bankName: d.bankName } : {}), ...(d.settlementAccountId !== undefined ? { settlementAccountId: d.settlementAccountId } : {}), ...(d.commissionRate !== undefined ? { commissionRate: d.commissionRate } : {}), ...(d.settlementDays !== undefined ? { settlementDays: d.settlementDays } : {}) } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'pos_terminal.edit', entity: 'pos_terminal', entityId: id, data: { fields: Object.keys(d) } } });
      return { ok: true };
    });
  }

  /** Cihazı kullanımdan kaldır: bitiş tarihinden sonraki günlerde formda görünmez; geçmiş günler korunur */
  @Roles('CENTER_ADMIN')
  @HttpCode(200)
  @Post('pos-cihazlari/:id/kaldir')
  endTerminal(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = EndDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const t = await tx.posTerminal.findUnique({ where: { id } });
      if (!t || !inScope(ctx.scope, t.businessId, t.branchId)) throw new NotFoundException({ message: 'Cihaz bulunamadı', code: 'NOT_FOUND' });
      if (d.activeTo < fmtDate(t.activeFrom)!) throw new DomainError('Bitiş tarihi başlangıçtan önce olamaz', 'PERIOD');
      const used = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) n FROM day_end_pos_line l JOIN day_end_report r ON r.id = l."reportId" WHERE l."terminalId" = ${id}::uuid AND r."businessDate" > ${d.activeTo}::date`;
      if (Number(used[0].n)) throw new DomainError('Bu tarihten sonra cihazla gönderilmiş gün sonu var; bitiş tarihi daha sonra olmalı', 'TERMINAL_IN_USE', 409);
      await tx.posTerminal.update({ where: { id }, data: { activeTo: dateOf(d.activeTo) } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'pos_terminal.end', entity: 'pos_terminal', entityId: id, data: { activeTo: d.activeTo } } });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ gün sonu kontrolü

  @CenterStaff()
  @Get('sube-gun-sonlari/raporlar')
  list(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ durum: z.enum(['bekleyen', 'tum']).default('bekleyen'), branchId: uuid.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const items = await this.dayEnd.listForCenter(tx, ctx, { pending: f.durum === 'bekleyen', branchId: f.branchId });
      // Filtre seçenekleri yalnız kapsamdaki şubelerin son 31 günlük bildirimlerinden
      const all = f.branchId ? await this.dayEnd.listForCenter(tx, ctx, { pending: false }) : items;
      const branches = [...new Map(all.map((i) => [i.branchId, { id: i.branchId, name: i.branch }])).values()].sort((a, b) => a.name.localeCompare(b.name, 'tr'));
      return { items, branches, canDecide: ctx.permissions.includes('approve') };
    });
  }

  @CenterStaff()
  @Get('sube-gun-sonlari/rapor/:id')
  detail(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const d = await this.dayEnd.detailForCenter(tx, ctx, id);
      const activities = await tx.activity.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } });
      return { ...d, activities, canDecide: ctx.permissions.includes('approve') };
    });
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('sube-gun-sonlari/rapor/:id/karar')
  decide(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    return this.dayEnd.decide(ctx, id, DecideDto.parse(body));
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('sube-gun-sonlari/rapor/:id/duzeltme')
  correction(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    return this.dayEnd.requestCorrection(ctx, id, CorrectionDto.parse(body));
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('sube-gun-sonlari/rapor/:id/eksik-belge')
  closeMissing(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    return this.dayEnd.closeMissingDoc(ctx, id, CloseMissingDto.parse(body));
  }
}
