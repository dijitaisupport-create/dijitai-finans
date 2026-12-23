import * as core from '@dijitai-finans/core';
import type { AuthContext } from '../auth/context';
import type { Tx } from './prisma.service';
import { DomainError } from './errors';

/**
 * Sistem zinciri F10 — tutar bazlı onay limiti. Kullanıcının limiti yoksa (NULL) sınırsızdır; bugünkü davranış korunur.
 * Limit varsa ve tutar (mutlak değer) limiti aşıyorsa işlem reddedilir, kayıt bekleyen durumunda kalır.
 * Limit, kullanıcı kaydından her çağrıda okunur: değiştiğinde eski oturumda da hemen geçerlidir.
 */
export async function approvalLimitOf(tx: Tx, ctx: AuthContext): Promise<core.Decimal | null> {
  const u = await tx.user.findUnique({ where: { id: ctx.userId }, select: { approvalLimit: true } });
  return u?.approvalLimit == null ? null : new core.Decimal(u.approvalLimit.toString());
}

export async function assertApprovalLimit(tx: Tx, ctx: AuthContext, amount: string | number | core.Decimal, what: string) {
  const limit = await approvalLimitOf(tx, ctx);
  if (limit == null) return;
  const amt = new core.Decimal(amount).abs();
  if (amt.lte(limit)) return;
  const fmt = (d: core.Decimal) => d.toNumber().toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  throw new DomainError(
    `${what} ${fmt(amt)} TL; onay limitiniz ${fmt(limit)} TL. İşlem bekliyor, daha yüksek limitli bir onaylayıcı kesinleştirmeli.`,
    'APPROVAL_LIMIT', 403, { amount: amt.toFixed(2), limit: limit.toFixed(2) },
  );
}
