import type { Tone } from '@/components/ui';

export type ReceiptStatus = 'AWAITING_INVOICE' | 'PARTIALLY_INVOICED' | 'INVOICED' | 'RETURNED' | 'CANCELLED';
export const RECEIPT_STATUS: Record<ReceiptStatus, { tone: Tone; label: string }> = {
  AWAITING_INVOICE: { tone: 'warning', label: 'Fatura bekleniyor' },
  PARTIALLY_INVOICED: { tone: 'warning', label: 'Kısmen faturalandı' },
  INVOICED: { tone: 'good', label: 'Faturalandı' },
  RETURNED: { tone: 'neutral', label: 'İade edildi' },
  CANCELLED: { tone: 'neutral', label: 'İptal edildi' },
};
