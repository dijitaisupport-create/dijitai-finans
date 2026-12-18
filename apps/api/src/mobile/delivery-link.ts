import Decimal from 'decimal.js';
import { Tx } from '../common/prisma.service';
import type { AuthContext } from '../auth/context';

/**
 * Bağlı mal kabulü iptal edilirse sevkiyat yeniden açılır: o teslim alma işleminin kabul ettiği miktar düşülür, başka
 * kabul kalmadıysa "Bekleniyor", kaldıysa "Kısmi teslim" olur; bağlı görev yeniden açılır. Stok, mal kabulü iptalinin
 * kendi ters hareketiyle geri alınır (burada ikinci stok hareketi yok). Teslim alma kaydı silinmez (geçmiş korunur).
 */
export async function reopenDeliveryForReceipt(tx: Tx, ctx: AuthContext, receiptId: string) {
  const dr = await tx.deliveryReceipt.findFirst({ where: { goodsReceiptId: receiptId } });
  const d = dr ? await tx.expectedDelivery.findUnique({ where: { id: dr.deliveryId } }) : await tx.expectedDelivery.findFirst({ where: { receiptId } });
  if (!d) return false;
  await tx.$queryRaw`SELECT id FROM expected_delivery WHERE id = ${d.id}::uuid FOR UPDATE`;
  let anyLeft = false;
  if (dr) {
    const rl = await tx.deliveryReceiptLine.findMany({ where: { receiptId: dr.id } });
    const lines = await tx.expectedDeliveryLine.findMany({ where: { deliveryId: d.id } });
    for (const l of lines) {
      const x = rl.find((y) => y.lineId === l.id);
      const left = Decimal.max((l.receivedQty ?? new Decimal(0)).minus(x?.acceptedQty ?? 0), 0);
      if (left.gt(0)) anyLeft = true;
      await tx.expectedDeliveryLine.update({ where: { id: l.id }, data: { receivedQty: left.gt(0) ? left.toFixed(3) : null, damagedQty: Decimal.max(l.damagedQty.minus(x?.damagedQty ?? 0), 0).toFixed(3), excessQty: Decimal.max(l.excessQty.minus(x?.excessQty ?? 0), 0).toFixed(3) } });
    }
  } else {
    await tx.expectedDeliveryLine.updateMany({ where: { deliveryId: d.id }, data: { receivedQty: null } });
  }
  const other = dr ? await tx.deliveryReceipt.findFirst({ where: { deliveryId: d.id, id: { not: dr.id }, goodsReceiptId: { not: null } }, orderBy: { seq: 'desc' } }) : null;
  await tx.expectedDelivery.update({ where: { id: d.id }, data: { status: anyLeft ? 'PARTIAL' : 'EXPECTED', receiptId: anyLeft ? (other?.goodsReceiptId ?? null) : null, receivedAt: null, receivedById: null, rejectedAt: null } });
  await tx.staffTask.updateMany({ where: { linkType: 'DELIVERY', linkId: d.id, status: { in: ['DONE', 'PROBLEM'] } }, data: { status: 'OPEN', doneAt: null, doneById: null } });
  await tx.deliveryEvent.create({ data: { tenantId: ctx.tenantId, deliveryId: d.id, stage: 'REOPENED', actorUserId: ctx.userId, note: 'Bağlı mal kabulü iptal edildi', createdById: ctx.userId } });
  await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'expected_delivery.reopen', entity: 'expected_delivery', entityId: d.id, data: { receiptId } } });
  return true;
}
