/**
 * Paket 09.30: Dijitai Pass kart görünümü yardımcıları (saf fonksiyonlar).
 * Kartın ön yüzü: işletme logosu ve renkleri. Arka yüz: Dijitai Pass kurumsal tasarımı ve NFC simgesi.
 * Fiziksel NFC kartın üzerinde seri numarası, QR, ad, görev, şube veya fotoğraf YOKTUR.
 */
export const PASS_LOGO_MAX_BYTES = 256 * 1024;

/** Logo içerik türü dosyanın ilk baytlarından belirlenir (uzantıya güvenilmez). SVG kabul edilmez. */
export function logoImageType(b: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

function lum(hex: string) {
  const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}

/** WCAG kontrast oranı (#RRGGBB) */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Zemin rengine göre okunur yazı rengi önerisi (beyaz veya koyu) */
export function suggestTextColor(bg: string): '#FFFFFF' | '#111827' {
  return contrastRatio(bg, '#FFFFFF') >= contrastRatio(bg, '#111827') ? '#FFFFFF' : '#111827';
}
