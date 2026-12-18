import { randomUUID } from 'node:crypto';
import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import type { UblLine } from '@dijitai-finans/core/ubl';
import { matchReceiptsToInvoice } from '@dijitai-finans/core/receipt';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';
import { reopenDeliveryForReceipt } from '../mobile/delivery-link';
import { controlSettings } from '../settings/control-settings.controller';

const qty = z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(',', '.')).refine((v) => /^\d{1,12}(\.\d{1,3})?$/.test(v) && Number(v) > 0, 'Miktar sıfırdan büyük, en çok 3 ondalık olmalı');
const price = z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(',', '.')).refine((v) => /^\d{1,12}(\.\d{1,4})?$/.test(v), 'Birim fiyat geçersiz');
const LineDto = z.object({ name: z.string().trim().min(1).max(200), unit: z.string().trim().max(20).nullable().optional(), quantity: qty, unitPrice: price.nullable().optional(), itemId: uuid.optional() }).strict();
const ReceiptDto = z
  .object({
    businessId: uuid,
    branchId: uuid.nullable().optional(),
    warehouseId: uuid.nullable().optional(),
    counterpartyId: uuid,
    waybillNo: z.string().trim().min(1).max(60),
    waybillDate: isoDate,
    receivedDate: isoDate,
    note: z.string().trim().max(500).optional(),
    lines: z.array(LineDto).min(1).max(200),
  })
  .strict();
const ReturnDto = z.object({ waybillNo: z.string().trim().min(1).max(60), date: isoDate, note: z.string().trim().max(500).optional(), lines: z.array(z.object({ lineId: uuid, quantity: qty }).strict()).min(1).max(200) }).strict();
/** Depo Operasyon sözleşmesi (docs/DEPO_OPERASYON_SOZLESME.md): kaynak referansı zorunlu, tekrar gönderim aynı kaydı döndürür */
const ExternalDto = ReceiptDto.extend({ externalRef: z.string().trim().min(3).max(120) }).strict();

type LineRow = { id: string; receiptId: string; lineNo: number; itemId: string | null; name: string; unit: string | null; quantity: string; unitPrice: string | null; returned: string; invoiced: string };

export type ReceiptInput = z.infer<typeof ReceiptDto>;

/** Şube, verilen tarihte bu işletmeye bağlı mı (tarihçeli bağ) */
export async function receiptBranchOf(tx: Tx, branchId: string, businessId: string, date: string) {
  const a = await tx.$queryRaw<{ businessId: string }[]>`
    SELECT "businessId" FROM branch_assignment WHERE "branchId" = ${branchId}::uuid
      AND "validFrom" <= ${date}::date AND ("validTo" IS NULL OR "validTo" >= ${date}::date)`;
  return a[0]?.businessId === businessId;
}


/** Ortak kayıt: elle veya Depo Operasyon'dan. Stok, depo seçiliyse ve satır ürüne bağlanabiliyorsa tutulur. */
export async function createGoodsReceipt(tx: Tx, ctx: AuthContext, dto: ReceiptInput, source: 'MANUAL' | 'DEPO_OPERASYON', externalRef: string | null) {
  if (dto.receivedDate > core.todayInTz()) throw new DomainError('Gelecek tarihli mal kabulü girilemez', 'FUTURE_DATE');
  if (!inScope(ctx.scope, dto.businessId, dto.branchId ?? null)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
  const cp = await tx.counterparty.findUnique({ where: { id: dto.counterpartyId } });
  if (!cp || !cp.active) throw new DomainError('Tedarikçi (cari) bulunamadı', 'INVALID_REFERENCE');
  if (cp.kind === 'CUSTOMER') throw new DomainError('Mal kabulü tedarikçi carisine girilir', 'COUNTERPARTY_KIND');
  if (dto.branchId && !(await receiptBranchOf(tx, dto.branchId, dto.businessId, dto.receivedDate))) throw new DomainError('Şube kabul tarihinde bu işletmeye bağlı değil', 'BRANCH_BUSINESS');
  let wh: { id: string; businessId: string } | null = null;
  if (dto.warehouseId) {
    wh = await tx.warehouse.findUnique({ where: { id: dto.warehouseId } });
    if (!wh || wh.businessId !== dto.businessId) throw new DomainError('Depo bu işletmeye ait değil', 'INVALID_REFERENCE');
  }
  const prev = await tx.goodsReceipt.findFirst({ where: { businessId: dto.businessId, counterpartyId: dto.counterpartyId, kind: 'RECEIPT', cancelledAt: null, waybillNo: { equals: dto.waybillNo, mode: 'insensitive' } } });
  if (prev) throw new DomainError(`${dto.waybillNo} numaralı irsaliye bu tedarikçiden zaten kabul edildi (${fmtDate(prev.receivedDate)})`, 'DUPLICATE_WAYBILL', 409, { receiptId: prev.id });
  const r = await tx.goodsReceipt.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, branchId: dto.branchId ?? null, warehouseId: wh?.id ?? null, counterpartyId: dto.counterpartyId, waybillNo: dto.waybillNo, waybillDate: dateOf(dto.waybillDate), receivedDate: dateOf(dto.receivedDate), source, externalRef, note: dto.note ?? null, createdById: ctx.userId } });
  const items = wh ? await tx.stockItem.findMany({ where: { active: true } }) : [];
  for (const [i, l] of dto.lines.entries()) {
    let itemId: string | null = l.itemId ?? null;
    if (itemId && !(await tx.stockItem.findUnique({ where: { id: itemId } }))) throw new DomainError(`${i + 1}. satırın ürünü bulunamadı`, 'INVALID_REFERENCE');
    if (wh && !itemId) {
      // Harici depo yoksa temel stok: aynı ad ve birimdeki ürün kartı kullanılır, yoksa açılır
      const key = `${l.name.toLocaleLowerCase('tr-TR').trim()}|${(l.unit ?? 'adet').toLocaleLowerCase('tr-TR')}`;
      let it = items.find((x) => `${x.name.toLocaleLowerCase('tr-TR').trim()}|${x.unit.toLocaleLowerCase('tr-TR')}` === key);
      if (!it) {
        it = await tx.stockItem.create({ data: { tenantId: ctx.tenantId, name: l.name, unit: l.unit ?? 'adet' } });
        items.push(it);
      }
      itemId = it.id;
    }
    await tx.goodsReceiptLine.create({ data: { tenantId: ctx.tenantId, receiptId: r.id, lineNo: i + 1, itemId, name: l.name, unit: l.unit ?? null, quantity: l.quantity, unitPrice: l.unitPrice ?? null } });
    if (wh && itemId) await tx.stockMovement.create({ data: { tenantId: ctx.tenantId, itemId, warehouseId: wh.id, quantity: l.quantity, type: 'RECEIPT', groupId: r.id, receiptId: r.id, date: dateOf(dto.receivedDate), createdById: ctx.userId } });
  }
  await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'goods_receipt.create', entity: 'goods_receipt', entityId: r.id, data: { source, externalRef, waybillNo: dto.waybillNo, lines: dto.lines.length } } });
  return r;
}


/**
 * Mal kabulü ve irsaliye: teslim alınan mal irsaliye satırlarıyla kaydedilir; iade ayrı irsaliyeyle düşülür; fatura gelince
 * irsaliyelere miktar ve fiyatla eşleştirilir. Finansal kayıt (gider/borç) faturadan oluşur; mal kabulü para hareketi üretmez.
 * Depo seçilirse temel stok hareketi tutulur. Harici depo programının veritabanına bağlanılmaz.
 */
@Controller('mal-kabul')
export class ReceiptsController {
  constructor(private readonly db: PrismaService) {}

  private async linesOf(tx: Tx, receiptIds: string[]): Promise<LineRow[]> {
    if (!receiptIds.length) return [];
    return tx.$queryRaw<LineRow[]>`
      SELECT l.id, l."receiptId", l."lineNo", l."itemId", l.name, l.unit, l.quantity::text quantity, l."unitPrice"::text "unitPrice",
        COALESCE((SELECT SUM(r.quantity) FROM goods_receipt_line r JOIN goods_receipt g ON g.id = r."receiptId" AND g."tenantId" = r."tenantId"
                  WHERE r."returnOfLineId" = l.id AND r."tenantId" = l."tenantId" AND g."cancelledAt" IS NULL), 0)::text returned,
        COALESCE((SELECT SUM(i.quantity) FROM goods_receipt_invoice i WHERE i."lineId" = l.id AND i."tenantId" = l."tenantId"), 0)::text invoiced
      FROM goods_receipt_line l WHERE l."receiptId" = ANY(${receiptIds}::uuid[]) ORDER BY l."receiptId", l."lineNo"`;
  }

  private static open(l: LineRow) {
    return core.money(l.quantity).minus(l.returned).minus(l.invoiced);
  }

  private static statusOf(lines: LineRow[], cancelled: boolean) {
    if (cancelled) return 'CANCELLED';
    const net = lines.reduce((s, l) => s.plus(core.money(l.quantity).minus(l.returned)), core.money(0));
    const inv = lines.reduce((s, l) => s.plus(l.invoiced), core.money(0));
    if (net.lte(0)) return 'RETURNED';
    if (inv.isZero()) return 'AWAITING_INVOICE';
    return lines.some((l) => ReceiptsController.open(l).gt('0.0005')) ? 'PARTIALLY_INVOICED' : 'INVOICED';
  }

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext, @Query() raw: unknown) {
    const q = z.object({ businessId: uuid.optional(), counterpartyId: uuid.optional(), durum: z.enum(['acik', 'tumu']).optional(), today: isoDate.optional() }).strict().parse(raw);
    const today = q.today ?? core.todayInTz();
    return this.db.tx(ctx, async (tx) => {
      const rs = (await tx.goodsReceipt.findMany({ where: { kind: 'RECEIPT', ...(q.businessId ? { businessId: q.businessId } : {}), ...(q.counterpartyId ? { counterpartyId: q.counterpartyId } : {}) }, orderBy: [{ receivedDate: 'desc' }, { createdAt: 'desc' }], take: 500 })).filter((r) => inScope(ctx.scope, r.businessId, r.branchId));
      const lines = await this.linesOf(tx, rs.map((r) => r.id));
      const cps = new Map((await tx.counterparty.findMany({ where: { id: { in: [...new Set(rs.map((r) => r.counterpartyId))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
      const whs = new Map((await tx.warehouse.findMany({ select: { id: true, name: true } })).map((w) => [w.id, w.name]));
      const items = rs.map((r) => {
        const ls = lines.filter((l) => l.receiptId === r.id);
        const status = ReceiptsController.statusOf(ls, !!r.cancelledAt);
        const received = fmtDate(r.receivedDate)!;
        return {
          id: r.id, businessId: r.businessId, branchId: r.branchId, warehouse: r.warehouseId ? whs.get(r.warehouseId) ?? null : null,
          counterpartyId: r.counterpartyId, counterparty: cps.get(r.counterpartyId) ?? '—',
          waybillNo: r.waybillNo, waybillDate: fmtDate(r.waybillDate), receivedDate: received, source: r.source, status,
          lineCount: ls.length,
          openLines: ls.filter((l) => ReceiptsController.open(l).gt('0.0005')).length,
          /** Faturası beklenen gün sayısı (teslimden bugüne) */
          waitingDays: status === 'AWAITING_INVOICE' || status === 'PARTIALLY_INVOICED' ? core.daysBetween(received, today) : null,
          estimatedOpenValue: ls.some((l) => l.unitPrice === null) ? null : core.sum(ls.map((l) => ReceiptsController.open(l).times(l.unitPrice!).toFixed(2))).toFixed(2),
        };
      });
      const shown = q.durum === 'tumu' ? items : items.filter((i) => i.status === 'AWAITING_INVOICE' || i.status === 'PARTIALLY_INVOICED');
      return {
        today,
        items: shown,
        totals: { awaiting: items.filter((i) => i.status === 'AWAITING_INVOICE').length, partial: items.filter((i) => i.status === 'PARTIALLY_INVOICED').length, overdue: items.filter((i) => (i.waitingDays ?? 0) > 7).length, all: items.length },
      };
    });
  }

  @CenterStaff()
  @Get('depolar')
  warehouses(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => (await tx.warehouse.findMany({ where: { active: true }, orderBy: { name: 'asc' } })).filter((w) => inScope(ctx.scope, w.businessId, w.branchId)).map((w) => ({ id: w.id, name: w.name, businessId: w.businessId, branchId: w.branchId })));
  }

  @CenterStaff()
  @Post('depolar')
  createWarehouse(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = z.object({ businessId: uuid, branchId: uuid.nullable().optional(), name: z.string().trim().min(2).max(80) }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!inScope(ctx.scope, dto.businessId, dto.branchId ?? null)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      if (dto.branchId && !(await receiptBranchOf(tx, dto.branchId, dto.businessId, core.todayInTz()))) throw new DomainError('Şube bu işletmeye bağlı değil', 'BRANCH_BUSINESS');
      const dup = (await tx.warehouse.findMany({ where: { businessId: dto.businessId, active: true } })).find((w) => w.name.toLocaleLowerCase('tr-TR') === dto.name.toLocaleLowerCase('tr-TR'));
      if (dup) throw new DomainError(`"${dup.name}" deposu zaten var`, 'DUPLICATE', 409);
      const w = await tx.warehouse.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, branchId: dto.branchId ?? null, name: dto.name } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'warehouse.create', entity: 'warehouse', entityId: w.id, data: dto } });
      return { id: w.id };
    });
  }

  /** Depodaki temel stok: mal kabulü, iade ve depolar arası taşıma toplamı */
  @CenterStaff()
  @Get('stok')
  stock(@Auth() ctx: AuthContext, @Query('warehouseId') warehouseId?: string) {
    if (warehouseId) uuid.parse(warehouseId);
    return this.db.tx(ctx, async (tx) => {
      const whs = (await tx.warehouse.findMany({ where: { active: true, ...(warehouseId ? { id: warehouseId } : {}) } })).filter((w) => inScope(ctx.scope, w.businessId, w.branchId));
      if (!whs.length) return { items: [] };
      const rows = await tx.$queryRaw<{ warehouseId: string; itemId: string; item: string; unit: string; quantity: string; last: Date }[]>`
        SELECT m."warehouseId", i.id "itemId", i.name item, i.unit, SUM(m.quantity)::text quantity, MAX(m.date) last
        FROM stock_movement m JOIN stock_item i ON i.id = m."itemId" AND i."tenantId" = m."tenantId"
        WHERE m."warehouseId" = ANY(${whs.map((w) => w.id)}::uuid[]) GROUP BY 1, 2 ORDER BY i.name`;
      const name = new Map(whs.map((w) => [w.id, w.name]));
      return { items: rows.map((r) => ({ warehouseId: r.warehouseId, warehouse: name.get(r.warehouseId), itemId: r.itemId, item: r.item, unit: r.unit, quantity: core.money(r.quantity).toFixed(3), lastDate: fmtDate(r.last) })) };
    });
  }

  @CenterStaff()
  @Get(':id')
  detail(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const r = await this.visible(tx, ctx, id);
      const lines = await this.linesOf(tx, [r.id]);
      const returns = await tx.goodsReceipt.findMany({ where: { returnOfId: r.id }, orderBy: { receivedDate: 'asc' } });
      const links = await tx.$queryRaw<{ eInvoiceId: string; number: string; issueDate: Date; lineId: string; quantity: string }[]>`
        SELECT i."eInvoiceId", e.number, e."issueDate", i."lineId", i.quantity::text quantity FROM goods_receipt_invoice i
        JOIN e_invoice e ON e.id = i."eInvoiceId" AND e."tenantId" = i."tenantId" WHERE i."receiptId" = ${r.id}::uuid ORDER BY e."issueDate"`;
      const cp = await tx.counterparty.findUnique({ where: { id: r.counterpartyId }, select: { name: true } });
      const invoices = [...new Map(links.map((l) => [l.eInvoiceId, { id: l.eInvoiceId, number: l.number, issueDate: fmtDate(l.issueDate) }])).values()];
      return {
        id: r.id, businessId: r.businessId, branchId: r.branchId, warehouseId: r.warehouseId, counterpartyId: r.counterpartyId, counterparty: cp?.name ?? '—',
        waybillNo: r.waybillNo, waybillDate: fmtDate(r.waybillDate), receivedDate: fmtDate(r.receivedDate), source: r.source, externalRef: r.externalRef, note: r.note,
        cancelled: r.cancelledAt ? { at: r.cancelledAt, reason: r.cancelReason } : null,
        status: ReceiptsController.statusOf(lines, !!r.cancelledAt),
        lines: lines.map((l) => ({ id: l.id, lineNo: l.lineNo, name: l.name, unit: l.unit, quantity: core.money(l.quantity).toFixed(3), unitPrice: l.unitPrice, returned: core.money(l.returned).toFixed(3), invoiced: core.money(l.invoiced).toFixed(3), open: ReceiptsController.open(l).toFixed(3), invoices: links.filter((x) => x.lineId === l.id).map((x) => ({ number: x.number, quantity: core.money(x.quantity).toFixed(3) })) })),
        returns: returns.map((x) => ({ id: x.id, waybillNo: x.waybillNo, date: fmtDate(x.receivedDate), cancelled: !!x.cancelledAt })),
        invoices,
      };
    });
  }

  private async visible(tx: Tx, ctx: AuthContext, id: string) {
    const r = await tx.goodsReceipt.findUnique({ where: { id } });
    if (!r || !inScope(ctx.scope, r.businessId, r.branchId)) throw new DomainError('Mal kabulü bulunamadı', 'NOT_FOUND', 404);
    return r;
  }

  @CenterStaff()
  @Post()
  add(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = ReceiptDto.parse(body);
    return this.db.tx(ctx, async (tx) => ({ id: (await createGoodsReceipt(tx, ctx, dto, 'MANUAL', null)).id, created: true }));
  }

  /**
   * Depo Operasyon entegrasyon sözleşmesi: dış sistem mal kabulünü bu uçla gönderir (doğrudan veritabanı bağlantısı yok).
   * Aynı externalRef ile tekrar gönderim yeni kayıt üretmez, ilk kaydı döndürür. Aktarım izni gerekir.
   */
  @CenterStaff()
  @RequirePermission('import')
  @Post('entegrasyon/depo-operasyon')
  external(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = ExternalDto.parse(body);
    const { externalRef, ...rest } = dto;
    return this.db.tx(ctx, async (tx) => {
      const prev = await tx.goodsReceipt.findFirst({ where: { source: 'DEPO_OPERASYON', externalRef } });
      if (prev) {
        if (!inScope(ctx.scope, prev.businessId, prev.branchId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
        // Entegrasyon merkezi mükerrer gönderim sayısı için iz (yeni kayıt yok)
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'goods_receipt.external_duplicate', entity: 'goods_receipt', entityId: prev.id, data: { externalRef, businessId: prev.businessId } } });
        return { id: prev.id, created: false };
      }
      return { id: (await createGoodsReceipt(tx, ctx, rest, 'DEPO_OPERASYON', externalRef)).id, created: true };
    });
  }

  /** İade: ayrı iade irsaliyesiyle; iade edilen miktar teslim alınandan (önceki iadeler ve faturalanan düşülerek) fazla olamaz */
  @CenterStaff()
  @Post(':id/iade')
  addReturn(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = ReturnDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const r = await this.visible(tx, ctx, id);
      if (r.kind !== 'RECEIPT' || r.cancelledAt) throw new DomainError('Yalnız geçerli bir mal kabulüne iade girilir', 'RECEIPT_STATE');
      if (dto.date < fmtDate(r.receivedDate)!) throw new DomainError('İade tarihi kabul tarihinden önce olamaz', 'DATE_ORDER');
      if (dto.date > core.todayInTz()) throw new DomainError('Gelecek tarihli iade girilemez', 'FUTURE_DATE');
      const lines = await this.linesOf(tx, [r.id]);
      for (const x of dto.lines) {
        const l = lines.find((y) => y.id === x.lineId);
        if (!l) throw new DomainError('İade satırı bu kabule ait değil', 'INVALID_REFERENCE');
        const max = core.money(l.quantity).minus(l.returned).minus(l.invoiced);
        if (core.money(x.quantity).gt(max)) throw new DomainError(`${l.name}: en çok ${max.toFixed(3)} ${l.unit ?? ''} iade edilebilir (faturalanan miktar faturadan düzeltilir)`, 'RETURN_EXCEEDS', 422);
      }
      const dup = await tx.goodsReceipt.findFirst({ where: { businessId: r.businessId, counterpartyId: r.counterpartyId, kind: 'RETURN', cancelledAt: null, waybillNo: { equals: dto.waybillNo, mode: 'insensitive' } } });
      if (dup) throw new DomainError(`${dto.waybillNo} numaralı iade irsaliyesi zaten girildi`, 'DUPLICATE_WAYBILL', 409);
      const ret = await tx.goodsReceipt.create({ data: { tenantId: ctx.tenantId, businessId: r.businessId, branchId: r.branchId, warehouseId: r.warehouseId, counterpartyId: r.counterpartyId, kind: 'RETURN', returnOfId: r.id, waybillNo: dto.waybillNo, waybillDate: dateOf(dto.date), receivedDate: dateOf(dto.date), note: dto.note ?? null, createdById: ctx.userId } });
      for (const [i, x] of dto.lines.entries()) {
        const l = lines.find((y) => y.id === x.lineId)!;
        await tx.goodsReceiptLine.create({ data: { tenantId: ctx.tenantId, receiptId: ret.id, lineNo: i + 1, itemId: l.itemId, name: l.name, unit: l.unit, quantity: x.quantity, unitPrice: l.unitPrice, returnOfLineId: l.id } });
        if (r.warehouseId && l.itemId) await tx.stockMovement.create({ data: { tenantId: ctx.tenantId, itemId: l.itemId, warehouseId: r.warehouseId, quantity: core.money(x.quantity).neg().toFixed(3), type: 'RETURN', groupId: ret.id, receiptId: ret.id, date: dateOf(dto.date), createdById: ctx.userId } });
      }
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'goods_receipt.return', entity: 'goods_receipt', entityId: r.id, data: { returnId: ret.id, waybillNo: dto.waybillNo, lines: dto.lines } } });
      return { id: ret.id };
    });
  }

  /** İptal: silinmez; faturaya bağlı kabul iptal edilemez. Stok, ters hareketle geri alınır. */
  @CenterStaff()
  @RequirePermission('approve')
  @Post(':id/iptal')
  cancel(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const r = await this.visible(tx, ctx, id);
      if (r.cancelledAt) return { id, cancelled: true, already: true };
      if (await tx.goodsReceiptInvoice.count({ where: { receiptId: r.id } })) throw new DomainError('Faturaya eşleştirilmiş kabul iptal edilemez; önce fatura eşleştirmesini kaldırın', 'RECEIPT_INVOICED', 409);
      if (r.kind === 'RECEIPT' && (await tx.goodsReceipt.count({ where: { returnOfId: r.id, cancelledAt: null } }))) throw new DomainError('İadesi olan kabul iptal edilemez; önce iadeyi iptal edin', 'RECEIPT_HAS_RETURN', 409);
      const moves = await tx.stockMovement.findMany({ where: { receiptId: r.id } });
      const groupId = randomUUID();
      for (const m of moves) await tx.stockMovement.create({ data: { tenantId: ctx.tenantId, itemId: m.itemId, warehouseId: m.warehouseId, quantity: m.quantity.neg(), type: 'RECEIPT_CANCEL', groupId, receiptId: r.id, date: m.date, createdById: ctx.userId } });
      await tx.goodsReceipt.update({ where: { id: r.id }, data: { cancelledAt: new Date(), cancelReason: dto.reason } });
      await reopenDeliveryForReceipt(tx, ctx, r.id);
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'goods_receipt.cancel', entity: 'goods_receipt', entityId: r.id, data: dto } });
      return { id, cancelled: true };
    });
  }

  private async invoiceFor(tx: Tx, ctx: AuthContext, eInvoiceId: string) {
    const e = await tx.eInvoice.findUnique({ where: { id: eInvoiceId } });
    if (!e || !inScope(ctx.scope, e.businessId)) throw new DomainError('Fatura bulunamadı', 'NOT_FOUND', 404);
    if (e.direction !== 'IN') throw new DomainError('Yalnız gelen fatura irsaliyeyle eşleştirilir', 'INVOICE_DIRECTION');
    return e;
  }

  /**
   * Faturanın irsaliye eşleştirmesi: bağlıysa mevcut dağıtım; değilse öneri. Öneri aynı işletme ve tedarikçinin açık
   * kabullerinden yapılır; faturada irsaliye numarası varsa önce o irsaliye seçilir. Tedarikçi eşleşmemişse öneri yok.
   */
  @CenterStaff()
  @Get('fatura/:eInvoiceId')
  invoiceMatch(@Auth() ctx: AuthContext, @Param('eInvoiceId') eInvoiceId: string, @Query('receiptIds') receiptIdsRaw?: string) {
    uuid.parse(eInvoiceId);
    const chosen = receiptIdsRaw ? receiptIdsRaw.split(',').filter(Boolean).map((x) => uuid.parse(x)) : null;
    return this.db.tx(ctx, async (tx) => {
      const e = await this.invoiceFor(tx, ctx, eInvoiceId);
      const settings = await controlSettings(tx);
      const linked = await tx.goodsReceiptInvoice.findMany({ where: { eInvoiceId } });
      const invLines = ((e.lines as unknown as UblLine[]) ?? []).map((l) => ({ name: l.name, unit: l.unit, quantity: l.quantity, unitPrice: l.unitPrice }));
      if (!e.counterpartyId) return { invoice: { id: e.id, number: e.number, waybillNo: e.waybillNo }, linked: false, candidates: [], suggested: [], analysis: null, reason: 'Fatura henüz bir cariye bağlı değil. Faturayı cari seçerek kaydettikten sonra teslim alınan irsaliyelerle eşleştirebilirsiniz.' };
      const cands = (await tx.goodsReceipt.findMany({ where: { kind: 'RECEIPT', cancelledAt: null, businessId: e.businessId, counterpartyId: e.counterpartyId }, orderBy: { receivedDate: 'asc' } })).filter((r) => inScope(ctx.scope, r.businessId, r.branchId));
      const lines = await this.linesOf(tx, cands.map((c) => c.id));
      // Bu faturanın kendi dağıtımı "açık" miktara geri eklenir (yeniden hesaplama için)
      const own = new Map(linked.map((l) => [l.lineId, l.quantity.toString()]));
      const openOf = (l: LineRow) => ReceiptsController.open(l).plus(own.get(l.id) ?? 0);
      const candidates = cands
        .map((c) => {
          const ls = lines.filter((l) => l.receiptId === c.id);
          return { id: c.id, waybillNo: c.waybillNo, receivedDate: fmtDate(c.receivedDate)!, open: ls.some((l) => openOf(l).gt('0.0005')), lines: ls.length, linked: linked.some((x) => x.receiptId === c.id) };
        })
        .filter((c) => c.open || c.linked);
      const byWaybill = e.waybillNo ? candidates.filter((c) => c.waybillNo.toUpperCase() === e.waybillNo!.toUpperCase()).map((c) => c.id) : [];
      const suggested = linked.length ? [...new Set(linked.map((l) => l.receiptId))] : byWaybill.length ? byWaybill : candidates.map((c) => c.id);
      const use = chosen ?? suggested;
      const analysis = matchReceiptsToInvoice({
        invoiceLines: invLines,
        receiptLines: lines.filter((l) => use.includes(l.receiptId)).map((l) => ({ receiptId: l.receiptId, receiptDate: candidates.find((c) => c.id === l.receiptId)?.receivedDate ?? '', lineId: l.id, name: l.name, unit: l.unit, open: openOf(l).toFixed(3), unitPrice: l.unitPrice })),
        unitPricePct: settings.unitPricePct,
      });
      return {
        invoice: { id: e.id, number: e.number, issueDate: fmtDate(e.issueDate), waybillNo: e.waybillNo, status: e.status },
        linked: linked.length > 0,
        candidates,
        suggested,
        selected: use,
        suggestionReason: linked.length ? 'Kayıtlı eşleştirme' : byWaybill.length ? `Faturadaki irsaliye numarası (${e.waybillNo}) ile` : candidates.length ? 'Tedarikçinin faturası beklenen kabulleri, en eskiden başlayarak' : null,
        analysis,
        unitPricePct: settings.unitPricePct,
      };
    });
  }

  /** Eşleştirmeyi kaydet: dağıtım sunucuda yeniden hesaplanır (istemcinin gönderdiği miktara güvenilmez) */
  @CenterStaff()
  @Post('fatura/:eInvoiceId')
  saveMatch(@Auth() ctx: AuthContext, @Param('eInvoiceId') eInvoiceId: string, @Body() body: unknown) {
    uuid.parse(eInvoiceId);
    const dto = z.object({ receiptIds: z.array(uuid).min(1).max(50) }).strict().parse(body);
    return this.db.tx(
      ctx,
      async (tx) => {
        const e = await this.invoiceFor(tx, ctx, eInvoiceId);
        if (!e.counterpartyId) throw new DomainError('Faturanın tedarikçisi cariye bağlı değil', 'COUNTERPARTY_REQUIRED');
        if (await tx.goodsReceiptInvoice.count({ where: { eInvoiceId } })) throw new DomainError('Bu fatura zaten eşleştirildi; değiştirmek için önce eşleştirmeyi kaldırın', 'ALREADY_MATCHED', 409);
        // Eşzamanlı iki eşleştirme aynı irsaliye satırını iki kez kapatmasın
        await tx.$executeRaw`SELECT id FROM goods_receipt WHERE id = ANY(${dto.receiptIds}::uuid[]) FOR UPDATE`;
        const rs = await tx.goodsReceipt.findMany({ where: { id: { in: dto.receiptIds } } });
        if (rs.length !== new Set(dto.receiptIds).size) throw new DomainError('İrsaliyelerden bazıları bulunamadı', 'INVALID_REFERENCE');
        for (const r of rs) {
          if (r.kind !== 'RECEIPT' || r.cancelledAt) throw new DomainError(`${r.waybillNo}: geçerli bir mal kabulü değil`, 'RECEIPT_STATE');
          if (r.businessId !== e.businessId || r.counterpartyId !== e.counterpartyId) throw new DomainError(`${r.waybillNo}: faturayla aynı işletme ve tedarikçiye ait değil`, 'RECEIPT_MISMATCH');
        }
        const settings = await controlSettings(tx);
        const lines = await this.linesOf(tx, rs.map((r) => r.id));
        const analysis = matchReceiptsToInvoice({
          invoiceLines: ((e.lines as unknown as UblLine[]) ?? []).map((l) => ({ name: l.name, unit: l.unit, quantity: l.quantity, unitPrice: l.unitPrice })),
          receiptLines: lines.map((l) => ({ receiptId: l.receiptId, receiptDate: fmtDate(rs.find((r) => r.id === l.receiptId)!.receivedDate)!, lineId: l.id, name: l.name, unit: l.unit, open: ReceiptsController.open(l).toFixed(3), unitPrice: l.unitPrice })),
          unitPricePct: settings.unitPricePct,
        });
        const allocs = analysis.rows.flatMap((r) => r.allocations).filter((a) => core.money(a.quantity).gt(0));
        if (!allocs.length) throw new DomainError('Faturadaki ürünler seçilen irsaliyelerle eşleşmedi (ad ve birim karşılaştırılır)', 'NO_MATCH');
        for (const a of allocs) await tx.goodsReceiptInvoice.create({ data: { tenantId: ctx.tenantId, eInvoiceId, receiptId: a.receiptId, lineId: a.lineId, quantity: a.quantity, createdById: ctx.userId } });
        await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'goods_receipt.match', entity: 'e_invoice', entityId: eInvoiceId, data: { receiptIds: dto.receiptIds, summary: analysis.summary } } });
        return { matched: allocs.length, summary: analysis.summary };
      },
      { isolation: 'ReadCommitted' },
    );
  }

  @CenterStaff()
  @Delete('fatura/:eInvoiceId')
  unmatch(@Auth() ctx: AuthContext, @Param('eInvoiceId') eInvoiceId: string) {
    uuid.parse(eInvoiceId);
    return this.db.tx(ctx, async (tx) => {
      await this.invoiceFor(tx, ctx, eInvoiceId);
      const n = await tx.goodsReceiptInvoice.deleteMany({ where: { eInvoiceId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'goods_receipt.unmatch', entity: 'e_invoice', entityId: eInvoiceId, data: { removed: n.count } } });
      return { removed: n.count };
    });
  }
}
