import sharp from 'sharp';

/**
 * Paket 09.2: okuma öncesi görüntü iyileştirme.
 * - Orijinal belge hiç değiştirilmez; burada yalnız işlem kopyası üretilir.
 * - Yöntemler: "yok" (görüntü olduğu gibi), "temel" (EXIF döndürme, gri, boyut, kontrast), "tam" (temel + kağıt sınırı,
 *   perspektif ve eğiklik düzeltme, arka plan kırpma, gölge azaltma, soluk termal iyileştirme, gürültü temizleme).
 * - Kalite kontrolü (bulanıklık, karanlık, soluk, düşük çözünürlük, kağıt bulunamadı) her yöntemde ölçülür.
 * Ağır sayısal işler küçültülmüş kopyada yapılır; tam çözünürlükte yalnız piksel eşleme uygulanır.
 */
/** otomatik: önce özgün görüntü; motor güveni düşükse tam iyileştirme de denenir, iyi olan seçilir */
export type PrepMethod = 'yok' | 'temel' | 'tam' | 'otomatik';
export const PREP_METHODS: PrepMethod[] = ['yok', 'temel', 'tam', 'otomatik'];

export interface QualityReport {
  width: number;
  height: number;
  /** 0–255 ortalama parlaklık */
  brightness: number;
  /** gri ton standart sapması (kontrast) */
  contrast: number;
  /** Laplace varyansı (küçültülmüş kopyada); düşükse bulanık */
  sharpness: number;
  /** kağıt sınırı bulundu mu */
  paperFound: boolean;
  /** kullanıcıya gösterilecek Türkçe uyarılar */
  warnings: string[];
  /** okuma için yeterli mi (uyarı olsa da okunur; false ise sonuç düşük güvenle işaretlenir) */
  ok: boolean;
}

export interface PrepResult {
  method: PrepMethod;
  image: Buffer;
  width: number;
  height: number;
  /** uygulanan adımlar (Türkçe) */
  steps: string[];
  quality: QualityReport;
  ms: number;
}

const MAX_WIDTH = 2000;
const MIN_WIDTH = 1000;

type Gray = { data: Uint8Array; w: number; h: number };

async function toGray(input: sharp.Sharp): Promise<Gray> {
  const { data, info } = await input.grayscale().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), w: info.width, h: info.height };
}

function fromGray(g: Gray): sharp.Sharp {
  return sharp(Buffer.from(g.data.buffer, g.data.byteOffset, g.data.length), { raw: { width: g.w, height: g.h, channels: 1 } });
}

function stats(g: Gray): { mean: number; sd: number } {
  let s = 0;
  let s2 = 0;
  for (let i = 0; i < g.data.length; i++) {
    s += g.data[i];
    s2 += g.data[i] * g.data[i];
  }
  const n = g.data.length || 1;
  const mean = s / n;
  return { mean, sd: Math.sqrt(Math.max(0, s2 / n - mean * mean)) };
}

function laplacianVar(g: Gray): number {
  const { data, w, h } = g;
  let s = 0;
  let s2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = 4 * data[i] - data[i - 1] - data[i + 1] - data[i - w] - data[i + w];
      s += v;
      s2 += v * v;
      n++;
    }
  if (!n) return 0;
  const m = s / n;
  return s2 / n - m * m;
}

export function otsu(g: Gray): number {
  const hist = new Array<number>(256).fill(0);
  for (let i = 0; i < g.data.length; i++) hist[g.data[i]]++;
  const total = g.data.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      thr = t;
    }
  }
  return thr;
}

type Pt = { x: number; y: number };

/**
 * Kağıt sınırı: küçük kopyada parlak (kağıt) piksellerin en büyük bağlı bileşeni; köşeler x+y ve x−y uç noktaları.
 * Bileşen karenin %20'sinden küçükse veya kareyi neredeyse tamamen kaplıyorsa (arka plan görünmüyor) null.
 */
export function findPaper(g: Gray): { quad: [Pt, Pt, Pt, Pt]; area: number } | null {
  const { data, w, h } = g;
  const thr = otsu(g);
  // Kağıt ile masa arasındaki ayrım zayıfsa (tek tonlu kare) kağıt arama
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i++) mask[i] = data[i] > thr ? 1 : 0;
  // Yazıların açtığı küçük delikleri kapat: satır bazında 3 piksellik boşlukları doldur
  for (let y = 0; y < h; y++)
    for (let x = 1; x < w - 3; x++) {
      const i = y * w + x;
      if (!mask[i] && mask[i - 1] && (mask[i + 1] || mask[i + 2] || mask[i + 3])) mask[i] = 1;
    }
  const label = new Int32Array(w * h).fill(-1);
  let bestSize = 0;
  let bestId = -1;
  const stack: number[] = [];
  let id = 0;
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || label[s] !== -1) continue;
    let size = 0;
    stack.push(s);
    label[s] = id;
    while (stack.length) {
      const i = stack.pop()!;
      size++;
      const x = i % w;
      const y = (i - x) / w;
      if (x > 0 && mask[i - 1] && label[i - 1] === -1) (label[i - 1] = id), stack.push(i - 1);
      if (x < w - 1 && mask[i + 1] && label[i + 1] === -1) (label[i + 1] = id), stack.push(i + 1);
      if (y > 0 && mask[i - w] && label[i - w] === -1) (label[i - w] = id), stack.push(i - w);
      if (y < h - 1 && mask[i + w] && label[i + w] === -1) (label[i + w] = id), stack.push(i + w);
    }
    if (size > bestSize) {
      bestSize = size;
      bestId = id;
    }
    id++;
  }
  const frac = bestSize / (w * h);
  if (bestId < 0 || frac < 0.2) return null;
  let tl = { x: 0, y: 0, v: Infinity };
  let br = { x: 0, y: 0, v: -Infinity };
  let tr = { x: 0, y: 0, v: -Infinity };
  let bl = { x: 0, y: 0, v: Infinity };
  let touches = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (label[y * w + x] !== bestId) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches++;
      const s = x + y;
      const d = x - y;
      if (s < tl.v) tl = { x, y, v: s };
      if (s > br.v) br = { x, y, v: s };
      if (d > tr.v) tr = { x, y, v: d };
      if (d < bl.v) bl = { x, y, v: d };
    }
  // Kağıt kenarlara çok değiyorsa (kare tamamen belge) kırpma/perspektif gereksiz
  if (frac > 0.9 || touches > (w + h) * 0.5) return null;
  const quad: [Pt, Pt, Pt, Pt] = [tl, tr, br, bl].map(({ x, y }) => ({ x, y })) as [Pt, Pt, Pt, Pt];
  return { quad, area: frac };
}

/** 4 nokta eşlemesinden homografi (hedef → kaynak), 8 bilinmeyenli doğrusal sistem */
export function homography(dst: Pt[], src: Pt[]): number[] {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = dst[i];
    const { x: u, y: v } = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  // Gauss eliminasyonu
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    const d = A[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / d;
      if (!f) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return [...b.map((v, i) => v / (A[i][i] || 1e-12)), 1];
}

function warp(g: Gray, quad: Pt[], outW: number, outH: number): Gray {
  const H = homography(
    [
      { x: 0, y: 0 },
      { x: outW - 1, y: 0 },
      { x: outW - 1, y: outH - 1 },
      { x: 0, y: outH - 1 },
    ],
    quad,
  );
  const out = new Uint8Array(outW * outH);
  const { data, w, h } = g;
  for (let y = 0; y < outH; y++)
    for (let x = 0; x < outW; x++) {
      const z = H[6] * x + H[7] * y + H[8];
      const u = (H[0] * x + H[1] * y + H[2]) / z;
      const v = (H[3] * x + H[4] * y + H[5]) / z;
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) {
        out[y * outW + x] = 255;
        continue;
      }
      const fx = u - x0;
      const fy = v - y0;
      const i = y0 * w + x0;
      const top = data[i] * (1 - fx) + data[i + 1] * fx;
      const bot = data[i + w] * (1 - fx) + data[i + w + 1] * fx;
      out[y * outW + x] = Math.round(top * (1 - fy) + bot * fy);
    }
  return { data: out, w: outW, h: outH };
}

/** Yatay izdüşüm profilinin keskinliği: metin satırları yataysa yüksek */
function rowProfileScore(bin: Uint8Array, w: number, h: number, angleDeg: number): number {
  const a = (angleDeg * Math.PI) / 180;
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  const rows = new Float64Array(h * 2);
  const cx = w / 2;
  const cy = h / 2;
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      if (!bin[y * w + x]) continue;
      const ry = Math.round(-(x - cx) * sin + (y - cy) * cos + h);
      if (ry >= 0 && ry < rows.length) rows[ry]++;
    }
  // Komşu satır farklarının karesi: satırlar hizalıyken keskin geçişler; içeriğin zarf şeklinden etkilenmez
  let e = 0;
  for (let i = 1; i < rows.length; i++) e += (rows[i] - rows[i - 1]) ** 2;
  return e;
}

/** Eğiklik açısı (derece): ±8° aralığında izdüşüm profili en keskin açı */
export function estimateSkew(g: Gray): number {
  const thr = otsu(g);
  const bin = new Uint8Array(g.w * g.h);
  for (let i = 0; i < g.data.length; i++) bin[i] = g.data[i] <= thr ? 1 : 0;
  let best = 0;
  let bestScore = -1;
  for (let a = -8; a <= 8; a += 0.5) {
    const s = rowProfileScore(bin, g.w, g.h, a);
    if (s > bestScore) {
      bestScore = s;
      best = a;
    }
  }
  // İnce ayar
  for (let a = best - 0.4; a <= best + 0.4; a += 0.1) {
    const s = rowProfileScore(bin, g.w, g.h, a);
    if (s > bestScore) {
      bestScore = s;
      best = a;
    }
  }
  return Math.round(best * 10) / 10;
}

/** Yan çekilmiş belge: dikey izdüşüm yatay izdüşümden belirgin keskinse 90° döndürülmeli */
/** Gölge azaltma: görüntü / bulanık arka plan */
function removeShadow(g: Gray, bg: Gray): Gray {
  const out = new Uint8Array(g.data.length);
  for (let i = 0; i < g.data.length; i++) {
    const b = Math.max(bg.data[i], 1);
    out[i] = Math.min(255, Math.round((g.data[i] / b) * 255));
  }
  return { data: out, w: g.w, h: g.h };
}

export async function assessQuality(g: Gray, paperFound: boolean): Promise<QualityReport> {
  const small = await toGray(fromGray(g).resize({ width: Math.min(800, g.w) }));
  const { mean, sd } = stats(small);
  const sharpness = Math.round(laplacianVar(small));
  const warnings: string[] = [];
  if (g.w < 600 || g.h < 400) warnings.push('Fotoğraf çözünürlüğü düşük; belgeye yaklaşarak yeniden çekin');
  if (sharpness < 60) warnings.push('Fotoğraf bulanık; telefonu sabit tutarak yeniden çekin');
  if (mean < 70) warnings.push('Fotoğraf çok karanlık; daha aydınlık yerde çekin');
  if (sd < 25) warnings.push('Yazılar soluk; sonuçları dikkatle kontrol edin');
  if (!paperFound) warnings.push('Belge kenarları bulunamadı; belgenin tamamı görünecek şekilde çekin');
  const ok = !(g.w < 600 || sharpness < 30 || mean < 50);
  return { width: g.w, height: g.h, brightness: Math.round(mean), contrast: Math.round(sd), sharpness, paperFound, warnings, ok };
}

export async function preprocess(input: Buffer, method: Exclude<PrepMethod, 'otomatik'>, opts: { maxPixels?: number } = {}): Promise<PrepResult> {
  const t0 = Date.now();
  const maxPixels = opts.maxPixels ?? 16_000_000;
  const steps: string[] = [];
  const meta = await sharp(input, { limitInputPixels: maxPixels, failOn: 'error' }).metadata();
  if (!meta.width || !meta.height) throw new Error('Görüntü okunamadı');

  if (method === 'yok') {
    const g = await toGray(sharp(input, { limitInputPixels: maxPixels }).rotate());
    const quality = await assessQuality(g, true);
    quality.warnings = quality.warnings.filter((w) => !w.startsWith('Belge kenarları'));
    return { method, image: input, width: meta.width, height: meta.height, steps: ['Görüntü olduğu gibi okundu'], quality, ms: Date.now() - t0 };
  }

  // 1) EXIF yönü, gri ton, boyut
  let base = sharp(input, { limitInputPixels: maxPixels }).rotate();
  if (meta.orientation && meta.orientation > 1) steps.push('Telefon yönüne göre döndürüldü');
  let g = await toGray(base);
  if (g.w > MAX_WIDTH) {
    g = await toGray(fromGray(g).resize({ width: MAX_WIDTH }));
    steps.push(`Genişlik ${MAX_WIDTH} piksele indirildi`);
  }
  let paperFound = false;

  if (method === 'tam') {
    // 3) Kağıt sınırı, arka plan kırpma ve perspektif
    const scale = Math.min(1, 500 / Math.max(g.w, g.h));
    const small = await toGray(fromGray(g).resize({ width: Math.max(50, Math.round(g.w * scale)) }).blur(1.2));
    const paper = findPaper(small);
    if (paper) {
      paperFound = true;
      const k = g.w / small.w;
      const q = paper.quad.map((p) => ({ x: p.x * k, y: p.y * k }));
      const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
      const outW = Math.round(Math.max(dist(q[0], q[1]), dist(q[3], q[2])));
      const outH = Math.round(Math.max(dist(q[0], q[3]), dist(q[1], q[2])));
      if (outW > 100 && outH > 100) {
        g = warp(g, q, outW, outH);
        steps.push('Belge sınırı bulundu, arka plan kırpıldı, perspektif düzeltildi');
      }
    }
    // 4) Kalan eğiklik
    const sk = await toGray(fromGray(g).resize({ width: Math.min(600, g.w) }));
    const angle = estimateSkew(sk);
    if (Math.abs(angle) >= 0.4) {
      g = await toGray(fromGray(g).rotate(-angle, { background: { r: 255, g: 255, b: 255 } }));
      steps.push(`Eğiklik düzeltildi (${angle.toLocaleString('tr-TR')}°)`);
    }
    // 5) Gölge azaltma: büyük ölçekli arka plan tahmini ile bölme
    const bgSmall = await fromGray(g)
      .resize({ width: Math.max(8, Math.round(g.w / 16)) })
      .median(5)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const bg = await toGray(sharp(bgSmall.data, { raw: { width: bgSmall.info.width, height: bgSmall.info.height, channels: 1 } }).resize({ width: g.w, height: g.h, fit: 'fill' }).blur(3));
    g = removeShadow(g, bg);
    steps.push('Gölge ve eşit olmayan ışık azaltıldı');
  }

  // 6) Küçük belge büyütme (Tesseract yaklaşık 20–30 piksel harf yüksekliğinde daha iyi okur)
  if (g.w < MIN_WIDTH) {
    const target = Math.min(MIN_WIDTH, Math.floor(Math.sqrt(maxPixels * (g.w / g.h))));
    if (target > g.w) {
      g = await toGray(fromGray(g).resize({ width: target, kernel: 'lanczos3' }));
      steps.push('Küçük görüntü büyütüldü');
    }
  }

  // 7) Kontrast, soluk termal fiş ve gürültü
  const { sd } = stats(g);
  let pipe = fromGray(g);
  if (method === 'tam') {
    pipe = pipe.median(3);
    steps.push('Gürültü temizlendi');
  }
  pipe = pipe.normalise({ lower: 1, upper: 99 });
  steps.push('Kontrast iyileştirildi');
  if (method === 'tam' && sd < 40) {
    pipe = pipe.clahe({ width: 64, height: 64, maxSlope: 3 });
    steps.push('Soluk yazı koyulaştırıldı');
  }
  g = await toGray(pipe);
  const quality = await assessQuality(g, method === 'tam' ? paperFound : true);
  if (method !== 'tam') quality.warnings = quality.warnings.filter((w) => !w.startsWith('Belge kenarları'));
  const image = await fromGray(g).png({ compressionLevel: 1 }).toBuffer();
  return { method, image, width: g.w, height: g.h, steps, quality, ms: Date.now() - t0 };
}

/** Uzun fiş: yüksekliği sınırı aşan görüntüyü örtüşmeli dilimlere ayırır (her dilim ayrı okunur) */
export async function sliceTall(image: Buffer, maxH = 3200, overlap = 160): Promise<Buffer[]> {
  const m = await sharp(image).metadata();
  if (!m.width || !m.height || m.height <= maxH) return [image];
  const out: Buffer[] = [];
  for (let top = 0; top < m.height; top += maxH - overlap) {
    const height = Math.min(maxH, m.height - top);
    out.push(await sharp(image).extract({ left: 0, top, width: m.width, height }).png({ compressionLevel: 1 }).toBuffer());
    if (top + height >= m.height) break;
  }
  return out;
}

/** Dilim metinlerini birleştirir; örtüşme bölgesinde tekrar eden satırları bir kez yazar */
export function mergeSlices(texts: string[]): string {
  const out: string[] = [];
  for (const t of texts) {
    const lines = t.split('\n');
    // Önceki dilimin son 6 satırından biriyle eşleşen ilk satırları atla
    const tail = out.slice(-6).map((l) => l.trim()).filter(Boolean);
    let skip = 0;
    for (let i = 0; i < Math.min(6, lines.length); i++) if (lines[i].trim() && tail.includes(lines[i].trim())) skip = i + 1;
    out.push(...lines.slice(skip));
  }
  return out.join('\n');
}
