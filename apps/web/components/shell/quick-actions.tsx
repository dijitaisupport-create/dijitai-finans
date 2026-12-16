'use client';
import Link from 'next/link';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Dialog } from '@/components/ui';

/**
 * Mobil tek "+ İşlem" menüsü. Her işlem tek bir ekrana gider: aynı kaydı iki farklı yerden girme yolu açmaz.
 * Kasa günü (hasılat + masraf + sayım) Günlük kasa girişinde, tek satırlık kayıtlar Hareket kaydet'te,
 * masraf kartı ödemesi Ödenecekler'de, faturalar e-Fatura'da girilir.
 */
const ACTIONS: { href: string; label: string; hint: string; permission?: string }[] = [
  { href: '/kasa-defteri/gunluk', label: 'Günlük kasa girişi', hint: 'Günün hasılatı, kasadan ödenen masraflar ve gün sonu sayımı tek formda' },
  { href: '/hareketler/yeni?type=CASH_SALE', label: 'Satış kaydet', hint: 'Nakit veya havale satış; kartlı satış için türü değiştirin' },
  { href: '/hareketler/yeni?type=EXPENSE_PAID', label: 'Gider kaydet', hint: 'Peşin ödenen tek gider' },
  { href: '/odenecekler', label: 'Fatura veya masraf öde', hint: 'Masraf kartı ve vadeli fatura ödemeleri; kalan tutar otomatik gelir' },
  { href: '/hareketler/yeni?type=COLLECTION', label: 'Tahsilat kaydet', hint: 'Açık alacağı kapatır, kısmi tahsilat olur' },
  { href: '/transferler', label: 'Para transferi', hint: 'Kasa ve banka arasında; gelir veya gider oluşturmaz' },
  { href: '/e-fatura', label: 'e-Fatura yükle', hint: 'Gelen fatura dosyası; fiyat ve tutar kontrolü yapılır' },
];

export function QuickActions({ permissions }: { permissions: string[] }) {
  const [open, setOpen] = useState(false);
  const items = ACTIONS.filter((a) => !a.permission || permissions.includes(a.permission));
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} aria-haspopup="dialog" variant="primary">
        <span aria-hidden>+</span> İşlem
      </Button>
      {open
        ? createPortal(
            <Dialog open onClose={() => setOpen(false)} title="Ne kaydetmek istiyorsunuz?">
              <ul className="dj-quick-list">
                {items.map((a) => (
                  <li key={a.href}>
                    <Link href={a.href} onClick={() => setOpen(false)}>
                      <strong>{a.label}</strong>
                      <span>{a.hint}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Dialog>,
            document.body,
          )
        : null}
    </>
  );
}
