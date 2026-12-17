/**
 * Paket 09.4: okuma girdisi türleri. Yalnız okuma alt sürecinde kullanılır (API süreci PDF/HEIC çözmez).
 * - JPEG, PNG, WEBP: doğrudan
 * - HEIC/HEIF (iPhone): JPEG'e dönüştürülür (orijinal belge değişmez)
 * - PDF: önce metin katmanı okunur (metin içeren PDF'te OCR yapılmaz); metin yoksa sayfalar görüntüye çevrilip okunur
 */
export type InputKind = 'image' | 'heic' | 'pdf' | 'unknown';

export function detectInput(b: Buffer): InputKind {
  if (b.length > 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (b.length > 12 && b.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = b.subarray(8, 12).toString('latin1');
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'heic';
  }
  if (b[0] === 0xff && b[1] === 0xd8) return 'image';
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'image';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image';
  return 'unknown';
}

export async function heicToJpeg(b: Buffer): Promise<Buffer> {
  // heic-convert: libheif (wasm); yerel kütüphane gerektirmez
  // @ts-expect-error: paketin tip tanımı yok
  const convert = (await import('heic-convert')).default as (o: { buffer: Buffer; format: 'JPEG' | 'PNG'; quality?: number }) => Promise<ArrayBuffer>;
  return Buffer.from(await convert({ buffer: b, format: 'JPEG', quality: 0.92 }));
}

export interface PdfRead {
  pages: number;
  /** okunan/işlenen sayfa sayısı (sınır nedeniyle az olabilir) */
  used: number;
  /** metin katmanı yeterliyse metin; yoksa null */
  text: string | null;
  /** metin katmanı yoksa sayfa görüntüleri (PNG) */
  images: Buffer[];
}

interface TextItem {
  str: string;
  transform: number[];
}

/** Metin katmanındaki parçaları satırlara dizer (aynı y ±2 birim), satır içinde x sırasıyla */
export function itemsToLines(items: TextItem[]): string[] {
  const rows: { y: number; parts: { x: number; s: string }[] }[] = [];
  for (const it of items) {
    if (!it.str?.trim()) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    let row = rows.find((r) => Math.abs(r.y - y) <= 2);
    if (!row) rows.push((row = { y, parts: [] }));
    row.parts.push({ x, s: it.str });
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map((r) =>
      r.parts
        .sort((a, b) => a.x - b.x)
        .map((p) => p.s.trim())
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);
}

export async function readPdf(b: Buffer, opts: { maxTextPages: number; maxOcrPages: number; renderWidth: number }): Promise<PdfRead> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(b), disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pages = doc.numPages;
    const lines: string[] = [];
    const nText = Math.min(pages, opts.maxTextPages);
    for (let i = 1; i <= nText; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      lines.push(...itemsToLines(tc.items as TextItem[]));
      if (i < nText) lines.push('');
      page.cleanup();
    }
    const chars = lines.join('').replace(/\s/g, '').length;
    if (chars >= 30 * nText) return { pages, used: nText, text: lines.join('\n'), images: [] };
    // Taranmış PDF: sayfaları görüntüye çevir
    const { createCanvas } = await import('@napi-rs/canvas');
    const images: Buffer[] = [];
    const nOcr = Math.min(pages, opts.maxOcrPages);
    for (let i = 1; i <= nOcr; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(4, opts.renderWidth / base.width);
      const vp = page.getViewport({ scale });
      const canvas = createCanvas(Math.round(vp.width), Math.round(vp.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport: vp, canvas: canvas as unknown as HTMLCanvasElement }).promise;
      images.push(canvas.toBuffer('image/png'));
      page.cleanup();
    }
    return { pages, used: nOcr, text: null, images };
  } finally {
    await task.destroy();
  }
}
