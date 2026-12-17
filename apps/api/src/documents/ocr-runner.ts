import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { detectInput } from './ocr-input';

/**
 * Kontrollü belge okuma: her okuma ayrı bir Node sürecinde çalışır. API süreci okuma motorunun belleğinden etkilenmez.
 * - Eşzamanlı okuma sınırı (varsayılan 1); fazlası sırayla bekler.
 * - Başlamadan önce sunucuda yeterli boş bellek (MemAvailable) aranır; yoksa okuma ertelenir (deneme sayılmaz).
 * - Süreç bellek tavanı aşarsa veya süre dolarsa süreç sonlandırılır; iş hata nedeniyle kaydedilir.
 * - Çözünürlük üst sınırı: çok büyük fotoğraf okunmaz (tarayıcı yüklemeden önce küçültür).
 * Belge dışarı gönderilmez: okuma motoru ve Türkçe dil verisi sunucudaki pakettedir.
 */
export interface OcrLimits {
  concurrency: number;
  timeoutMs: number;
  maxRssMb: number;
  minFreeMb: number;
  maxPixels: number;
  /** varsayılan ön işleme yöntemi (Paket 09.2 ölçümüne göre) */
  method?: PrepMethod;
  /** taranmış PDF'te görüntüye çevrilip okunacak en çok sayfa */
  maxPdfPages?: number;
  /** kira başka süreçteyse en çok bu kadar bekle (ms); 0: hemen ertele */
  leaseWaitMs?: number;
}

export class OcrDeferred extends Error {
  readonly deferred = true;
}
export class OcrRejected extends Error {
  readonly rejected = true;
}

export interface OcrStats {
  running: number;
  waiting: number;
  done: number;
  failed: number;
  deferred: number;
  lastMs: number | null;
  peakRssMb: number | null;
  lastError: string | null;
}

/** JPEG/PNG/WebP başlığından boyut; okunamazsa null */
export function imageSize(b: Buffer): { width: number; height: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16);
    if (kind === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    return null;
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  return null;
}

/** Okunabilir belge türü (alt süreç ayrıntılı çözer) */
export function docKind(b: Buffer): 'image' | 'pdf' | 'heic' | 'unknown' {
  return detectInput(b);
}

/** /proc/meminfo MemAvailable (MB); okunamazsa null (Linux dışı) */
export function availableMb(): number | null {
  try {
    const m = readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+)/);
    return m ? Math.round(Number(m[1]) / 1024) : null;
  } catch {
    return null;
  }
}

function rssMb(pid: number): number | null {
  try {
    const m = readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/);
    return m ? Math.round(Number(m[1]) / 1024) : null;
  } catch {
    return null;
  }
}

/** Okuma alt süreci: derlenmiş (dist) ortamda .js, geliştirme/testte tsx ile .ts */
function childCommand(): string[] {
  const ts = __filename.endsWith('.ts');
  const file = path.join(__dirname, ts ? 'ocr-child.ts' : 'ocr-child.js');
  return ts ? ['--import', pathToFileURL(require.resolve('tsx')).href, file] : [file];
}
function langPath(): string {
  return path.join(path.dirname(require.resolve('@tesseract.js-data/tur/package.json')), '4.0.0_best_int');
}

export type PrepMethod = 'yok' | 'temel' | 'tam' | 'otomatik';
export interface OcrLine {
  text: string;
  conf: number;
}
export interface OcrOutput {
  text: string;
  /** satır bazında motor güveni (0–100); motor güveni tek başına doğruluk kanıtı değildir */
  lines: OcrLine[];
  conf: number | null;
  prep: { method: string; steps: string[]; quality: { warnings: string[]; ok: boolean; sharpness: number; brightness: number; contrast: number; paperFound: boolean; width: number; height: number }; width: number; height: number; ms: number } | null;
  ocrMs: number | null;
  totalMs: number;
  peakRssMb: number | null;
  /** iyileştirilmiş kopya (JPEG, base64); yalnız istenirse */
  image?: string;
}

/**
 * Paket 09.14: süreçler arası tek okuma kirası (veritabanında). acquire false dönerse başka bir süreç okuyor
 * veya acil durdurma açık; okuma ertelenir. release her durumda çağrılır.
 */
export interface OcrLease {
  acquire(ttlMs: number): Promise<'OK' | 'BUSY' | 'STOPPED'>;
  release(): Promise<void>;
}
export class OcrStopped extends Error {
  readonly stopped = true;
}

export class OcrRunner {
  private active = 0;
  private queue: (() => void)[] = [];
  readonly stats: OcrStats = { running: 0, waiting: 0, done: 0, failed: 0, deferred: 0, lastMs: null, peakRssMb: null, lastError: null };

  /** script: testte farklı alt süreç betiği verilebilir; freeMb: testte boş bellek ölçümü değiştirilebilir */
  constructor(
    readonly limits: OcrLimits,
    private readonly opts: { script?: string; freeMb?: () => number | null; childFile?: string; lease?: OcrLease } = {},
  ) {}

  private async slot(): Promise<void> {
    if (this.active < this.limits.concurrency) {
      this.active++;
      return;
    }
    this.stats.waiting++;
    await new Promise<void>((r) => this.queue.push(r));
    this.stats.waiting--;
    this.active++;
  }
  private release() {
    this.active--;
    this.queue.shift()?.();
  }

  /** Görüntüden metin. OcrDeferred: bellek yetersiz (sonra yeniden denenir); OcrRejected: belge okunamaz (yeniden denenmez). */
  async run(image: Buffer, opts: { method?: PrepMethod } = {}): Promise<string> {
    return (await this.read(image, opts)).text;
  }

  /** Paket 09.2: ön işleme + okuma; satır güvenleri, uygulanan adımlar, kalite raporu, süre ve bellek */
  async read(image: Buffer, opts: { method?: PrepMethod; returnImage?: boolean; leaseWaitMs?: number } = {}): Promise<OcrOutput> {
    const kind = docKind(image);
    if (kind === 'unknown') throw new OcrRejected('Belge biçimi tanınmadı (JPEG, PNG, WEBP, HEIC veya PDF olmalı)');
    const size = kind === 'image' ? imageSize(image) : null;
    if (kind === 'image' && !size) throw new OcrRejected('Görüntü boyutu okunamadı');
    if (size && size.width * size.height > this.limits.maxPixels) throw new OcrRejected(`Fotoğraf çözünürlüğü çok yüksek (${size.width}×${size.height}); daha küçük fotoğraf yükleyin`);
    await this.slot();
    try {
      const free = (this.opts.freeMb ?? availableMb)();
      if (free !== null && free < this.limits.minFreeMb) {
        this.stats.deferred++;
        throw new OcrDeferred(`Sunucuda boş bellek az (${free} MB < ${this.limits.minFreeMb} MB); okuma ertelendi`);
      }
      const lease = this.opts.lease;
      if (lease) {
        let got = await lease.acquire(this.limits.timeoutMs + 30_000);
        // Kısa bekleme: başka süreçteki okuma bitince devam (en çok ~waitMs)
        for (let waited = 0; got === 'BUSY' && waited < (opts.leaseWaitMs ?? this.limits.leaseWaitMs ?? 0); waited += 500) {
          await new Promise((r) => setTimeout(r, 500));
          got = await lease.acquire(this.limits.timeoutMs + 30_000);
        }
        if (got === 'STOPPED') throw new OcrStopped('Belge okuma acil durdurma ile kapatıldı');
        if (got === 'BUSY') {
          this.stats.deferred++;
          throw new OcrDeferred('Başka bir belge okunuyor (sunucu genelinde aynı anda tek okuma)');
        }
      }
      this.stats.running++;
      const t0 = Date.now();
      try {
        const out = await this.spawnOnce(image, opts);
        this.stats.done++;
        this.stats.lastMs = Date.now() - t0;
        return { ...out, totalMs: out.totalMs ?? this.stats.lastMs };
      } catch (e) {
        this.stats.failed++;
        this.stats.lastError = e instanceof Error ? e.message : String(e);
        throw e;
      } finally {
        this.stats.running--;
        if (lease) await lease.release().catch(() => undefined);
      }
    } finally {
      this.release();
    }
  }

  private spawnOnce(image: Buffer, opts: { method?: PrepMethod; returnImage?: boolean }): Promise<OcrOutput> {
    return new Promise((resolve, reject) => {
      const args = this.opts.script ? ['-e', this.opts.script] : this.opts.childFile ? [this.opts.childFile] : childCommand();
      const env = { PATH: process.env.PATH ?? '', OCR_METHOD: opts.method ?? this.limits.method ?? 'otomatik', OCR_MAX_PIXELS: String(this.limits.maxPixels), OCR_LANG_PATH: langPath(), OCR_RETURN_IMAGE: opts.returnImage ? '1' : '0', OCR_MAX_PDF_PAGES: String(this.limits.maxPdfPages ?? 5), ...(process.env.OCR_SCORE_WEIGHT ? { OCR_SCORE_WEIGHT: process.env.OCR_SCORE_WEIGHT } : {}), ...(process.env.OCR_CANDIDATES ? { OCR_CANDIDATES: process.env.OCR_CANDIDATES } : {}) };
      const child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
      let out = '';
      let err = '';
      let killed: string | null = null;
      let peak = 0;
      const stop = (why: string) => {
        if (killed) return;
        killed = why;
        child.kill('SIGKILL');
      };
      const timer = setTimeout(() => stop(`Okuma ${Math.round(this.limits.timeoutMs / 1000)} saniyede bitmedi; durduruldu`), this.limits.timeoutMs);
      const watch = setInterval(() => {
        const r = child.pid ? rssMb(child.pid) : null;
        if (r === null) return;
        peak = Math.max(peak, r);
        if (r > this.limits.maxRssMb) stop(`Okuma bellek sınırını aştı (${r} MB > ${this.limits.maxRssMb} MB); durduruldu`);
      }, 100);
      child.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')));
      child.stderr.on('data', (c: Buffer) => (err = (err + c.toString('utf8')).slice(-500)));
      child.stdin.on('error', () => undefined);
      child.on('close', (code) => {
        clearTimeout(timer);
        clearInterval(watch);
        if (peak) this.stats.peakRssMb = Math.max(this.stats.peakRssMb ?? 0, peak);
        if (killed) return reject(new Error(killed));
        if (code !== 0) return reject(new Error(`Okuma süreci hata verdi (${code}): ${err.trim().split('\n').pop() ?? ''}`.slice(0, 300)));
        try {
          const j = JSON.parse(out) as Partial<OcrOutput>;
          resolve({ text: String(j.text ?? ''), lines: j.lines ?? [], conf: j.conf ?? null, prep: j.prep ?? null, ocrMs: j.ocrMs ?? null, totalMs: j.totalMs ?? 0, peakRssMb: peak || null, image: j.image });
        } catch {
          reject(new Error('Okuma sonucu çözümlenemedi'));
        }
      });
      child.stdin.end(image);
    });
  }
}
