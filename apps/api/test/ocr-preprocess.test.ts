/** Paket 09.2: görüntü iyileştirme adımları (sentetik görüntüler; gerçek belge değildir) */
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { estimateSkew, findPaper, homography, mergeSlices, preprocess, sliceTall } from '../src/documents/ocr-preprocess';

const gray = (w: number, h: number, f: (x: number, y: number) => number) => {
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = f(x, y);
  return { data, w, h };
};
const toJpeg = (g: { data: Uint8Array; w: number; h: number }) => sharp(Buffer.from(g.data), { raw: { width: g.w, height: g.h, channels: 1 } }).jpeg().toBuffer();

describe('görüntü iyileştirme', () => {
  it('homografi köşeleri doğru eşler', () => {
    const H = homography([{ x: 0, y: 0 }, { x: 99, y: 0 }, { x: 99, y: 199 }, { x: 0, y: 199 }], [{ x: 10, y: 5 }, { x: 90, y: 12 }, { x: 95, y: 190 }, { x: 4, y: 180 }]);
    const map = (x: number, y: number) => {
      const z = H[6] * x + H[7] * y + H[8];
      return [(H[0] * x + H[1] * y + H[2]) / z, (H[3] * x + H[4] * y + H[5]) / z].map((v) => Math.round(v));
    };
    expect(map(0, 0)).toEqual([10, 5]);
    expect(map(99, 199)).toEqual([95, 190]);
  });

  it('koyu masadaki açık kağıdın sınırı bulunur; kare tamamen belgeyse sınır aranmaz', () => {
    const g = gray(200, 300, (x, y) => (x > 40 && x < 160 && y > 30 && y < 270 ? 235 : 70));
    const p = findPaper(g)!;
    expect(p).not.toBeNull();
    expect(p.quad[0].x).toBeGreaterThanOrEqual(40);
    expect(p.quad[2].y).toBeLessThanOrEqual(270);
    expect(findPaper(gray(200, 300, () => 240))).toBeNull();
  });

  it('eğiklik açısı yazı satırlarından tahmin edilir', () => {
    const a = (4 * Math.PI) / 180;
    // 4° eğik yatay çizgiler (yazı satırı benzetimi)
    const g = gray(400, 400, (x, y) => {
      const v = y - Math.tan(a) * (x - 200);
      return ((v % 20) + 20) % 20 < 6 ? 20 : 240;
    });
    expect(Math.abs(Math.abs(estimateSkew(g)) - 4)).toBeLessThanOrEqual(1);
  });

  it('uzun fiş örtüşmeli parçalara bölünür; örtüşen satırlar bir kez yazılır', async () => {
    const tall = await sharp({ create: { width: 400, height: 7000, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const parts = await sliceTall(tall, 3200, 160);
    expect(parts.length).toBe(3);
    expect(mergeSlices(['A\nB\nC TOPLAM', 'C TOPLAM\nD'])).toBe('A\nB\nC TOPLAM\nD');
  });

  it('tam yöntem: orijinal tampon değişmez, adımlar ve kalite raporu döner; bulanık/küçük fotoğrafa uyarı', async () => {
    const g = gray(900, 1200, (x, y) => (x > 120 && x < 780 && y > 100 && y < 1100 ? (y % 40 < 6 && x > 200 && x < 700 ? 30 : 235) : 80));
    const jpg = await toJpeg(g);
    const copy = Buffer.from(jpg);
    const r = await preprocess(jpg, 'tam');
    expect(jpg.equals(copy)).toBe(true);
    expect(r.steps.join(' ')).toMatch(/Belge sınırı bulundu/);
    expect(r.quality.paperFound).toBe(true);
    const small = await sharp(jpg).resize({ width: 300 }).blur(4).jpeg().toBuffer();
    const q = (await preprocess(small, 'temel')).quality;
    expect(q.warnings.join(' ')).toMatch(/çözünürlüğü düşük|bulanık/);
  });
});
