import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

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

/** Alt süreçte çalışan okuma betiği: stdin'den görüntü, stdout'a JSON metin */
function childScript(): string {
  const tess = require.resolve('tesseract.js');
  const langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/tur/package.json')), '4.0.0_best_int');
  return `
const { createWorker } = require(${JSON.stringify(tess)});
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  const w = await createWorker('tur', 1, { langPath: ${JSON.stringify(langPath)}, gzip: true, cacheMethod: 'none' });
  try {
    const r = await w.recognize(Buffer.concat(chunks));
    process.stdout.write(JSON.stringify({ text: r.data.text }));
  } finally { await w.terminate(); }
});`;
}

export class OcrRunner {
  private active = 0;
  private queue: (() => void)[] = [];
  readonly stats: OcrStats = { running: 0, waiting: 0, done: 0, failed: 0, deferred: 0, lastMs: null, peakRssMb: null, lastError: null };

  /** script: testte farklı alt süreç betiği verilebilir; freeMb: testte boş bellek ölçümü değiştirilebilir */
  constructor(
    readonly limits: OcrLimits,
    private readonly opts: { script?: string; freeMb?: () => number | null } = {},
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
  async run(image: Buffer): Promise<string> {
    const size = imageSize(image);
    if (!size) throw new OcrRejected('Görüntü biçimi tanınmadı (JPEG, PNG veya WebP olmalı)');
    if (size.width * size.height > this.limits.maxPixels) throw new OcrRejected(`Fotoğraf çözünürlüğü çok yüksek (${size.width}×${size.height}); daha küçük fotoğraf yükleyin`);
    await this.slot();
    try {
      const free = (this.opts.freeMb ?? availableMb)();
      if (free !== null && free < this.limits.minFreeMb) {
        this.stats.deferred++;
        throw new OcrDeferred(`Sunucuda boş bellek az (${free} MB < ${this.limits.minFreeMb} MB); okuma ertelendi`);
      }
      this.stats.running++;
      const t0 = Date.now();
      try {
        const text = await this.spawnOnce(image);
        this.stats.done++;
        this.stats.lastMs = Date.now() - t0;
        return text;
      } catch (e) {
        this.stats.failed++;
        this.stats.lastError = e instanceof Error ? e.message : String(e);
        throw e;
      } finally {
        this.stats.running--;
      }
    } finally {
      this.release();
    }
  }

  private spawnOnce(image: Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', this.opts.script ?? childScript()], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '' } });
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
          resolve(String((JSON.parse(out) as { text: string }).text ?? ''));
        } catch {
          reject(new Error('Okuma sonucu çözümlenemedi'));
        }
      });
      child.stdin.end(image);
    });
  }
}
