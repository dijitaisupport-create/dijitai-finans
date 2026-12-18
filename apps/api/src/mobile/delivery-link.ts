import { Tx } from '../common/prisma.service';
import type { AuthContext } from '../auth/context';

/**
 * Ara paket 09.29: bağlı mal kabulü iptal edilirse beklenen teslimat yeniden "bekleniyor" olur ve bağlı görev açılır.
 * Stok, mal kabulü iptalinin kendi ters hareketiyle geri alınır (burada ikinci stok hareketi yok).
 */
export async function reopenDeliveryForReceipt(tx: Tx, ctx: AuthContext, receiptId: string) {
  const d = await tx.expectedDelivery.findFirst({ where: { receiptId } });
  if (!d) return false;
  await tx.expectedDelivery.update({ where: { id: d.id }, data: { status: 'EXPECTED', receiptId: null, receivedAt: null, receivedById: null } });
  await tx.expectedDeliveryLine.updateMany({ where: { deliveryId: d.id }, data: { receivedQty: null } });
  await tx.staffTask.updateMany({ where: { linkType: 'DELIVERY', linkId: d.id, status: { in: ['DONE', 'PROBLEM'] } }, data: { status: 'OPEN', doneAt: null, doneById: null } });
  await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'expected_delivery.reopen', entity: 'expected_delivery', entityId: d.id, data: { receiptId } } });
  return true;
}
