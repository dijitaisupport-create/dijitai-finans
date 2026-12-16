/**
 * OCR performans ölçümü (Paket 06/A6). Canlı uygulamada OCR AÇILMAZ; bu betik uygulamadan bağımsız çalışır.
 *
 *   pnpm --filter @dijitai-finans/api ocr:bench [--dir <klasör>] [--runs 3] [--concurrency 1] [--max-rss 700] [--timeout 60000] [--min-free 800] [--out sonuc.json]
 *
 * - Veritabanına bağlanmaz, kayıt oluşturmaz, belge dışarı gönderilmez (okuma motoru ve Türkçe dil verisi yerel pakettedir).
 * - Uygulamadaki kontrollü okuyucunun (OcrRunner: ayrı süreç, bellek tavanı, zaman aşımı, boş bellek kontrolü) aynısını kullanır.
 * - Varsayılan görüntüler: test/fixtures içindeki sentetik fişler. Gerçek belge yalnız kullanıcı kararıyla, sunucuda yerel klasörden verilir;
 *   sonuç dosyasına belge metni yazılmaz (yalnız süre, bellek ve alan bulundu/bulunamadı bilgisi).
 * - `<ad>.expected.json` dosyası varsa (ör. {"taxId":"1234567890","date":"2026-12-14"}) alan doğruluğu hesaplanır; yoksa doğruluk yazılmaz.
 * - Her okumadan önce sunucuda boş bellek ölçülür; --min-free altındaysa ölçüm durur (sunucudaki diğer hizmetler korunur).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as core from '@dijitai-finans/core';
import { availableMb, OcrRunner } from '../documents/ocr-runner';

type Fields = Partial<Record<'vendorName' | 'taxId' | 'documentNo' | 'date' | 'total' | 'vatTotal' | 'paymentMethod', string>>;

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

export interface BenchResult {
  startedAt: string;
  host: { memAvailBeforeMb: number | null; memAvailMinMb: number | null; cpus: number };
  limits: { concurrency: number; timeoutMs: number; maxRssMb: number; minFreeMb: number };
  files: { file: string; runs: { ms: number | null; error: string | null }[]; peakRssMb: number | null; fieldsFound: string[]; accuracy: { checked: number; correct: number } | null }[];
  summary: { okRuns: number; failedRuns: number; medianMs: number | null; maxMs: number | null; peakRssMb: number | null; accuracyPct: number | null; stoppedForMemory: boolean };
}

export async function bench(opts: { dir: string; runs: number; concurrency: number; maxRssMb: number; timeoutMs: number; minFreeMb: number; freeMb?: () => number | null; script?: string }): Promise<BenchResult> {
  const free = opts.freeMb ?? availableMb;
  const files = readdirSync(opts.dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
  const limits = { concurrency: opts.concurrency, timeoutMs: opts.timeoutMs, maxRssMb: opts.maxRssMb, minFreeMb: opts.minFreeMb, maxPixels: 16_000_000 };
  const out: BenchResult = { startedAt: new Date().toISOString(), host: { memAvailBeforeMb: free(), memAvailMinMb: null, cpus: (await import('node:os')).cpus().length }, limits: { concurrency: limits.concurrency, timeoutMs: limits.timeoutMs, maxRssMb: limits.maxRssMb, minFreeMb: limits.minFreeMb }, files: [], summary: { okRuns: 0, failedRuns: 0, medianMs: null, maxMs: null, peakRssMb: null, accuracyPct: null, stoppedForMemory: false } };
  const times: number[] = [];
  let checked = 0;
  let correct = 0;
  outer: for (const f of files) {
    const image = readFileSync(path.join(opts.dir, f));
    const expPath = path.join(opts.dir, f.replace(/\.[^.]+$/, '.expected.json'));
    const expected: Fields | null = existsSync(expPath) ? (JSON.parse(readFileSync(expPath, 'utf8')) as Fields) : null;
    const runner = new OcrRunner(limits, { freeMb: free, script: opts.script });
    const row: BenchResult['files'][number] = { file: f, runs: [], peakRssMb: null, fieldsFound: [], accuracy: null };
    out.files.push(row);
    for (let i = 0; i < opts.runs; i++) {
      const m = free();
      if (m !== null) out.host.memAvailMinMb = Math.min(out.host.memAvailMinMb ?? m, m);
      if (m !== null && m < opts.minFreeMb) {
        out.summary.stoppedForMemory = true;
        break outer;
      }
      const t0 = Date.now();
      try {
        const text = await runner.run(image);
        const ms = Date.now() - t0;
        times.push(ms);
        row.runs.push({ ms, error: null });
        out.summary.okRuns++;
        if (i === 0) {
          const x = core.extractReceipt(text);
          const got: Fields = { vendorName: x.vendorName.value ?? undefined, taxId: x.taxId.value ?? undefined, documentNo: x.documentNo.value ?? undefined, date: x.date.value ?? undefined, total: x.total.value ?? undefined, vatTotal: x.vatTotal.value ?? undefined, paymentMethod: x.paymentMethod.value ?? undefined };
          row.fieldsFound = Object.entries(got).filter(([, v]) => v).map(([k]) => k);
          if (expected) {
            const keys = Object.keys(expected) as (keyof Fields)[];
            const ok = keys.filter((k) => (got[k] ?? '').toLocaleUpperCase('tr-TR').includes(String(expected[k]).toLocaleUpperCase('tr-TR'))).length;
            row.accuracy = { checked: keys.length, correct: ok };
            checked += keys.length;
            correct += ok;
          }
        }
      } catch (e) {
        row.runs.push({ ms: null, error: e instanceof Error ? e.message : String(e) });
        out.summary.failedRuns++;
      }
    }
    row.peakRssMb = runner.stats.peakRssMb;
  }
  const sorted = [...times].sort((a, b) => a - b);
  out.summary.medianMs = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
  out.summary.maxMs = sorted.length ? sorted[sorted.length - 1] : null;
  const peaks = out.files.map((f) => f.peakRssMb).filter((x): x is number => x !== null);
  out.summary.peakRssMb = peaks.length ? Math.max(...peaks) : null;
  // Ölçülebilir payda yoksa doğruluk yazılmaz
  out.summary.accuracyPct = checked ? Math.round((100 * correct) / checked) : null;
  return out;
}

if (require.main === module) {
  const dir = arg('dir', path.join(__dirname, '../../test/fixtures'));
  void bench({ dir, runs: Number(arg('runs', '3')), concurrency: Number(arg('concurrency', '1')), maxRssMb: Number(arg('max-rss', '700')), timeoutMs: Number(arg('timeout', '60000')), minFreeMb: Number(arg('min-free', '800')) }).then((r) => {
    const outFile = arg('out', '');
    if (outFile) writeFileSync(outFile, JSON.stringify(r, null, 2));
    console.log(JSON.stringify(r.summary));
    console.log(`Dosya: ${r.files.length}, boş bellek önce ${r.host.memAvailBeforeMb ?? '?'} MB, en düşük ${r.host.memAvailMinMb ?? '?'} MB`);
  });
}
