'use client';
import { useRef } from 'react';
import { Button } from '@/components/ui';

/**
 * Belge seçimi: "Fotoğraf çek" kamerayı açar; "Galeriden veya PDF seç" telefondaki fotoğrafları ve PDF'i açar.
 * Kamera izni reddedilirse veya kamera yoksa ikinci düğme her zaman çalışır. Seçilen dosya cihazda saklanmaz.
 */
export function DocPicker({ onPick, busy, cameraLabel = 'Fotoğraf çek', galleryLabel = 'Galeriden veya PDF seç', compact, pdf = true }: { onPick: (f: File) => void; busy?: boolean; cameraLabel?: string; galleryLabel?: string; compact?: boolean; pdf?: boolean }) {
  const cam = useRef<HTMLInputElement>(null);
  const gal = useRef<HTMLInputElement>(null);
  const pick = (input: HTMLInputElement | null) => {
    const f = input?.files?.[0];
    if (input) input.value = '';
    if (f) onPick(f);
  };
  return (
    <div className="dj-doc-pick" data-compact={compact ? 'true' : undefined}>
      <input ref={cam} className="sr-only" type="file" accept="image/*" capture="environment" tabIndex={-1} aria-hidden onChange={(e) => pick(e.currentTarget)} />
      <input ref={gal} className="sr-only" type="file" accept={pdf ? 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf' : 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif'} tabIndex={-1} aria-hidden onChange={(e) => pick(e.currentTarget)} />
      <Button variant="primary" size={compact ? 'sm' : 'md'} busy={busy} onClick={() => cam.current?.click()}>{cameraLabel}</Button>
      <Button size={compact ? 'sm' : 'md'} disabled={busy} onClick={() => gal.current?.click()}>{galleryLabel}</Button>
    </div>
  );
}
