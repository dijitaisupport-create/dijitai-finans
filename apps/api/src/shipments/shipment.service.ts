import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import Decimal from 'decimal.js';
import * as core from '@dijitai-finans/core';
import { Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthContext, inScope } from '../auth/context';
import { AppConfig, CONFIG } from '../config';
import { createGoodsReceipt, receiptBranchOf } from '../receipts/receipts.controller';
import { storeBranchDocument } from '../documents/doc-store';

/**
 * Paket 09.30: sevkiyat (beklenen teslimat) ve teslim doğrulaması.
 *
 * - Her sevkiyatın benzersiz numarası (SV-000001) ve imzalı teslimat QR'ı (DJS1.<kimlik>.<imza>) vardır. QR yalnız
 *   sevkiyatı BULUR; teslim alma yetkisi vermez, kendiliğinden teslimat veya stok hareketi oluşturmaz.
 * - Teslim alan kişi üç yoldan biriyle doğrulanır: Dijitai Pass NFC kart + PIN, QR personel kartı + PIN (yetkili şube
 *   terminalinde) veya kayıtlı kişisel telefondaki oturum (cihaz imzası). Doğrulama tek kullanımlık ve kısa ömürlüdür.
 * - Stok sahibi FINANS ise kabul edilen sağlam miktar mevcut mal kabulüyle BİR KEZ stoğa girer (tekrar gönderimde aynı
 *   sonuç). EXTERNAL ise (depo/Holy Cup Master sevkiyatı) burada stok veya finans hareketi oluşmaz; yalnız teslim
 *   doğrulaması, miktarlar ve fark incelemesi tutulur.
 * - Fazla ve hasarlı miktar stoğa girmez; fark incelemeye gider. Cari borç, gider veya ödeme oluşmaz.
 */
export type ReceiveMethod = 'NFC_PIN' | 'QR_PIN' | 'PERSONAL_DEVICE' | 'CENTER';

export interface Verification {
  id: string;
  tenantId: string;
  userId: string;
  employeeId: string | null;
  name: string;
  branchId: string;
  deviceId: string | null;
  method: ReceiveMethod;
  until: number;
}

export interface ReceiveInput {
  outcome: core.ReceiptOutcome;
  lines: { lineId: string; received: string; damaged?: string }[];
  note?: string | null;
  idempotencyKey: string;
}

const VERIFY_TTL_MS = 5 * 60_000;
const OPEN = ['EXPECTED', 'PARTIAL'];

@Injectable()
export class ShipmentService {
  private readonly verifs = new Map<string, Verification>();

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  // ------------------------------------------------------------ teslimat QR (saklanmaz; sunucu sırrıyla imzalı)

  private qrMac(tenantId: string, id: string) {
    const key = createHash('sha256').update(`ship-qr:${this.config.JWT_SECRET}`).digest();
    return createHmac('sha256', key).update(`${tenantId}:${id}`).digest('base64url').slice(0, 22);
  }

  qrText(tenantId: string, id: string) {
    return `DJS1.${id}.${this.qrMac(tenantId, id)}`;
  }

  /** QR metninden sevkiyat kimliği (imza bu müşteriye ait değilse null) */
  parseQr(text: string, tenantId: string): string | null {
    const m = /^DJS1\.([0-9a-f-]{36})\.([A-Za-z0-9_-]{22})$/.exec(String(text ?? '').trim());
    if (!m) return null;
    const want = Buffer.from(this.qrMac(tenantId, m[1]));
    const got = Buffer.from(m[2]);
    return want.length === got.length && timingSafeEqual(want, got) ? m[1] : null;
  }

  // ------------------------------------------------------------ oluşturma

  private async nextNo(tx: Tx, tenantId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ship:${tenantId}`}))`;
    const last = await tx.expectedDelivery.findFirst({ orderBy: { shipmentNo: 'desc' }, select: { shipmentNo: true } });
    return `SV-${String((last ? Number(last.shipmentNo.slice(3)) : 0) + 1).padStart(6, '0')}`;
  }

  async event(tx: Tx, ctx: { tenantId: string; userId?: string | null }, deliveryId: string, stage: string, a: { actorName?: string | null; actorUserId?: string | null; note?: string | null } = {}) {
    await tx.deliveryEvent.create({ data: { tenantId: ctx.tenantId, deliveryId, stage, actorName: a.actorName ?? null, actorUserId: a.actorUserId ?? null, note: a.note ?? null, createdById: ctx.userId ?? null } });
  }

  /**
   * Sevkiyat oluştur. Gönderen: tedarikçi (cari; stok burada, mevcut mal kabulüyle) veya depo / dış sistem (stok kaynak
   * sistemde). Tasks açıksa şubenin mal kabulü sorumlusuna görev düşer.
   */
  async create(
    tx: Tx,
    ctx: AuthContext,
    d: {
      businessId: string;
      branchId: string;
      warehouseId?: string | null;
      counterpartyId?: string | null;
      senderWarehouseId?: string | null;
      senderName?: string | null;
      waybillNo?: string | null;
      waybillDate?: string | null;
      expectedDate: string;
      lines: { name: string; unit?: string | null; quantity: string; itemId?: string | null }[];
    },
    ext: { source: 'HOLY_CUP_MASTER'; externalRef: string } | null = null,
  ) {
    if (!(await receiptBranchOf(tx, d.branchId, d.businessId, d.expectedDate))) throw new DomainError('Şube teslim tarihinde bu işletmeye bağlı değil', 'BRANCH_BUSINESS');
    if (d.warehouseId) {
      const w = await tx.warehouse.findUnique({ where: { id: d.warehouseId } });
      if (!w || w.businessId !== d.businessId || (w.branchId && w.branchId !== d.branchId)) throw new DomainError('Depo bu şubeye ait değil', 'INVALID_REFERENCE');
    }
    let senderName = d.senderName?.trim() || null;
    let cpName: string | null = null;
    if (d.senderWarehouseId) {
      const w = await tx.warehouse.findUnique({ where: { id: d.senderWarehouseId } });
      if (!w || !w.active) throw new DomainError('Gönderen depo bulunamadı', 'INVALID_REFERENCE');
      senderName = w.name;
    }
    const stockOwner = ext || !d.counterpartyId ? 'EXTERNAL' : 'FINANS';
    if (d.counterpartyId) {
      const cp = await tx.counterparty.findUnique({ where: { id: d.counterpartyId } });
      if (!cp || !cp.active || cp.kind === 'CUSTOMER') throw new DomainError('Tedarikçi (cari) bulunamadı', 'INVALID_REFERENCE');
      cpName = cp.name;
    } else if (!senderName) throw new DomainError('Gönderen tedarikçiyi veya depoyu seçin', 'SENDER_REQUIRED');
    if (stockOwner === 'FINANS' && !d.waybillNo) throw new DomainError('Tedarikçi sevkiyatında irsaliye numarası gerekli', 'WAYBILL_REQUIRED');
    if (d.counterpartyId && d.waybillNo && (await tx.expectedDelivery.findFirst({ where: { businessId: d.businessId, counterpartyId: d.counterpartyId, status: { not: 'CANCELLED' }, waybillNo: { equals: d.waybillNo, mode: 'insensitive' } } }))) {
      throw new DomainError('Bu irsaliye için beklenen teslimat zaten var', 'DUPLICATE_WAYBILL', 409);
    }
    const shipmentNo = await this.nextNo(tx, ctx.tenantId);
    const r = await tx.expectedDelivery.create({
      data: {
        tenantId: ctx.tenantId,
        businessId: d.businessId,
        branchId: d.branchId,
        warehouseId: d.warehouseId ?? null,
        counterpartyId: d.counterpartyId ?? null,
        senderName: d.counterpartyId ? null : senderName,
        waybillNo: d.waybillNo || shipmentNo,
        waybillDate: dateOf(d.waybillDate || d.expectedDate),
        expectedDate: dateOf(d.expectedDate),
        shipmentNo,
        source: ext?.source ?? 'FINANS',
        externalRef: ext?.externalRef ?? null,
        stockOwner,
        createdById: ctx.userId,
      },
    });
    await tx.expectedDeliveryLine.createMany({ data: d.lines.map((l, i) => ({ tenantId: ctx.tenantId, deliveryId: r.id, lineNo: i + 1, itemId: l.itemId ?? null, name: l.name, unit: l.unit ?? null, expectedQty: l.quantity })) });
    await this.event(tx, ctx, r.id, 'CREATED', { actorUserId: ctx.userId, actorName: ext ? 'Holy Cup Master' : null });
    let taskId: string | null = null;
    const st = await tx.branchSetting.findFirst({ where: { branchId: d.branchId }, select: { tasksEnabled: true } });
    if (st?.tasksEnabled) {
      const resp = await tx.employeeResponsibility.findFirst({ where: { branchId: d.branchId, kind: 'GOODS_RECEIPT', endedAt: null }, orderBy: { createdAt: 'asc' } });
      const t = await tx.staffTask.create({ data: { tenantId: ctx.tenantId, branchId: d.branchId, employeeId: resp?.employeeId ?? null, responsibilityId: resp?.id ?? null, date: dateOf(d.expectedDate), title: `${cpName ?? senderName} teslimatını teslim al (${shipmentNo})`.slice(0, 200), linkType: 'DELIVERY', linkId: r.id, createdById: ctx.userId } });
      taskId = t.id;
    }
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'expected_delivery.create', entity: 'expected_delivery', entityId: r.id, data: { branchId: d.branchId, lines: d.lines.length, taskId, shipmentNo, stockOwner, source: ext?.source ?? 'FINANS' } } });
    return { id: r.id, shipmentNo, taskId, stockOwner };
  }

  /**
   * Holy Cup Master (veya başka depo sistemi) sevkiyatı: (kaynak, dış kimlik) bir kez kaydedilir; aynı kimlik tekrar
   * gelirse mevcut sevkiyat döner, içerik farklıysa reddedilir. Stok sahibi her zaman EXTERNAL'dır (çift stok yok).
   */
  async importExternal(tx: Tx, ctx: AuthContext, externalRef: string, d: Parameters<ShipmentService['create']>[2]) {
    const prev = await tx.expectedDelivery.findFirst({ where: { source: 'HOLY_CUP_MASTER', externalRef } });
    if (prev) {
      const lines = await tx.expectedDeliveryLine.findMany({ where: { deliveryId: prev.id }, orderBy: { lineNo: 'asc' } });
      const same = prev.branchId === d.branchId && lines.length === d.lines.length && lines.every((l, i) => l.name === d.lines[i].name && l.expectedQty.eq(new Decimal(d.lines[i].quantity)));
      if (!same) throw new DomainError('Bu dış kimlikle farklı içerikte sevkiyat zaten kayıtlı. Değişiklik için kaynak sistemde yeni sevkiyat açın.', 'EXTERNAL_CONFLICT', 409);
      return { id: prev.id, shipmentNo: prev.shipmentNo, repeat: true, stockOwner: prev.stockOwner };
    }
    const r = await this.create(tx, ctx, { ...d, counterpartyId: null }, { source: 'HOLY_CUP_MASTER', externalRef });
    return { ...r, repeat: false };
  }

  async cancel(tx: Tx, ctx: AuthContext, id: string) {
    const d = await tx.expectedDelivery.findUnique({ where: { id } });
    if (!d) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
    if (d.status === 'RECEIVED' || d.status === 'PARTIAL') throw new DomainError('Teslim alınan teslimat iptal edilmez; mal kabulünü iptal edin', 'DELIVERY_RECEIVED', 409);
    if (d.status === 'CANCELLED') return { ok: true, already: true };
    if (d.status === 'REJECTED') throw new DomainError('Reddedilen teslimat zaten kapandı', 'DELIVERY_CLOSED', 409);
    await tx.expectedDelivery.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    await tx.staffTask.updateMany({ where: { linkType: 'DELIVERY', linkId: id, status: { not: 'DONE' } }, data: { status: 'CANCELLED' } });
    await this.event(tx, ctx, id, 'CANCELLED', { actorUserId: ctx.userId });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'expected_delivery.cancel', entity: 'expected_delivery', entityId: id } });
    return { ok: true };
  }

  /** İsteğe bağlı aşama: hazırlayan, depodan çıkaran, taşıyan; fark incelemesi sonucu */
  async addStage(tx: Tx, ctx: AuthContext, id: string, d: { stage: 'PREPARED' | 'DISPATCHED' | 'CARRIED'; actorName: string; note?: string | null }) {
    const r = await tx.expectedDelivery.findUnique({ where: { id } });
    if (!r || !inScope(ctx.scope, r.businessId, r.branchId)) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
    if (!OPEN.includes(r.status)) throw new DomainError('Kapanmış teslimata aşama eklenmez', 'DELIVERY_CLOSED', 409);
    await this.event(tx, ctx, id, d.stage, { actorName: d.actorName, note: d.note ?? null });
    return { ok: true };
  }

  // ------------------------------------------------------------ görünümler

  private async names(tx: Tx, rows: { counterpartyId: string | null; branchId: string; senderName: string | null }[]) {
    const cps = new Map((await tx.counterparty.findMany({ where: { id: { in: rows.map((r) => r.counterpartyId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    const brs = new Map((await tx.branch.findMany({ where: { id: { in: rows.map((r) => r.branchId) } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
    return { sender: (r: { counterpartyId: string | null; senderName: string | null }) => (r.counterpartyId ? (cps.get(r.counterpartyId) ?? '—') : (r.senderName ?? '—')), branch: (id: string) => brs.get(id) ?? '—' };
  }

  private lineView(l: { id: string; name: string; unit: string | null; expectedQty: Decimal; receivedQty: Decimal | null; damagedQty: Decimal; excessQty: Decimal }) {
    const received = l.receivedQty ?? new Decimal(0);
    const remaining = Decimal.max(l.expectedQty.minus(received), 0);
    return { id: l.id, name: l.name, unit: l.unit, expected: l.expectedQty.toFixed(3), received: l.receivedQty?.toFixed(3) ?? null, remaining: remaining.toFixed(3), damaged: l.damagedQty.toFixed(3), excess: l.excessQty.toFixed(3) };
  }

  /** Merkez listesi (kapsam içinde) */
  async centerList(tx: Tx, ctx: AuthContext) {
    const rows = (await tx.expectedDelivery.findMany({ orderBy: [{ expectedDate: 'desc' }, { shipmentNo: 'desc' }], take: 200 })).filter((r) => inScope(ctx.scope, r.businessId, r.branchId));
    const n = await this.names(tx, rows);
    const lines = await tx.expectedDeliveryLine.findMany({ where: { deliveryId: { in: rows.map((r) => r.id) } }, orderBy: { lineNo: 'asc' } });
    return rows.map((r) => ({
      id: r.id,
      shipmentNo: r.shipmentNo,
      status: r.status,
      statusLabel: core.DELIVERY_STATUS_LABEL[r.status] ?? r.status,
      supplier: n.sender(r),
      senderKind: r.counterpartyId ? 'SUPPLIER' : 'WAREHOUSE',
      source: r.source,
      stockOwner: r.stockOwner,
      branchName: n.branch(r.branchId),
      waybillNo: r.waybillNo,
      expectedDate: fmtDate(r.expectedDate),
      receiptId: r.receiptId,
      lines: lines.filter((l) => l.deliveryId === r.id).map((l) => this.lineView(l)),
    }));
  }

  /** Geçmiş: aşamalar, teslim alma işlemleri (yöntem, kişi, miktar, fark) ve inceleme sonucu */
  async history(tx: Tx, id: string) {
    const events = await tx.deliveryEvent.findMany({ where: { deliveryId: id }, orderBy: { at: 'asc' } });
    const receipts = await tx.deliveryReceipt.findMany({ where: { deliveryId: id }, orderBy: { seq: 'asc' } });
    const rlines = await tx.deliveryReceiptLine.findMany({ where: { receiptId: { in: receipts.map((r) => r.id) } } });
    const users = new Map((await tx.user.findMany({ where: { id: { in: [...new Set([...receipts.map((r) => r.receivedByUserId), ...events.map((e) => e.actorUserId).filter((x): x is string => !!x)])] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const reviews = new Map((await tx.reviewItem.findMany({ where: { id: { in: receipts.map((r) => r.reviewItemId).filter((x): x is string => !!x) } }, select: { id: true, status: true, resolution: true } })).map((r) => [r.id, r]));
    const goods = new Map((await tx.goodsReceipt.findMany({ where: { id: { in: receipts.map((r) => r.goodsReceiptId).filter((x): x is string => !!x) } }, select: { id: true, cancelledAt: true } })).map((g) => [g.id, !!g.cancelledAt]));
    const lineNames = new Map((await tx.expectedDeliveryLine.findMany({ where: { deliveryId: id }, select: { id: true, name: true } })).map((l) => [l.id, l.name]));
    return {
      events: events.map((e) => ({ stage: e.stage, label: core.DELIVERY_STAGE_LABEL[e.stage] ?? e.stage, actor: e.actorName ?? (e.actorUserId ? (users.get(e.actorUserId) ?? null) : null), note: e.note, at: e.at.toISOString() })),
      receipts: receipts.map((r) => {
        const rv = r.reviewItemId ? reviews.get(r.reviewItemId) : null;
        return {
          id: r.id,
          seq: r.seq,
          outcome: r.outcome,
          outcomeLabel: core.RECEIPT_OUTCOME_LABEL[r.outcome as core.ReceiptOutcome] ?? r.outcome,
          method: r.method,
          methodLabel: core.RECEIPT_METHOD_LABEL[r.method] ?? r.method,
          receivedBy: users.get(r.receivedByUserId) ?? '—',
          at: r.at.toISOString(),
          note: r.note,
          hasPhoto: !!r.documentId,
          goodsReceiptId: r.goodsReceiptId,
          goodsReceiptCancelled: r.goodsReceiptId ? goods.get(r.goodsReceiptId) === true : false,
          review: rv ? { status: rv.status, statusLabel: rv.status === 'OPEN' ? 'İncelemede' : 'İncelendi', resolution: rv.resolution } : null,
          lines: rlines.filter((l) => l.receiptId === r.id).map((l) => ({ name: lineNames.get(l.lineId) ?? '—', accepted: l.acceptedQty.toFixed(3), damaged: l.damagedQty.toFixed(3), excess: l.excessQty.toFixed(3), missing: l.missingQty.toFixed(3) })),
        };
      }),
    };
  }

  async centerDetail(tx: Tx, ctx: AuthContext, id: string) {
    const r = await tx.expectedDelivery.findUnique({ where: { id } });
    if (!r || !inScope(ctx.scope, r.businessId, r.branchId)) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
    const n = await this.names(tx, [r]);
    const lines = await tx.expectedDeliveryLine.findMany({ where: { deliveryId: id }, orderBy: { lineNo: 'asc' } });
    return { ...this.publicView(r, n, lines), qr: this.qrText(ctx.tenantId, id), source: r.source, externalRef: r.externalRef, stockOwner: r.stockOwner, ...(await this.history(tx, id)) };
  }

  private publicView(r: { id: string; shipmentNo: string; status: string; counterpartyId: string | null; senderName: string | null; branchId: string; waybillNo: string; expectedDate: Date }, n: { sender: (x: { counterpartyId: string | null; senderName: string | null }) => string; branch: (id: string) => string }, lines: Parameters<ShipmentService['lineView']>[0][]) {
    // Fiyat ve cari bakiyesi bu yanıtta yoktur (ayrı yetki)
    return {
      id: r.id,
      shipmentNo: r.shipmentNo,
      status: r.status,
      statusLabel: core.DELIVERY_STATUS_LABEL[r.status] ?? r.status,
      sender: n.sender(r),
      senderKind: r.counterpartyId ? 'SUPPLIER' : 'WAREHOUSE',
      branchName: n.branch(r.branchId),
      waybillNo: r.waybillNo,
      expectedDate: fmtDate(r.expectedDate),
      canReceive: OPEN.includes(r.status),
      lines: lines.map((l) => this.lineView(l)),
    };
  }

  /** Şube görünümü (QR ile açılan ekran): yalnız aynı şubedeki sevkiyat; başka şubeninki "bulunamadı" */
  async branchView(tx: Tx, branchId: string, id: string) {
    const r = await tx.expectedDelivery.findUnique({ where: { id } });
    if (!r || r.branchId !== branchId) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
    const n = await this.names(tx, [r]);
    const lines = await tx.expectedDeliveryLine.findMany({ where: { deliveryId: id }, orderBy: { lineNo: 'asc' } });
    return this.publicView(r, n, lines);
  }

  async branchOpen(tx: Tx, branchId: string) {
    const rows = await tx.expectedDelivery.findMany({ where: { branchId, status: { in: OPEN } }, orderBy: [{ expectedDate: 'asc' }, { shipmentNo: 'asc' }] });
    const n = await this.names(tx, rows);
    const counts = await tx.expectedDeliveryLine.groupBy({ by: ['deliveryId'], where: { deliveryId: { in: rows.map((r) => r.id) } }, _count: { _all: true } });
    return rows.map((r) => ({ id: r.id, shipmentNo: r.shipmentNo, status: r.status, statusLabel: core.DELIVERY_STATUS_LABEL[r.status] ?? r.status, supplier: n.sender(r), waybillNo: r.waybillNo, expectedDate: fmtDate(r.expectedDate), lines: counts.find((c) => c.deliveryId === r.id)?._count._all ?? 0 }));
  }

  /** Personel: kendi şubesindeki açık teslimatlar (yalnız teslim alma yetkisi varsa) */
  async staffDeliveries(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null }) {
    if (!e.branchId || !(await this.receiverRight(tx, ctx.userId, e.id, e.branchId))) return { allowed: false, deliveries: [] as Awaited<ReturnType<ShipmentService['branchOpen']>> };
    return { allowed: true, deliveries: await this.branchOpen(tx, e.branchId) };
  }

  /** Personel: teslimat ayrıntısı (yetki yoksa veya başka şubeyse "bulunamadı") */
  async staffDetail(tx: Tx, ctx: AuthContext, e: { id: string; branchId: string | null }, id: string) {
    if (!e.branchId || !(await this.receiverRight(tx, ctx.userId, e.id, e.branchId))) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
    return this.branchView(tx, e.branchId, id);
  }

  // ------------------------------------------------------------ teslim alma yetkisi ve doğrulama

  /** Teslim alma yetkisi: şubenin mal kabulü sorumlusu veya o şubenin yöneticisi */
  async receiverRight(tx: Tx, userId: string, employeeId: string | null, branchId: string) {
    if (employeeId && (await tx.employeeResponsibility.count({ where: { employeeId, branchId, kind: 'GOODS_RECEIPT', endedAt: null } })) > 0) return true;
    const u = await tx.user.findUnique({ where: { id: userId }, select: { role: true, status: true, permissions: true } });
    if (!u || u.role !== 'BRANCH_STAFF' || u.status !== 'ACTIVE' || !(u.permissions as string[]).includes('branch_manager')) return false;
    const e = employeeId ? await tx.employee.findUnique({ where: { id: employeeId }, select: { branchId: true } }) : null;
    return e?.branchId === branchId;
  }

  /** Kimlik kartı görünümü: ad, görev, şube ve teslim alma yetkisi (yalnız doğrulamadan sonra) */
  async identity(tx: Tx, employeeId: string, userId: string, branchId: string) {
    const e = await tx.employee.findUnique({ where: { id: employeeId }, select: { fullName: true, title: true, jobRoleId: true, branchId: true } });
    const jr = e?.jobRoleId ? await tx.jobRole.findUnique({ where: { id: e.jobRoleId }, select: { name: true } }) : null;
    const b = e?.branchId ? await tx.branch.findUnique({ where: { id: e.branchId }, select: { name: true } }) : null;
    const canReceive = !!e && e.branchId === branchId && (await this.receiverRight(tx, userId, employeeId, branchId));
    return { name: e?.fullName ?? '—', title: jr?.name ?? e?.title ?? '', branchName: b?.name ?? '—', sameBranch: e?.branchId === branchId, canReceive };
  }

  issue(v: Omit<Verification, 'id' | 'until'>) {
    const now = Date.now();
    if (this.verifs.size > 2000) for (const [k, x] of this.verifs) if (x.until < now) this.verifs.delete(k);
    const id = randomUUID();
    this.verifs.set(id, { ...v, id, until: now + VERIFY_TTL_MS });
    return { verificationId: id, expiresAt: new Date(now + VERIFY_TTL_MS).toISOString() };
  }

  /** Doğrulamayı okur (tüketmez). Süresi dolmuş, başka cihaz veya müşteri → reddedilir. */
  peek(id: string, tenantId: string, deviceId: string | null) {
    const v = this.verifs.get(id);
    if (!v || v.until < Date.now() || v.tenantId !== tenantId || v.deviceId !== deviceId) throw new DomainError('Teslim alan doğrulaması geçersiz veya süresi doldu. Kartı yeniden okutun.', 'VERIFY_EXPIRED', 409);
    return v;
  }

  consume(id: string) {
    this.verifs.delete(id);
  }

  /** Bu işlem anahtarıyla daha önce kaydedilmiş teslim alma (tekrar gönderim) */
  async repeatOf(tx: Tx, key: string) {
    const r = await tx.deliveryReceipt.findFirst({ where: { idempotencyKey: key } });
    if (!r) return null;
    const d = await tx.expectedDelivery.findUniqueOrThrow({ where: { id: r.deliveryId }, select: { status: true } });
    return { ok: true, repeat: true, receiptId: r.id, goodsReceiptId: r.goodsReceiptId, status: d.status, statusLabel: core.DELIVERY_STATUS_LABEL[d.status] ?? d.status, differences: !!r.reviewItemId };
  }

  // ------------------------------------------------------------ teslim alma

  /**
   * Teslim alma işlemi. Satır kilidi + durum kontrolü + işlem anahtarı ile bir kez yürür. Fark varsa incelemeye düşer.
   * `rctx` teslim alan kişinin bağlamıdır (merkezde merkez kullanıcısı, şubede şube kapsamı).
   */
  async receive(
    tx: Tx,
    rctx: AuthContext,
    v: { method: ReceiveMethod; userId: string; employeeId: string | null; name: string; branchId: string | null; deviceId: string | null; operatorUserId: string },
    deliveryId: string,
    d: ReceiveInput,
    photo?: { buffer: Buffer; originalname: string; size: number },
  ) {
    const rep = await this.repeatOf(tx, d.idempotencyKey);
    if (rep) return rep;
    await tx.$queryRaw`SELECT id FROM expected_delivery WHERE id = ${deliveryId}::uuid FOR UPDATE`;
    const del = await tx.expectedDelivery.findUnique({ where: { id: deliveryId } });
    if (!del || (v.branchId && del.branchId !== v.branchId) || (!v.branchId && !inScope(rctx.scope, del.businessId, del.branchId))) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
    const again = await this.repeatOf(tx, d.idempotencyKey);
    if (again) return again;
    if (del.status === 'CANCELLED') throw new DomainError('Teslimat iptal edildi', 'DELIVERY_CANCELLED', 409);
    if (!OPEN.includes(del.status)) throw new DomainError('Bu teslimat zaten kapandı', 'DELIVERY_CLOSED', 409);
    const lines = await tx.expectedDeliveryLine.findMany({ where: { deliveryId }, orderBy: { lineNo: 'asc' } });
    let plan: core.ReceiptPlan;
    try {
      plan = core.planDeliveryReceipt(
        lines.map((l) => ({ lineId: l.id, name: l.name, expected: l.expectedQty.toFixed(3), accepted: (l.receivedQty ?? new Decimal(0)).toFixed(3) })),
        d.outcome,
        d.lines,
      );
    } catch (e) {
      throw new DomainError((e as Error).message, 'RECEIPT_INVALID');
    }
    for (const l of plan.lines) {
      const x = lines.find((y) => y.id === l.lineId)!;
      if (new Decimal(l.accepted).plus(l.excess).plus(l.damaged).gt(x.expectedQty.mul(10))) throw new DomainError(`${x.name}: miktar beklenenin çok üzerinde, kontrol edin`, 'QTY_UNLIKELY');
    }
    if (d.outcome === 'WITH_DIFF' && plan.lines.every((l) => new Decimal(l.accepted).isZero())) throw new DomainError('Hiç ürün kabul edilmediyse "Teslimatı reddet"i seçin', 'NOTHING_RECEIVED');
    if (d.outcome === 'REJECTED' && !d.note?.trim()) throw new DomainError('Ret nedenini açıklamaya yazın', 'NOTE_REQUIRED');
    const seq = (await tx.deliveryReceipt.count({ where: { deliveryId } })) + 1;
    const b = await tx.branch.findUnique({ where: { id: del.branchId }, select: { name: true } });
    const acceptedLines = plan.lines.filter((l) => new Decimal(l.accepted).gt(0));
    let goodsReceiptId: string | null = null;
    if (del.stockOwner === 'FINANS' && acceptedLines.length) {
      const today = core.todayInTz(this.config.APP_TIMEZONE);
      const g = await createGoodsReceipt(
        tx,
        { ...rctx, role: 'FINANCE_STAFF', permissions: ['informal_cash'], scope: { all: false, businessIds: [], branchIds: [del.branchId] } },
        {
          businessId: del.businessId,
          branchId: del.branchId,
          warehouseId: del.warehouseId,
          counterpartyId: del.counterpartyId!,
          waybillNo: seq > 1 ? `${del.waybillNo}-K${seq}` : del.waybillNo,
          waybillDate: fmtDate(del.waybillDate)!,
          receivedDate: today,
          note: `${del.shipmentNo} teslim alma ${seq}`,
          lines: acceptedLines.map((l) => {
            const x = lines.find((y) => y.id === l.lineId)!;
            return { name: x.name, unit: x.unit, quantity: l.accepted, itemId: x.itemId ?? undefined };
          }),
        },
        'MANUAL',
        null,
      );
      goodsReceiptId = g.id;
    }
    let documentId: string | null = null;
    if (photo) {
      const doc = await storeBranchDocument(tx, { tenantId: rctx.tenantId, userId: v.operatorUserId, businessId: del.businessId, branchId: del.branchId, userType: 'DIGER', note: `${del.shipmentNo} teslimat fotoğrafı`, ocrEnabled: false }, photo);
      documentId = doc.id;
    }
    let reviewItemId: string | null = null;
    if (plan.hasDiff) {
      const ri = await tx.reviewItem.create({ data: { tenantId: rctx.tenantId, businessId: del.businessId, branchId: del.branchId, kind: 'DELIVERY_DIFF', title: `${b?.name ?? 'Şube'}: ${del.shipmentNo} teslimatında fark (${plan.diffText})`.slice(0, 300), refType: 'expected_delivery', refId: deliveryId } });
      reviewItemId = ri.id;
    }
    const rec = await tx.deliveryReceipt.create({
      data: {
        tenantId: rctx.tenantId,
        deliveryId,
        seq,
        outcome: d.outcome,
        method: v.method,
        receivedByUserId: v.userId,
        receivedByEmployeeId: v.employeeId,
        operatorUserId: v.operatorUserId,
        deviceId: v.deviceId,
        goodsReceiptId,
        reviewItemId,
        documentId,
        note: d.note?.trim() || null,
        idempotencyKey: d.idempotencyKey,
      },
    });
    await tx.deliveryReceiptLine.createMany({ data: plan.lines.map((l) => ({ tenantId: rctx.tenantId, receiptId: rec.id, lineId: l.lineId, acceptedQty: l.accepted, damagedQty: l.damaged, excessQty: l.excess, missingQty: l.missing })) });
    for (const l of plan.lines) {
      const x = lines.find((y) => y.id === l.lineId)!;
      await tx.expectedDeliveryLine.update({ where: { id: x.id }, data: { receivedQty: (x.receivedQty ?? new Decimal(0)).plus(l.accepted).toFixed(3), damagedQty: x.damagedQty.plus(l.damaged).toFixed(3), excessQty: x.excessQty.plus(l.excess).toFixed(3) } });
    }
    const now = new Date();
    await tx.expectedDelivery.update({
      where: { id: deliveryId },
      data: {
        status: plan.status,
        receivedAt: plan.status === 'RECEIVED' ? now : null,
        receivedById: plan.status === 'RECEIVED' ? v.userId : null,
        rejectedAt: plan.status === 'REJECTED' ? now : null,
        receiptId: goodsReceiptId ?? del.receiptId,
      },
    });
    await this.event(tx, { tenantId: rctx.tenantId, userId: v.operatorUserId }, deliveryId, plan.status === 'PARTIAL' ? 'PARTIAL' : plan.status === 'REJECTED' ? 'REJECTED' : 'RECEIVED', { actorUserId: v.userId, actorName: v.name, note: plan.diffText || null });
    if (plan.status !== 'PARTIAL') {
      await tx.staffTask.updateMany({ where: { linkType: 'DELIVERY', linkId: deliveryId, status: { in: ['OPEN', 'PROBLEM'] } }, data: { status: 'DONE', doneAt: now, doneById: v.userId, note: plan.hasDiff ? 'Teslimatta fark var; incelemeye gönderildi' : null } });
    }
    await tx.auditLog.create({ data: { tenantId: rctx.tenantId, userId: v.operatorUserId, action: 'expected_delivery.receive', entity: 'expected_delivery', entityId: deliveryId, data: { receiptId: rec.id, goodsReceiptId, outcome: d.outcome, method: v.method, receivedBy: v.userId, deviceId: v.deviceId, differences: plan.hasDiff } } });
    return { ok: true, repeat: false, receiptId: rec.id, goodsReceiptId, status: plan.status, statusLabel: core.DELIVERY_STATUS_LABEL[plan.status], differences: plan.hasDiff, diffText: plan.diffText };
  }
}
