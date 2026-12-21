import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, Roles } from '../auth/decorators';
import { AuthContext, hasBranchCash } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { LedgerService } from '../ledger/ledger.service';
import { expectedCash, recordCashCount, recordPhysicalCount } from '../reconciliation/reconciliation.controller';
import { criticalSpaceFull, DOC_TYPES, GapResult, MAX_DOC_BYTES, recordDocumentGap, storeBranchDocument, throwIfGap } from '../documents/doc-store';
import { BranchCtx, branchCtx, branchPostingCtx } from './common';
import { BranchExpenseService } from './branch-expense.service';
import { OcrService } from '../documents/ocr.service';
import { DRAFT_STATUS_LABEL, DraftSuggestion } from './expense-draft';
import { BranchCashService, SALES_STATUS_LABEL } from './branch-cash.service';
import { DayEndService, ResubmitDayEndDto, SubmitDayEndDto } from './day-end.service';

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
    paidFrom: z.enum(['CASH', 'COMPANY_CARD', 'EMPLOYEE', 'CREDIT']),
    employeeId: uuid.optional(),
    docType: z.enum(DOC_TYPES).optional(),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.paidFrom === 'EMPLOYEE' && !v.employeeId) c.addIssue({ code: 'custom', path: ['employeeId'], message: 'Masrafı cebinden ödeyen personeli seçin' });
  });
const DraftSubmitDto = z
  .object({
    idempotencyKey: z.string().min(8).max(100),
    date: isoDate.optional(),
    amount,
    categoryId: uuid,
    description: z.string().trim().min(2, 'Ne için harcandığını yazın').max(300),
    paidFrom: z.enum(['CASH', 'COMPANY_CARD', 'EMPLOYEE', 'CREDIT']),
    employeeId: uuid.optional(),
    documentNo: z.string().trim().max(40).optional(),
    /** Önerilen cari kabul edildi mi (personel cari listesi görmez; yalnız öneriyi kabul eder veya reddeder) */
    useCounterparty: z.boolean().optional(),
    /** Paket 09.7: önerilen masraf kartı kabul edildi mi (personel kart listesi görmez) */
    useCard: z.boolean().optional(),
    /** Paket 09.7: ürün satırları; farklı başlıklar olabilir, toplam masraf tutarına eşit olmalı */
    lines: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(120),
            quantity: z.string().trim().max(20).nullable().optional(),
            unit: z.string().trim().max(20).nullable().optional(),
            unitPrice: amount.nullable().optional(),
            discount: amount.nullable().optional(),
            vatRate: z.number().int().min(0).max(30).nullable().optional(),
            total: amount,
            categoryId: uuid,
            stockItemId: uuid.nullable().optional(),
          })
          .strict(),
      )
      .max(100)
      .optional(),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.paidFrom === 'EMPLOYEE' && !v.employeeId) c.addIssue({ code: 'custom', path: ['employeeId'], message: 'Masrafı cebinden ödeyen personeli seçin' });
  });
const RemitDto = z.object({ idempotencyKey: z.string().min(8).max(100), amount, carrier: z.string().trim().max(80).optional(), note }).strict();
const DocDto = z.object({ docType: z.enum(DOC_TYPES).optional(), note: z.string().trim().max(200).optional() }).strict();
/** Vardiya belgesi: POS kapanış raporu hangi cihazın, yemek kartı raporu mu */
const ShiftDocDto = DocDto.extend({ posTerminalId: uuid.optional(), mealCard: z.enum(['1']).optional() }).strict();

const tl = (v: string | number) => core.money(String(v)).toFixed(2);
const diffOf = (a: string, b: string) => core.money(a).minus(core.money(b)).toFixed(2);

/**
 * Şube paneli (yalnız şube personeli, yalnız oturum şubesi). Vardiya açılışı, gün sonu, kasa devri ve teslim
 * doğrulaması, masraf girişi ve belge yükleme. Kasa sayımı "kör"dür: sistemin beklediği tutar personele gösterilmez;
 * fark merkezde incelemeye düşer. Personel defter kaydı, bakiye, başka şube veya merkez verisi göremez.
 */
/** Paket 09.30: kasa işlemleri yalnız kasa yetkili şube personelinde (sunucuda uygulanır) */
function requireCash(ctx: AuthContext) {
  if (!hasBranchCash(ctx)) throw new ForbiddenException({ message: 'Kasa işlemleri için kasa yetkiniz yok. Şube yöneticinize veya merkeze başvurun.', code: 'NO_CASH_PERMISSION' });
}

@Controller('sube')
@Roles('BRANCH_STAFF')
export class BranchPanelController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
    private readonly expenses: BranchExpenseService,
    private readonly ocr: OcrService,
    private readonly cashOps: BranchCashService,
    private readonly dayEnd: DayEndService,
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
        canCash: hasBranchCash(ctx),
        shift: open
          ? { id: open.id, mine: open.openedById === ctx.userId, openedBy: names.get(open.openedById) ?? '—', openedAt: open.openedAt.toISOString(), businessDate: fmtDate(open.businessDate), lateOpen: open.lateOpen, documents: open.openedById === ctx.userId ? shiftDocs.map((d) => ({ id: d.id, docType: d.docType, fileName: d.fileName })) : [] }
          : null,
        handoverToMe: toMe ? { id: toMe.id, from: names.get(toMe.fromUserId) ?? '—', createdAt: toMe.createdAt.toISOString() } : null,
        handoverFromMe: fromMe ? { id: fromMe.id, to: names.get(fromMe.toUserId) ?? '—', createdAt: fromMe.createdAt.toISOString() } : null,
        colleagues: staff,
        categories: categories.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId })),
        employees: employees.map((e) => ({ id: e.id, name: e.fullName })),
        // Müşteri ayarında kendiliğinden onay kapalıysa şube limiti geçerli değildir: personele etkin sınır gösterilir
        limits: { autoApproveLimit: (await tx.controlSetting.findUnique({ where: { tenantId: ctx.tenantId }, select: { branchAutoApprove: true } }))?.branchAutoApprove ? b.setting.autoApproveLimit : '0.00', documentRequiredAbove: b.setting.documentRequiredAbove },
        expenses: mine,
        remittances: await this.cashOps.listForStaff(tx, ctx.userId, b.branchId),
        dayEnds: await this.dayEnd.listForStaff(tx, b.branchId),
        terminalCount: (await this.dayEnd.terminalsOn(tx, b.branchId, open ? fmtDate(open.businessDate)! : b.today)).length,
        // Okuma gerçekten çalışır mı: ortam bayrağı VE müşteri ayarında yerel sağlayıcı birlikte gerekir (Paket 09)
        ocrOn: this.config.OCR_ENABLED === 'on' && !!(await tx.integrationSetting.findFirst({ select: { ocrProvider: true } }).then((x) => x && x.ocrProvider !== 'none')),
        // Gider başlığı seçicisinde "Son kullanılanlar": bu şubenin son masraflarındaki başlıklar (en çok 3)
        recentCategoryIds: [...new Set((await tx.branchExpense.findMany({ where: { branchId: b.branchId }, orderBy: { createdAt: 'desc' }, take: 30, select: { categoryId: true } })).map((x) => x.categoryId))].slice(0, 3),
        todayClose: await (async () => {
          if (open || !b.cash) return null;
          const c = await tx.shift.findFirst({ where: { moneyAccountId: b.cash.id, businessDate: dateOf(b.today), status: 'CLOSED', closingKind: 'DAY_END' }, orderBy: { closedAt: 'desc' } });
          if (!c?.closedAt) return null;
          const by = c.closedById ? (await tx.user.findUnique({ where: { id: c.closedById }, select: { name: true } }))?.name : null;
          // Günün satışları gün sonu bildirimindedir; sonradan sayımla kapanan vardiya "bildirilmedi" göstermesin
          const rep = await tx.dayEndReport.findFirst({ where: { branchId: b.branchId, businessDate: dateOf(b.today) }, select: { shiftId: true } });
          const salesShift = rep && rep.shiftId !== c.id ? await tx.shift.findUnique({ where: { id: rep.shiftId }, select: { salesStatus: true } }) : null;
          const st = salesShift?.salesStatus ?? c.salesStatus;
          return { closedAt: c.closedAt.toISOString(), by: by ?? '—', salesStatus: st, salesLabel: SALES_STATUS_LABEL[st] };
        })(),
      };
    });
  }

  /** Vardiya açılışı: kasadaki parayı say. Sistemin beklediğiyle fark varsa merkez incelemesine düşer (personele gösterilmez). */
  @HttpCode(201)
  @Post('vardiya-ac')
  open(@Auth() ctx: AuthContext, @Body() body: unknown) {
    requireCash(ctx);
    const d = OpenDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const pending = await tx.cashHandover.findFirst({ where: { moneyAccountId: cash.id, status: 'PENDING' } });
      if (pending) throw new DomainError(pending.toUserId === ctx.userId ? 'Size bekleyen bir kasa devri var. Önce kasayı sayıp teslim alın.' : 'Kasa devri bekleniyor; teslim alacak kişi onaylamadan yeni vardiya açılamaz.', 'HANDOVER_PENDING', 409);
      await this.assertNoOpen(tx, cash.id);
      const expected = await expectedCash(tx, cash.id, b.today);
      const timing = core.openTiming(b.hours, b.today, b.local);
      const s = await tx.shift.create({ data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, moneyAccountId: cash.id, businessDate: dateOf(b.today), openedById: ctx.userId, openingCount: tl(d.counted), openingExpected: expected, lateOpen: timing.late, note: d.note ?? null } });
      await recordPhysicalCount(tx, ctx, { moneyAccountId: cash.id, businessId: b.businessId, branchId: b.branchId, businessDate: b.today, kind: 'OPEN', counted: tl(d.counted), shiftId: s.id });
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
    requireCash(ctx);
    const d = CloseDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const s = await this.myOpenShift(tx, ctx, cash.id);
      const bDate = fmtDate(s.businessDate)!;
      const expected = await expectedCash(tx, cash.id, bDate);
      const timing = core.closeTiming(b.hours, bDate, b.local);
      // Z raporu girildiyse satış merkez onayına gider. Kasa sayımı, satış kararı ve o güne ait teslim alınmamış
      // nakit gönderimi kalmayana kadar bekletilir (yoksa günün satışı/teslimi sahte sayım farkı olur).
      const hasZ = d.zReportTotal !== undefined;
      if (hasZ && core.money(d.cardTotal ?? '0').gt(core.money(d.zReportTotal!))) throw new DomainError('Kartlı satış toplamı Z raporu toplamından büyük olamaz', 'CARD_GT_Z');
      // Bu gün için gün sonu bildirimi gönderildiyse satış ikinci kez bildirilemez; vardiya yalnız sayımla kapanır
      if (hasZ && (await tx.dayEndReport.findFirst({ where: { branchId: b.branchId, businessDate: s.businessDate }, select: { id: true } }))) throw new DomainError('Bu günün gün sonu satışları zaten gönderildi; vardiyayı yalnız kasa sayımıyla kapatın', 'DAY_END_EXISTS', 409);
      const salesStatus = hasZ ? 'PENDING' : 'NONE';
      const existing = await tx.cashCount.findFirst({ where: { moneyAccountId: cash.id, date: s.businessDate } });
      const blockers = await this.cashOps.countBlockers(tx, { moneyAccountId: cash.id, businessDate: s.businessDate, salesStatus });
      const defer = !existing && (blockers.salesPending || blockers.pendingRemit > 0);
      let cashCountId = existing?.id ?? null;
      // Fiziksel sayım kapanış anında değiştirilemez kayıt olarak saklanır; bekletilen sayım da bu değeri kullanır
      const pc = await recordPhysicalCount(tx, ctx, { moneyAccountId: cash.id, businessId: b.businessId, branchId: b.branchId, businessDate: bDate, kind: 'CLOSE', counted: tl(d.counted), shiftId: s.id });
      if (!existing && !defer) cashCountId = (await recordCashCount(tx, branchPostingCtx(ctx, b), this.ledger, cash.id, bDate, tl(d.counted), { physicalCountId: pc.id })).id;
      await tx.shift.update({ where: { id: s.id }, data: { status: 'CLOSED', closedById: ctx.userId, closedAt: new Date(), closingCount: tl(d.counted), closingExpected: expected, closingKind: 'DAY_END', lateClose: timing.late, zReportTotal: d.zReportTotal ? tl(d.zReportTotal) : null, cardTotal: d.cardTotal ? tl(d.cardTotal) : null, cashCountId, note: d.note ?? s.note, salesStatus, countPending: defer } });
      if (timing.late) await this.review(tx, ctx, b, 'SHIFT_LATE_CLOSE', `${b.branchName}: gün sonu ${timing.minutes} dk geç kapatıldı`, null, 'shift', s.id);
      // Fark yalnız sayım kaydedildiyse bilinir; bekletilen sayımın farkı merkez onayından sonra hesaplanır
      const diff = defer ? '0' : diffOf(d.counted, expected);
      await this.audit(tx, ctx, 'shift.close', s.id, { late: timing.late, hasDifference: !core.money(diff).isZero(), salesReported: hasZ, countDeferred: defer });
      return { id: s.id, closed: true, hasDifference: !core.money(diff).isZero(), countRecordedBefore: !!existing, salesPending: hasZ, countDeferred: defer };
    });
  }

  /** Kasa devri: teslim eden sayar ve vardiyasını kapatır; teslim alan kendi hesabıyla sayıp onaylar. */
  @HttpCode(201)
  @Post('kasa-devret')
  handover(@Auth() ctx: AuthContext, @Body() body: unknown) {
    requireCash(ctx);
    const d = HandoverDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const s = await this.myOpenShift(tx, ctx, cash.id);
      if (d.toUserId === ctx.userId) throw new DomainError('Kasayı kendinize devredemezsiniz', 'HANDOVER_SELF');
      const to = await tx.user.findFirst({ where: { id: d.toUserId, status: 'ACTIVE', role: 'BRANCH_STAFF', scopes: { some: { branchId: b.branchId } } } });
      if (!to) throw new DomainError('Teslim alacak kişi bu şubede çalışan etkin bir personel olmalı', 'HANDOVER_TARGET');
      const expected = await expectedCash(tx, cash.id, fmtDate(s.businessDate)!);
      await tx.shift.update({ where: { id: s.id }, data: { status: 'CLOSED', closedById: ctx.userId, closedAt: new Date(), closingCount: tl(d.counted), closingExpected: expected, closingKind: 'HANDOVER', note: d.note ?? s.note } });
      const h = await tx.cashHandover.create({ data: { tenantId: ctx.tenantId, branchId: b.branchId, moneyAccountId: cash.id, fromShiftId: s.id, fromUserId: ctx.userId, toUserId: to.id, declaredAmount: tl(d.counted), note: d.note ?? null } });
      await recordPhysicalCount(tx, ctx, { moneyAccountId: cash.id, businessId: b.businessId, branchId: b.branchId, businessDate: fmtDate(s.businessDate)!, kind: 'HANDOVER', counted: tl(d.counted), shiftId: s.id, handoverId: h.id });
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
    requireCash(ctx);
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
      const s = await tx.shift.create({ data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, moneyAccountId: ho.moneyAccountId, businessDate: dateOf(b.today), openedById: ctx.userId, openingCount: received, openingExpected: await expectedCash(tx, ho.moneyAccountId, b.today), fromHandoverId: ho.id } });
      await recordPhysicalCount(tx, ctx, { moneyAccountId: ho.moneyAccountId, businessId: b.businessId, branchId: b.branchId, businessDate: b.today, kind: 'RECEIVE', counted: received, shiftId: s.id, handoverId: ho.id });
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
    requireCash(ctx);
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

  /** Merkeze nakit gönderimi: açık vardiyadaki kasadan. Para hareketi merkez sayıp teslim alınca yazılır. */
  @HttpCode(201)
  @Post('merkeze-nakit')
  remit(@Auth() ctx: AuthContext, @Body() body: unknown) {
    requireCash(ctx);
    const d = RemitDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const s = await this.myOpenShift(tx, ctx, cash.id);
      return this.cashOps.declare(tx, ctx, b, s, d);
    });
  }

  @HttpCode(200)
  @Post('merkeze-nakit/:id/iptal')
  cancelRemit(@Auth() ctx: AuthContext, @Param('id') id: string) {
    requireCash(ctx);
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => this.cashOps.cancelDeclared(tx, ctx, await this.bctx(tx, ctx), id));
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
      let doc;
      try {
        doc = await storeBranchDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, businessId: e.businessId, branchId: e.branchId, branchExpenseId: e.id, userType: d.docType ?? null, note: d.note ?? null, ocrEnabled: this.config.OCR_ENABLED === 'on' }, file);
      } catch (err) {
        // Paket 10.2: ek alan da doluysa masraf korunur, eksik belge kaydı açık kalır
        const full = criticalSpaceFull(err);
        if (!full) throw err;
        return { gap: await recordDocumentGap(tx, { tenantId: ctx.tenantId, userId: ctx.userId, businessId: e.businessId, branchId: e.branchId, branchExpenseId: e.id, docType: 'GIDER_BELGESI', fileSize: file.size, limitMb: full.limitMb }) } as GapResult;
      }
      if (e.status === 'APPROVED' && e.journalId) await tx.document.update({ where: { id: doc.id }, data: { journalId: e.journalId } });
      return doc;
    }).then(throwIfGap);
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

  /** Vardiya belgesi: Z raporu, POS kapanış raporu (cihaz seçilerek), yemek kartı raporu, irsaliye vb. Açık vardiyaya bağlanır. */
  @HttpCode(201)
  @Post('belge')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOC_BYTES } }))
  shiftDoc(@Auth() ctx: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    requireCash(ctx);
    const d = ShiftDocDto.parse({ docType: body.docType || undefined, note: body.note || undefined, posTerminalId: body.posTerminalId || undefined, mealCard: body.mealCard || undefined });
    if (!file) throw new DomainError('Belge fotoğrafı seçin', 'FILE_REQUIRED', 400);
    return this.afterDoc(ctx, this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const s = await this.myOpenShift(tx, ctx, cash.id);
      return this.storeShiftDoc(tx, ctx, b, s, d, file);
    }).then(throwIfGap));
  }

  private async storeShiftDoc(tx: Tx, ctx: AuthContext, b: BranchCtx, s: { id: string; businessId: string; branchId: string; businessDate: Date }, d: z.infer<typeof ShiftDocDto>, file: Express.Multer.File) {
    let docType = d.docType ?? null;
    if (d.posTerminalId) {
      const t = (await this.dayEnd.terminalsOn(tx, b.branchId, fmtDate(s.businessDate)!)).find((x) => x.id === d.posTerminalId);
      if (!t) throw new DomainError('Cihazı listeden seçin', 'INVALID_REFERENCE');
      docType = 'POS_SLIP';
    }
    if (d.mealCard) docType = 'POS_SLIP';
    const note = d.mealCard ? `Yemek kartı raporu${d.note ? ` · ${d.note}` : ''}` : (d.note ?? null);
    let doc;
    try {
      doc = await storeBranchDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, businessId: s.businessId, branchId: s.branchId, shiftId: s.id, userType: docType as core.DocType | null, note, ocrEnabled: this.config.OCR_ENABLED === 'on' }, file);
    } catch (err) {
      // Paket 10.2: Z raporu / POS gün sonu / dekont için ek alan da doluysa vardiya kaydı korunur, eksik belge açılır
      const full = criticalSpaceFull(err);
      if (!full) throw err;
      return { gap: await recordDocumentGap(tx, { tenantId: ctx.tenantId, userId: ctx.userId, businessId: s.businessId, branchId: s.branchId, shiftId: s.id, docType: full.docType, fileSize: file.size, limitMb: full.limitMb }) } as GapResult;
    }
    if (d.posTerminalId) await tx.document.update({ where: { id: doc.id }, data: { posTerminalId: d.posTerminalId } });
    return { ...doc, posTerminalId: d.posTerminalId ?? null, ocrNote: doc.ocrQueued ? 'Belge okunuyor; okunan tutar yalnız öneri olarak gösterilir.' : 'Otomatik okuma yapılmadı (belge okuma kapalı). Tutarları elle girin.' };
  }

  // ------------------------------------------------------------ gün sonu (Paket 08)

  /** Gün sonu formu: aktif POS cihazları ve vardiya belgeleri. Beklenen kasa bakiyesi dönmez (kör sayım). */
  @Get('gun-sonu')
  dayEndForm(@Auth() ctx: AuthContext) {
    requireCash(ctx);
    return this.db.tx(ctx, async (tx) => ({
      ...(await this.dayEnd.form(tx, ctx, await this.bctx(tx, ctx))),
      // Paket 09.6: okuma açıksa satış adımında "rapordan oku" önerisi gösterilir
      ocrOn: this.config.OCR_ENABLED === 'on' && !!(await tx.integrationSetting.findFirst({ select: { ocrProvider: true } }).then((x) => x && x.ocrProvider !== 'none')),
    }));
  }

  /** Tek gönderi: satışlar (nakit + cihaz bazında POS + diğer), eksik belge gerekçeleri ve kör kasa sayımı */
  @HttpCode(201)
  @Post('gun-sonu')
  submitDayEnd(@Auth() ctx: AuthContext, @Body() body: unknown) {
    requireCash(ctx);
    const d = SubmitDayEndDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const again = await this.dayEnd.repeated(tx, ctx, d.idempotencyKey);
      if (again) return again;
      const b = await this.bctx(tx, ctx);
      const cash = this.needCash(b);
      const s = await this.myOpenShift(tx, ctx, cash.id);
      return this.dayEnd.submit(tx, ctx, b, s, d);
    });
  }

  @Get('gun-sonlarim')
  myDayEnds(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => this.dayEnd.listForStaff(tx, (await this.bctx(tx, ctx)).branchId));
  }

  @Get('gun-sonu/:id')
  dayEndDetail(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => this.dayEnd.detailForStaff(tx, await this.bctx(tx, ctx), id));
  }

  /** Düzeltme istenen gün sonunu yeniden gönder (önceki sürüm saklanır; kasa sayımı değişmez) */
  @HttpCode(200)
  @Post('gun-sonu/:id/duzelt')
  resubmitDayEnd(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    requireCash(ctx);
    uuid.parse(id);
    const d = ResubmitDayEndDto.parse(body);
    return this.db.tx(ctx, async (tx) => this.dayEnd.resubmit(tx, ctx, await this.bctx(tx, ctx), id, d));
  }

  /** Gönderilmiş gün sonuna eksik belge ekleme (sonuçlanmamışsa) */
  @HttpCode(201)
  @Post('gun-sonu/:id/belge')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOC_BYTES } }))
  dayEndDoc(@Auth() ctx: AuthContext, @Param('id') id: string, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    requireCash(ctx);
    uuid.parse(id);
    const d = ShiftDocDto.parse({ docType: body.docType || undefined, note: body.note || undefined, posTerminalId: body.posTerminalId || undefined, mealCard: body.mealCard || undefined });
    if (!file) throw new DomainError('Belge fotoğrafı seçin', 'FILE_REQUIRED', 400);
    return this.afterDoc(ctx, this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const r = await tx.dayEndReport.findUnique({ where: { id } });
      if (!r || r.branchId !== b.branchId) throw new NotFoundException({ message: 'Gün sonu bulunamadı', code: 'NOT_FOUND' });
      if (r.status === 'DONE') throw new DomainError('Sonuçlanan gün sonuna belge eklenmez; merkeze iletin', 'DAY_END_DONE', 409);
      const s = await tx.shift.findUniqueOrThrow({ where: { id: r.shiftId } });
      return this.storeShiftDoc(tx, ctx, b, s, d, file);
    }).then(throwIfGap));
  }

  /** Belge kaydı tamamlandıktan sonra okuma kuyruğunu hemen başlat (okuma kapalıysa iş yoktur) */
  private async afterDoc<T extends { ocrQueued?: boolean }>(ctx: AuthContext, p: Promise<T>): Promise<T> {
    const r = await p;
    if (r.ocrQueued) this.ocr.kick(ctx.tenantId);
    return r;
  }

  // ------------------------------------------------------------ belgeden masraf (Paket 05)

  /**
   * Fotoğrafla başla: belge saklanır, okuma açıksa kuyruğa alınır ve hemen başlatılır. Taslak okunan alanlar ve
   * önerilerle dolar; personel kontrol edip gönderir. Belgeden gelen masraf her zaman merkez onayına gider.
   */
  @HttpCode(201)
  @Post('belgeden-masraf')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOC_BYTES } }))
  draftFromDoc(@Auth() ctx: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, string>) {
    const d = DocDto.parse({ docType: body.docType || undefined, note: body.note || undefined });
    if (!file) throw new DomainError('Belge fotoğrafı seçin', 'FILE_REQUIRED', 400);
    return this.db
      .tx(ctx, async (tx) => {
        const b = await this.bctx(tx, ctx);
        const doc = await storeBranchDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, businessId: b.businessId, branchId: b.branchId, userType: d.docType ?? null, note: d.note ?? null, ocrEnabled: this.config.OCR_ENABLED === 'on', purpose: 'expense' }, file);
        const draft = await tx.expenseDraft.create({
          data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, documentId: doc.id, createdById: ctx.userId, status: doc.ocrQueued ? 'READING' : 'MANUAL', readNote: doc.ocrQueued ? null : 'Otomatik okuma kapalı' },
        });
        await this.audit(tx, ctx, 'expense_draft.create', draft.id, { ocr: doc.ocrQueued });
        return { draft: await this.draftView(tx, draft.id), document: doc };
      })
      .then((r) => {
        if (r.document.ocrQueued) this.ocr.kick(ctx.tenantId);
        return r.draft;
      });
  }

  @Get('taslaklar')
  drafts(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const rows = await tx.expenseDraft.findMany({ where: { branchId: b.branchId, createdById: ctx.userId, status: { in: ['READING', 'READY', 'MANUAL'] } }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true } });
      return Promise.all(rows.map((r) => this.draftView(tx, r.id)));
    });
  }

  @Get('taslak/:id')
  draft(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      await this.ownDraft(tx, ctx, b, id);
      return this.draftView(tx, id);
    });
  }

  @HttpCode(201)
  @Post('taslak/:id/gonder')
  submitDraft(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = DraftSubmitDto.parse(body ?? {});
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      await tx.$queryRaw`SELECT id FROM expense_draft WHERE id = ${id}::uuid FOR UPDATE`;
      const dr = await this.ownDraft(tx, ctx, b, id);
      if (dr.status === 'SUBMITTED') {
        const e = await tx.branchExpense.findUnique({ where: { id: dr.branchExpenseId! } });
        if (e && e.idempotencyKey === d.idempotencyKey) return { id: e.id, status: e.status, autoApproved: e.autoApproved, reasons: e.approvalReason ? e.approvalReason.split('; ') : [], document: null, repeated: true };
        throw new DomainError('Bu taslak zaten gönderildi', 'DRAFT_SUBMITTED', 409);
      }
      if (dr.status === 'DISCARDED') throw new DomainError('Bu taslaktan vazgeçildi', 'DRAFT_DISCARDED', 409);
      const sug = dr.suggestion as DraftSuggestion | null;
      // Okuma sonucu olan taslak, personel tüm alanları değiştirse bile belgeden gelmiş sayılır: merkez onayı zorunlu.
      // Okuma bitmeden elle doldurulup gönderilen taslak elle girilmiş masraftır (okuma sonucu sonradan taslağa yazılmaz).
      const fromRead = dr.status === 'READY';
      const r = await this.expenses.submit(tx, ctx, b, {
        idempotencyKey: d.idempotencyKey,
        date: d.date ?? b.today,
        amount: d.amount,
        categoryId: d.categoryId,
        description: d.description,
        paidFrom: d.paidFrom,
        employeeId: d.employeeId,
        source: fromRead ? 'DOCUMENT' : 'MANUAL',
        counterpartyId: d.useCounterparty && sug?.counterparty ? sug.counterparty.counterpartyId : null,
        documentNo: d.documentNo || null,
        existingDocumentId: dr.documentId,
        lines: d.lines,
        recurringExpenseId: d.useCard && sug?.card && !sug.card.recorded ? sug.card.cardId : null,
      });
      await tx.expenseDraft.update({ where: { id }, data: { status: 'SUBMITTED', branchExpenseId: r.id } });
      // Düzeltme izi: okunan değerden farklı gönderilen alanlar (ölçüm için; değerler değil yalnız alan adları)
      const changed = fromRead && sug ? (['amount', 'date', 'documentNo'] as const).filter((k) => (sug[k] ?? null) !== ((k === 'amount' ? core.money(d.amount).toFixed(2) : k === 'date' ? (d.date ?? b.today) : d.documentNo || null) ?? null)) : [];
      const catChanged = fromRead && sug?.category ? sug.category.categoryId !== d.categoryId : false;
      await this.audit(tx, ctx, 'expense_draft.submit', id, { expenseId: r.id, fromRead, corrected: [...changed, ...(catChanged ? ['category'] : [])] });
      return r;
    });
  }

  @HttpCode(200)
  @Post('taslak/:id/vazgec')
  discardDraft(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const b = await this.bctx(tx, ctx);
      const dr = await this.ownDraft(tx, ctx, b, id);
      if (dr.status === 'SUBMITTED') throw new DomainError('Gönderilen taslaktan vazgeçilemez; masrafı iptal edin', 'DRAFT_SUBMITTED', 409);
      if (dr.status !== 'DISCARDED') {
        await tx.expenseDraft.update({ where: { id }, data: { status: 'DISCARDED' } });
        await tx.document.update({ where: { id: dr.documentId }, data: { removedAt: new Date(), removedById: ctx.userId, removeReason: 'Şube taslaktan vazgeçti' } });
        await this.audit(tx, ctx, 'expense_draft.discard', id, {});
      }
      return { ok: true };
    });
  }

  private async ownDraft(tx: Tx, ctx: AuthContext, b: BranchCtx, id: string) {
    const dr = await tx.expenseDraft.findUnique({ where: { id } });
    if (!dr || dr.branchId !== b.branchId || dr.createdById !== ctx.userId) throw new NotFoundException({ message: 'Taslak bulunamadı', code: 'NOT_FOUND' });
    return dr;
  }

  /** Personel görünümü: okunan alanlar, alan güveni ve öneriler. Ham metin ve başka kayıt gösterilmez. */
  private async draftView(tx: Tx, id: string) {
    const dr = await tx.expenseDraft.findUniqueOrThrow({ where: { id } });
    const doc = await tx.document.findUnique({ where: { id: dr.documentId }, select: { fileName: true, docType: true } });
    const job = await tx.ocrJob.findFirst({ where: { documentId: dr.documentId }, select: { status: true, error: true } });
    const read = dr.readResult as core.ReceiptRead | null;
    const sug = dr.suggestion as DraftSuggestion | null;
    const cat = sug?.category ? await tx.expenseCategory.findUnique({ where: { id: sug.category.categoryId }, select: { name: true } }) : null;
    return {
      id: dr.id,
      status: dr.status,
      statusLabel: DRAFT_STATUS_LABEL[dr.status],
      createdAt: dr.createdAt.toISOString(),
      note: dr.readNote ?? (dr.status === 'READING' && job?.status === 'QUEUED' && job.error ? job.error : null),
      document: { id: dr.documentId, fileName: doc?.fileName ?? null, docType: doc?.docType ?? null },
      read: read
        ? {
            vendorName: read.vendorName,
            taxId: read.taxId,
            documentNo: read.documentNo,
            date: read.date,
            time: read.time ?? null,
            lines: read.lines,
            discount: read.discount,
            vat: read.vat,
            vatTotal: read.vatTotal,
            total: read.total,
            paymentMethod: read.paymentMethod,
            attention: read.attention,
          }
        : null,
      suggestion: sug ? { ...sug, category: sug.category ? { ...sug.category, name: cat?.name ?? null } : null, counterparty: sug.counterparty ? { name: sug.counterparty.name, confidence: sug.counterparty.confidence, reason: sug.counterparty.reason } : null } : null,
      expenseId: dr.branchExpenseId,
    };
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
