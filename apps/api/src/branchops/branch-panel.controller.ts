import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, Roles } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { LedgerService } from '../ledger/ledger.service';
import { accountBalance } from '../accounts/accounts.controller';
import { recordCashCount } from '../reconciliation/reconciliation.controller';
import { DOC_TYPES, MAX_DOC_BYTES, storeBranchDocument } from '../documents/doc-store';
import { BranchCtx, branchCtx, branchPostingCtx } from './common';
import { BranchExpenseService } from './branch-expense.service';

/** Sayım tutarı: 0 olabilir, virgül kabul edilir */
const count = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim().replace(',', '.'))
  .refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v), 'Sayım tutarını girin (0 veya daha büyük, en çok 2 ondalık)');
const note = z.string().trim().max(500).optional();
const OpenDto = z.object({ counted: count, note }).strict();
const CloseDto = z.object({ counted: count, zReportTotal: count.optional(), cardTotal: count.optional(), note }).strict();
const HandoverDto = z.object({ toUserId: uuid, counted: count, note }).strict();
const ReceiveDto = z.object({ counted: count, note }).strict();
const ExpenseDto = z
  .object({
    idempotencyKey: z.string().min(8).max(100),
    date: isoDate.optional(),
    amount,
    categoryId: uuid,
    description: z.string().trim().min(2, 'Ne için harcandığını yazın').max(300),
    paidFrom: z.enum(['CASH', 'EMPLOYEE']),
    employeeId: uuid.optional(),
    docType: z.enum(DOC_TYPES).optional(),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.paidFrom === 'EMPLOYEE' && !v.employeeId) c.addIssue({ code: 'custom', path: ['employeeId'], message: 'Masrafı cebinden ödeyen personeli seçin' });
  });
const DocDto = z.object({ docType: z.enum(DOC_TYPES).optional(), note: z.string().trim().max(200).optional() }).strict();

const tl = (v: string | number) => core.money(String(v)).toFixed(2);
const diffOf = (a: string, b: string) => core.money(a).minus(core.money(b)).toFixed(2);

/**
 * Şube paneli (yalnız şube personeli, yalnız oturum şubesi). Vardiya açılışı, gün sonu, kasa devri ve teslim
 * doğrulaması, masraf girişi ve belge yükleme. Kasa sayımı "kör"dür: sistemin beklediği tutar personele gösterilmez;
 * fark merkezde incelemeye düşer. Personel defter kaydı, bakiye, başka şube veya merkez verisi göremez.
 */
@Controller('sube')
@Roles('BRANCH_STAFF')
export class BranchPanelController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
    private readonly expenses: BranchExpenseService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private bctx(tx: Tx, ctx: AuthContext) {
    return branchCtx(tx, ctx, this.config.APP_TIMEZONE);
  }

  @Get('durum')
  status(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const open = b.cash ? await tx.shift.findFirst({ where: { moneyAccountId: b.cash.id, status: 'OPEN' } }) : null;
      const toMe = b.cash ? await tx.cashHandover.findFirst({ where: { moneyAccountId: b.cash.id, status: 'PENDING', toUserId: ctx.userId } }) : null;
      const fromMe = b.cash ? await tx.cashHandover.findFirst({ where: { moneyAccountId: b.cash.id, status: 'PENDING', fromUserId: ctx.userId } }) : null;
      const staff = await tx.user.findMany({ where: { status: 'ACTIVE', role: 'BRANCH_STAFF', id: { not: ctx.userId }, scopes: { some: { branchId: b.branchId } } }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
      const names = new Map((await tx.user.findMany({ where: { id: { in: [open?.openedById, toMe?.fromUserId, fromMe?.toUserId].filter(Boolean) as string[] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const categories = await tx.expenseCategory.findMany({ where: { active: true, kind: 'OPEX' }, select: { id: true, name: true, parentId: true, cashGroup: true }, orderBy: { name: 'asc' } });
      const employees = await tx.employee.findMany({ where: { active: true, branchId: b.branchId }, select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } });
      const mine = await this.expenses.listForStaff(tx, ctx.userId, b.branchId);
      const shiftDocs = open ? await tx.document.findMany({ where: { shiftId: open.id, removedAt: null }, select: { id: true, docType: true, fileName: true } }) : [];
      const todayHours = core.openTiming(b.hours, b.today, b.local);
      return {
        branch: { id: b.branchId, name: b.branchName },
        business: { id: b.businessId, name: b.businessName },
        today: b.today,
        hours: { opensAt: todayHours.opensAt, closesAt: todayHours.closesAt, closedDay: todayHours.closedDay, defined: b.hours.length > 0 },
        cash: b.cash ? { id: b.cash.id, name: b.cash.name } : null,
        shift: open
          ? { id: open.id, mine: open.openedById === ctx.userId, openedBy: names.get(open.openedById) ?? '—', openedAt: open.openedAt.toISOString(), businessDate: fmtDate(open.businessDate), lateOpen: open.lateOpen, documents: open.openedById === ctx.userId ? shiftDocs.map((d) => ({ id: d.id, docType: d.docType, fileName: d.fileName })) : [] }
          : null,
        handoverToMe: toMe ? { id: toMe.id, from: names.get(toMe.fromUserId) ?? '—', createdAt: toMe.createdAt.toISOString() } : null,
        handoverFromMe: fromMe ? { id: fromMe.id, to: names.get(fromMe.toUserId) ?? '—', createdAt: fromMe.createdAt.toISOString() } : null,
        colleagues: staff,
        categories: categories.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId })),
        employees: employees.map((e) => ({ id: e.id, name: e.fullName })),
        limits: { autoApproveLimit: b.setting.autoApproveLimit, documentRequiredAbove: b.setting.documentRequiredAbove },
        expenses: mine,
      };
    });
  }

  /** Vardiya açılışı: kasadaki parayı say. Sistemin beklediğiyle fark varsa merkez incelemesine düşer (personele gösterilmez). */
  @HttpCode(201)
  @Post('vardiya-ac')
  open(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = OpenDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const pending = await tx.cashHandover.findFirst({ where: { moneyAccountId: cash.id, status: 'PENDING' } });
      if (pending) throw new DomainError(pending.toUserId === ctx.userId ? 'Size bekleyen bir kasa devri var. Önce kasayı sayıp teslim alın.' : 'Kasa devri bekleniyor; teslim alacak kişi onaylamadan yeni vardiya açılamaz.', 'HANDOVER_PENDING', 409);
      await this.assertNoOpen(tx, cash.id);
      const expected = await accountBalance(tx, cash.id, b.today);
      const timing = core.openTiming(b.hours, b.today, b.local);
      const s = await tx.shift.create({ data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, moneyAccountId: cash.id, businessDate: dateOf(b.today), openedById: ctx.userId, openingCount: tl(d.counted), openingExpected: expected, lateOpen: timing.late, note: d.note ?? null } });
      const diff = diffOf(d.counted, expected);
      if (!core.money(diff).isZero()) await this.review(tx, ctx, b, 'SHIFT_OPEN_DIFF', `${b.branchName}: vardiya açılış sayımında fark ${diff}`, diff, 'shift', s.id);
      if (timing.late) await this.review(tx, ctx, b, 'SHIFT_LATE_OPEN', `${b.branchName}: vardiya ${timing.minutes} dk geç açıldı`, null, 'shift', s.id);
      await this.audit(tx, ctx, 'shift.open', s.id, { late: timing.late, hasDifference: !core.money(diff).isZero() });
      return { id: s.id, recorded: true, late: timing.late };
    });
  }

  /** Gün sonu: kasayı say, Z raporu ve kart toplamını gir. Kasa sayımı gün sonu sayımına bağlanır (fark incelemeye düşer). */
  @HttpCode(200)
  @Post('vardiya-kapat')
  close(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = CloseDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const s = await this.myOpenShift(tx, ctx, cash.id);
      const bDate = fmtDate(s.businessDate)!;
      const expected = await accountBalance(tx, cash.id, bDate);
      const timing = core.closeTiming(b.hours, bDate, b.local);
      // Günün kasa sayımı: aynı gün için sayım girilmişse (merkez girdi) ikinci kez yazılmaz, vardiyada kalır
      const existing = await tx.cashCount.findFirst({ where: { moneyAccountId: cash.id, date: s.businessDate } });
      let cashCountId = existing?.id ?? null;
      if (!existing) cashCountId = (await recordCashCount(tx, branchPostingCtx(ctx, b), this.ledger, cash.id, bDate, tl(d.counted))).id;
      await tx.shift.update({ where: { id: s.id }, data: { status: 'CLOSED', closedById: ctx.userId, closedAt: new Date(), closingCount: tl(d.counted), closingExpected: expected, closingKind: 'DAY_END', lateClose: timing.late, zReportTotal: d.zReportTotal ? tl(d.zReportTotal) : null, cardTotal: d.cardTotal ? tl(d.cardTotal) : null, cashCountId, note: d.note ?? s.note } });
      if (timing.late) await this.review(tx, ctx, b, 'SHIFT_LATE_CLOSE', `${b.branchName}: gün sonu ${timing.minutes} dk geç kapatıldı`, null, 'shift', s.id);
      const diff = diffOf(d.counted, expected);
      await this.audit(tx, ctx, 'shift.close', s.id, { late: timing.late, hasDifference: !core.money(diff).isZero() });
      return { id: s.id, closed: true, hasDifference: !core.money(diff).isZero(), countRecordedBefore: !!existing };
    });
  }

  /** Kasa devri: teslim eden sayar ve vardiyasını kapatır; teslim alan kendi hesabıyla sayıp onaylar. */
  @HttpCode(201)
  @Post('kasa-devret')
  handover(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = HandoverDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const s = await this.myOpenShift(tx, ctx, cash.id);
      if (d.toUserId === ctx.userId) throw new DomainError('Kasayı kendinize devredemezsiniz', 'HANDOVER_SELF');
      const to = await tx.user.findFirst({ where: { id: d.toUserId, status: 'ACTIVE', role: 'BRANCH_STAFF', scopes: { some: { branchId: b.branchId } } } });
      if (!to) throw new DomainError('Teslim alacak kişi bu şubede çalışan etkin bir personel olmalı', 'HANDOVER_TARGET');
      const expected = await accountBalance(tx, cash.id, fmtDate(s.businessDate)!);
      await tx.shift.update({ where: { id: s.id }, data: { status: 'CLOSED', closedById: ctx.userId, closedAt: new Date(), closingCount: tl(d.counted), closingExpected: expected, closingKind: 'HANDOVER', note: d.note ?? s.note } });
      const h = await tx.cashHandover.create({ data: { tenantId: ctx.tenantId, branchId: b.branchId, moneyAccountId: cash.id, fromShiftId: s.id, fromUserId: ctx.userId, toUserId: to.id, declaredAmount: tl(d.counted), note: d.note ?? null } });
      const diff = diffOf(d.counted, expected);
      if (!core.money(diff).isZero()) await this.review(tx, ctx, b, 'SHIFT_CLOSE_DIFF', `${b.branchName}: devir öncesi sayımda fark ${diff}`, diff, 'shift', s.id);
      await this.audit(tx, ctx, 'handover.create', h.id, { to: to.id });
      return { id: h.id, to: to.name };
    });
  }

  /** Teslim alma: teslim alan kasayı kör sayar. Eşitse kabul, değilse "farklı" olarak kayda geçer ve merkez incelemesine düşer. */
  @HttpCode(200)
  @Post('devir/:id/teslim-al')
  receive(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = ReceiveDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const h = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cash_handover WHERE id = ${id}::uuid FOR UPDATE`;
      const ho = h.length ? await tx.cashHandover.findUnique({ where: { id } }) : null;
      if (!ho || ho.branchId !== b.branchId || ho.toUserId !== ctx.userId) throw new NotFoundException({ message: 'Kasa devri bulunamadı', code: 'NOT_FOUND' });
      if (ho.status !== 'PENDING') throw new DomainError('Bu kasa devri zaten sonuçlandı', 'HANDOVER_DONE', 409);
      await this.assertNoOpen(tx, ho.moneyAccountId);
      const received = tl(d.counted);
      const difference = diffOf(received, ho.declaredAmount.toFixed(2));
      const same = core.money(difference).isZero();
      const s = await tx.shift.create({ data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, moneyAccountId: ho.moneyAccountId, businessDate: dateOf(b.today), openedById: ctx.userId, openingCount: received, openingExpected: await accountBalance(tx, ho.moneyAccountId, b.today), fromHandoverId: ho.id } });
      await tx.cashHandover.update({ where: { id }, data: { status: same ? 'ACCEPTED' : 'DISPUTED', receivedAmount: received, difference, respondedAt: new Date(), responseNote: d.note ?? null, toShiftId: s.id } });
      if (!same) await this.review(tx, ctx, b, 'CASH_HANDOVER_DIFF', `${b.branchName}: kasa devrinde teslim eden ile alan arasında fark ${difference}`, difference, 'cash_handover', id);
      await this.audit(tx, ctx, 'handover.receive', id, { matched: same });
      return { matched: same, shiftId: s.id };
    });
  }

  /** Teslim eden, karşı taraf onaylamadan devri geri alabilir; kendi vardiyası yeniden açılır */
  @HttpCode(200)
  @Post('devir/:id/iptal')
  cancelHandover(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      await tx.$queryRaw`SELECT id FROM cash_handover WHERE id = ${id}::uuid FOR UPDATE`;
      const ho = await tx.cashHandover.findUnique({ where: { id } });
      if (!ho || ho.branchId !== b.branchId || ho.fromUserId !== ctx.userId) throw new NotFoundException({ message: 'Kasa devri bulunamadı', code: 'NOT_FOUND' });
      if (ho.status !== 'PENDING') throw new DomainError('Teslim alındığı için geri alınamaz', 'HANDOVER_DONE', 409);
      await tx.cashHandover.update({ where: { id }, data: { status: 'CANCELLED', respondedAt: new Date() } });
      await tx.shift.update({ where: { id: ho.fromShiftId }, data: { status: 'OPEN', closedById: null, closedAt: null, closingCount: null, closingExpected: null, closingKind: null } });
      await this.audit(tx, ctx, 'handover.cancel', id, {});
      return { ok: true };
    });
  }

  /** Masraf girişi (isteğe bağlı belge fotoğrafıyla). Limit içindeyse kendiliğinden deftere yazılır, değilse merkez onayı bekler. */
  @HttpCode(201)
  @Post('masraf')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOC_BYTES } }))
  expense(@Auth() ctx: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    const d = ExpenseDto.parse({ ...body, employeeId: body.employeeId || undefined, date: body.date || undefined, docType: body.docType || undefined });
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      return this.expenses.submit(tx, ctx, b, { ...d, date: d.date ?? b.today }, file);
    });
  }

  /** Eksik belgeyi sonradan ekleme (kendi masrafına) */
  @HttpCode(201)
  @Post('masraf/:id/belge')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOC_BYTES } }))
  expenseDoc(@Auth() ctx: AuthContext, @Param('id') id: string, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    uuid.parse(id);
    const d = DocDto.parse({ docType: body.docType || undefined, note: body.note || undefined });
    if (!file) throw new DomainError('Belge fotoğrafı seçin', 'FILE_REQUIRED', 400);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const e = await tx.branchExpense.findUnique({ where: { id } });
      if (!e || e.branchId !== b.branchId || e.createdById !== ctx.userId) throw new NotFoundException({ message: 'Masraf bulunamadı', code: 'NOT_FOUND' });
      if (e.status === 'REJECTED' || e.status === 'CANCELLED') throw new DomainError('Reddedilen veya iptal edilen masrafa belge eklenmez', 'EXPENSE_CLOSED');
      const doc = await storeBranchDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, businessId: e.businessId, branchId: e.branchId, branchExpenseId: e.id, userType: d.docType ?? null, note: d.note ?? null, ocrEnabled: this.config.OCR_ENABLED === 'on' }, file);
      if (e.status === 'APPROVED' && e.journalId) await tx.document.update({ where: { id: doc.id }, data: { journalId: e.journalId } });
      return doc;
    });
  }

  @HttpCode(200)
  @Post('masraf/:id/iptal')
  cancelExpense(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const e = await tx.branchExpense.findUnique({ where: { id } });
      if (!e || e.branchId !== b.branchId || e.createdById !== ctx.userId) throw new NotFoundException({ message: 'Masraf bulunamadı', code: 'NOT_FOUND' });
      if (e.status !== 'PENDING') throw new DomainError('Yalnız onay bekleyen masraf iptal edilebilir. Onaylanmış masraf için merkeze başvurun.', 'EXPENSE_NOT_PENDING', 409);
      await tx.branchExpense.update({ where: { id }, data: { status: 'CANCELLED', decidedAt: new Date(), decidedById: ctx.userId, decisionNote: 'Şube iptal etti' } });
      await this.audit(tx, ctx, 'branch_expense.cancel', id, {});
      return { ok: true };
    });
  }

  /** Vardiya belgesi: Z raporu, POS slipi, irsaliye vb. Açık vardiyaya bağlanır. */
  @HttpCode(201)
  @Post('belge')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOC_BYTES } }))
  shiftDoc(@Auth() ctx: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    const d = DocDto.parse({ docType: body.docType || undefined, note: body.note || undefined });
    if (!file) throw new DomainError('Belge fotoğrafı seçin', 'FILE_REQUIRED', 400);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const s = await this.myOpenShift(tx, ctx, cash.id);
      return storeBranchDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, businessId: s.businessId, branchId: s.branchId, shiftId: s.id, userType: d.docType ?? null, note: d.note ?? null, ocrEnabled: this.config.OCR_ENABLED === 'on' }, file);
    });
  }

  private needCash(b: BranchCtx) {
    if (!b.cash) throw new DomainError('Şubenin kasası tanımlı değil. Merkez yöneticisine bildirin.', 'BRANCH_CASH_MISSING');
    return b.cash;
  }

  private async assertNoOpen(tx: Tx, accountId: string) {
    const other = await tx.shift.findFirst({ where: { moneyAccountId: accountId, status: 'OPEN' } });
    if (other) {
      const who = await tx.user.findUnique({ where: { id: other.openedById }, select: { name: true } });
      throw new DomainError(`Kasada açık vardiya var (${who?.name ?? 'başka personel'}). Önce kasa devri veya gün sonu yapılmalı.`, 'SHIFT_OPEN', 409);
    }
  }

  private async myOpenShift(tx: Tx, ctx: AuthContext, accountId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM shift WHERE "moneyAccountId" = ${accountId}::uuid AND status = 'OPEN' FOR UPDATE`;
    const s = rows.length ? await tx.shift.findUnique({ where: { id: rows[0].id } }) : null;
    if (!s) throw new DomainError('Açık vardiya yok. Önce vardiyayı açın.', 'NO_OPEN_SHIFT', 409);
    if (s.openedById !== ctx.userId) throw new DomainError('Açık vardiya başka personelde. Kasa devri onunla yapılır.', 'SHIFT_NOT_MINE', 409);
    return s;
  }

  private review(tx: Tx, ctx: AuthContext, b: BranchCtx, kind: string, title: string, amountValue: string | null, refType: string, refId: string) {
    return tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, kind, title, amount: amountValue, refType, refId } });
  }

  private audit(tx: Tx, ctx: AuthContext, action: string, id: string, data: Prisma.InputJsonValue) {
    return tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action, entity: action.split('.')[0], entityId: id, data } });
  }
}
