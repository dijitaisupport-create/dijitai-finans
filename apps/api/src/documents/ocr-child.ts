/**
 * Paket 09.2/09.4: okuma alt süreci. API sürecinden ayrı çalışır; belgeyi stdin'den alır, sonucu stdout'a JSON yazar.
 * Ortam: OCR_METHOD (yok|temel|tam|otomatik), OCR_MAX_PIXELS, OCR_RETURN_IMAGE=1 (test merkezi için iyileştirilmiş kopya),
 * OCR_LANG_PATH (Türkçe dil verisi), OCR_MAX_PDF_PAGES (taranmış PDF'te okunacak en çok sayfa).
 * Belge içeriği hiçbir yere yazılmaz (stderr'e yalnız hata iletisi).
 */
import * as core from '@dijitai-finans/core';
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import { detectInput, heicToJpeg, readPdf } from './ocr-input';
import { mergeSlices, preprocess, sliceTall, type PrepMethod, type PrepResult } from './ocr-preprocess';

interface Line {
  text: string;
  conf: number;
}
type TessWorker = Awaited<ReturnType<typeof createWorker>>;
interface Read {
  text: string;
  lines: Line[];
  conf: number;
  slices: number;
}

async function recognize(w: TessWorker, img: Buffer): Promise<{ text: string; lines: Line[] }> {
  const r = await w.recognize(img, {}, { text: true, blocks: true });
  const lines: Line[] = [];
  for (const b of r.data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) lines.push({ text: l.text.replace(/\n$/, ''), conf: Math.round(l.confidence) });
  return { text: r.data.text, lines };
}

/**
 * Aday seçimi: varsayılan olarak motorun ortalama satır güveni en yüksek olan okuma (Paket 09.2 ölçümünde çapraz kontrol
 * ağırlıklı puandan daha kararlı çıktı). OCR_SCORE_WEIGHT > 0 ile çapraz kontroller de puana katılır (ölçüm için).
 * Puan doğruluk kanıtı değildir; doğrulama ayrıca yapılır.
 */
const W = Number(process.env.OCR_SCORE_WEIGHT ?? '0');
function score(r: Read): number {
  if (!W) return r.conf;
  const v = core.validateDocument({ text: r.text, lines: r.lines });
  const pass = v.crossChecks.filter((c) => c.ok === true).length;
  const fail = v.crossChecks.filter((c) => c.ok === false).length;
  const okFields = v.fields.filter((f) => f.status === 'OK').length;
  return r.conf + W * pass - W * fail + (W / 4) * okFields;
}

async function main() {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  let input: Buffer = Buffer.concat(chunks);
  const method = (process.env.OCR_METHOD as PrepMethod) || 'otomatik';
  const maxPixels = Number(process.env.OCR_MAX_PIXELS) || 16_000_000;
  const maxPdfPages = Number(process.env.OCR_MAX_PDF_PAGES) || 5;
  const candidates = (process.env.OCR_CANDIDATES || 'tam,temel').split(',').filter(Boolean) as ('tam' | 'temel')[];
  const t0 = Date.now();
  const extraSteps: string[] = [];
  const kind = detectInput(input);
  if (kind === 'unknown') throw new Error('Belge biçimi tanınmadı');
  if (kind === 'heic') {
    input = await heicToJpeg(input);
    extraSteps.push('HEIC fotoğraf JPEG kopyaya çevrildi');
  }

  // Metin içeren PDF: OCR yapılmaz, metin katmanı kullanılır
  let pageImages: Buffer[] = [input];
  if (kind === 'pdf') {
    const pdf = await readPdf(input, { maxTextPages: 20, maxOcrPages: maxPdfPages, renderWidth: 2000 });
    if (pdf.text !== null) {
      const lines = pdf.text.split('\n').map((t) => ({ text: t, conf: 99 }));
      const steps = [`PDF metin katmanı okundu (${pdf.used}/${pdf.pages} sayfa); görüntü okuma gerekmedi`];
      const warnings = pdf.used < pdf.pages ? [`Yalnız ilk ${pdf.used} sayfa okundu`] : [];
      process.stdout.write(JSON.stringify({ text: pdf.text, lines, conf: null, prep: { method: 'pdf-metin', steps, quality: { warnings, ok: true, sharpness: 0, brightness: 0, contrast: 0, paperFound: true, width: 0, height: 0 }, width: 0, height: 0, ms: Date.now() - t0 }, ocrMs: 0, totalMs: Date.now() - t0, pages: pdf.pages }));
      return;
    }
    if (!pdf.images.length) throw new Error('PDF sayfası bulunamadı');
    pageImages = pdf.images;
    extraSteps.push(`Taranmış PDF: ${pdf.used}/${pdf.pages} sayfa görüntüye çevrilip okundu`);
    if (pdf.used < pdf.pages) extraSteps.push(`Sayfa sınırı nedeniyle ${pdf.pages - pdf.used} sayfa okunmadı`);
  }

  const w = await createWorker('tur', 1, { langPath: process.env.OCR_LANG_PATH, gzip: true, cacheMethod: 'none' });
  let ocrMs = 0;
  try {
    const readAll = async (img: Buffer): Promise<Read> => {
      const t = Date.now();
      const parts = await sliceTall(img);
      const res = [];
      for (const p of parts) res.push(await recognize(w, p));
      const lines = res.flatMap((r) => r.lines);
      const conf = lines.length ? Math.round(lines.reduce((s, l) => s + l.conf, 0) / lines.length) : 0;
      ocrMs += Date.now() - t;
      return { text: mergeSlices(res.map((r) => r.text)), lines, conf, slices: parts.length };
    };

    const readOne = async (img: Buffer) => {
      const tried: string[] = [];
      let prep: PrepResult = await preprocess(img, method === 'otomatik' ? 'yok' : method, { maxPixels });
      let best = await readAll(prep.image);
      let bestScore = score(best);
      tried.push(`${prep.method} ${bestScore}`);
      // Otomatik: özgün görüntüye ek olarak iyileştirilmiş kopyalar da okunur; puanı en yüksek olan seçilir
      if (method === 'otomatik') {
        for (const m of candidates) {
          const alt = await preprocess(img, m, { maxPixels });
          const r = await readAll(alt.image);
          const sc = score(r);
          tried.push(`${m} ${sc}`);
          if (sc > bestScore) {
            prep = alt;
            best = r;
            bestScore = sc;
          }
        }
      }
      let image = prep.image;
      // Yan veya ters çekilmiş belge: güven çok düşükse 90°/270°/180° dene
      if (method !== 'yok' && best.conf < 60) {
        for (const angle of [90, 270, 180]) {
          const rotated = await sharp(prep.image).rotate(angle).png({ compressionLevel: 1 }).toBuffer();
          const r = await readAll(rotated);
          tried.push(`${angle}° %${r.conf}`);
          if (r.conf > best.conf + 10) {
            best = r;
            image = rotated;
            prep.steps.push(`Belge ${angle}° döndürülerek okundu`);
            if (r.conf >= 70) break;
          }
        }
      }
      if (best.slices > 1) prep.steps.push(`Uzun belge ${best.slices} parçada okundu`);
      if (method === 'otomatik') prep.steps.push(`Karşılaştırılan yöntemler (puan): ${tried.join(', ')}`);
      return { best, prep, image };
    };

    const results = [];
    for (const img of pageImages) results.push(await readOne(img));
    const first = results[0];
    const lines = results.flatMap((r) => r.best.lines);
    const conf = lines.length ? Math.round(lines.reduce((s, l) => s + l.conf, 0) / lines.length) : 0;
    const steps = [...extraSteps, ...first.prep.steps];
    const warnings = [...new Set(results.flatMap((r) => r.prep.quality.warnings))];
    const out: Record<string, unknown> = {
      text: results.map((r) => r.best.text).join('\n'),
      lines,
      conf,
      prep: { method: method === 'otomatik' ? `otomatik (${first.prep.method})` : first.prep.method, steps, quality: { ...first.prep.quality, warnings, ok: results.every((r) => r.prep.quality.ok) }, width: first.prep.width, height: first.prep.height, ms: first.prep.ms },
      ocrMs,
      totalMs: Date.now() - t0,
      pages: pageImages.length,
    };
    if (process.env.OCR_RETURN_IMAGE === '1') out.image = (await sharp(first.image).resize({ width: 1200, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()).toString('base64');
    process.stdout.write(JSON.stringify(out));
  } finally {
    await w.terminate();
  }
}

main().catch((e: unknown) => {
  // Yalnız hata iletisi; belge içeriği yazılmaz
  process.stderr.write(String(e instanceof Error ? e.message : e).slice(0, 200));
  process.exit(1);
});
