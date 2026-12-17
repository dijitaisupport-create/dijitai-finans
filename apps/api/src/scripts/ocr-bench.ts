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
import { availableMb, OcrRunner, type PrepMethod } from '../documents/ocr-runner';

type Fields = Partial<Record<'vendorName' | 'taxId' | 'documentNo' | 'date' | 'time' | 'total' | 'vatTotal' | 'paymentMethod' | 'reportNo' | 'terminal' | 'gross' | 'refund' | 'net' | 'count', string>> & { kind?: string };

/** Paket 08: belge türüne göre okunan alanlar (fiş/fatura: extractReceipt; Z/POS: extractZPos). Metin sonuç dosyasına yazılmaz. */
export function readFields(text: string, kind?: string): Fields {
  if (kind === 'Z_RAPORU' || kind === 'POS_SLIP') {
    const z = core.extractZPos(text, kind as core.DocType);
    const v = (x: { value: string | number | null }) => (x.value === null ? undefined : String(x.value));
    return { date: v(z.fields.date), time: v(z.fields.time), reportNo: v(z.fields.reportNo), terminal: v(z.fields.terminal), gross: v(z.fields.gross), refund: v(z.fields.refund), net: v(z.fields.net), count: v(z.fields.count) };
  }
  const x = core.extractReceipt(text);
  return { vendorName: x.vendorName.value ?? undefined, taxId: x.taxId.value ?? undefined, documentNo: x.documentNo.value ?? undefined, date: x.date.value ?? undefined, time: x.time.value ?? undefined, total: x.total.value ?? undefined, vatTotal: x.vatTotal.value ?? undefined, paymentMethod: x.paymentMethod.value ?? undefined };
}
const fieldOk = (k: string, got: string | undefined, want: string) => (k === 'vendorName' ? core.normText(got ?? '').includes(core.normText(want)) : got === want);

/** --dist: derlenmiş okuma alt süreci (tsx yükü olmadan; bellek ve süre ölçümü üretimdeki gibi) */
function distChild(): string | undefined {
  if (!process.argv.includes('--dist')) return undefined;
  const f = path.join(__dirname, '../../dist/documents/ocr-child.js');
  if (!existsSync(f)) throw new Error('Önce derleyin: pnpm build');
  return f;
}

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

export interface BenchResult {
  startedAt: string;
  host: { memAvailBeforeMb: number | null; memAvailMinMb: number | null; cpus: number };
  limits: { concurrency: number; timeoutMs: number; maxRssMb: number; minFreeMb: number };
  files: { file: string; runs: { ms: number | null; error: string | null }[]; peakRssMb: number | null; fieldsFound: string[]; accuracy: { checked: number; correct: number } | null }[];
  fieldStats: Record<string, { checked: number; correct: number }>;
  summary: { okRuns: number; failedRuns: number; medianMs: number | null; maxMs: number | null; peakRssMb: number | null; accuracyPct: number | null; stoppedForMemory: boolean };
}

export async function bench(opts: { dir: string; runs: number; concurrency: number; maxRssMb: number; timeoutMs: number; minFreeMb: number; freeMb?: () => number | null; script?: string; method?: PrepMethod; childFile?: string }): Promise<BenchResult> {
  const free = opts.freeMb ?? availableMb;
  const files = readdirSync(opts.dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
  const limits = { concurrency: opts.concurrency, timeoutMs: opts.timeoutMs, maxRssMb: opts.maxRssMb, minFreeMb: opts.minFreeMb, maxPixels: 16_000_000 };
  const out: BenchResult = { startedAt: new Date().toISOString(), host: { memAvailBeforeMb: free(), memAvailMinMb: null, cpus: (await import('node:os')).cpus().length }, limits: { concurrency: limits.concurrency, timeoutMs: limits.timeoutMs, maxRssMb: limits.maxRssMb, minFreeMb: limits.minFreeMb }, files: [], fieldStats: {}, summary: { okRuns: 0, failedRuns: 0, medianMs: null, maxMs: null, peakRssMb: null, accuracyPct: null, stoppedForMemory: false } };
  const times: number[] = [];
  let checked = 0;
  let correct = 0;
  outer: for (const f of files) {
    const image = readFileSync(path.join(opts.dir, f));
    const expPath = path.join(opts.dir, f.replace(/\.[^.]+$/, '.expected.json'));
    const expected: Fields | null = existsSync(expPath) ? (JSON.parse(readFileSync(expPath, 'utf8')) as Fields) : null;
    const runner = new OcrRunner(limits, { freeMb: free, script: opts.script, childFile: opts.childFile });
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
        const text = await runner.run(image, { method: opts.method });
        const ms = Date.now() - t0;
        times.push(ms);
        row.runs.push({ ms, error: null });
        out.summary.okRuns++;
        if (i === 0) {
          const got = readFields(text, expected?.kind);
          row.fieldsFound = Object.entries(got).filter(([, v]) => v).map(([k]) => k);
          if (expected) {
            const keys = Object.keys(expected).filter((k) => k !== 'kind') as (keyof Fields)[];
            let okN = 0;
            for (const k of keys) {
              const good = fieldOk(k, got[k] as string | undefined, String(expected[k]));
              const st = (out.fieldStats[k] ??= { checked: 0, correct: 0 });
              st.checked++;
              if (good) {
                st.correct++;
                okN++;
              }
            }
            row.accuracy = { checked: keys.length, correct: okN };
            checked += keys.length;
            correct += okN;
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

/**
 * Eşzamanlı ölçüm: N belge aynı anda (her biri ayrı süreçte, uygulamadaki sınırlarla). Duvar saati süresi ve
 * süreçlerin tepe bellek toplamı (aynı anda çalıştıkları varsayımıyla üst sınır) raporlanır.
 */
export async function benchParallel(opts: { dir: string; n: number; maxRssMb: number; timeoutMs: number; minFreeMb: number }) {
  const files = readdirSync(opts.dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort().slice(0, opts.n);
  const before = availableMb();
  if (before !== null && before < opts.minFreeMb) return { stoppedForMemory: true, before };
  const limits = { concurrency: 1, timeoutMs: opts.timeoutMs, maxRssMb: opts.maxRssMb, minFreeMb: opts.minFreeMb, maxPixels: 16_000_000 };
  const runners = files.map(() => new OcrRunner(limits, { freeMb: availableMb }));
  const t0 = Date.now();
  const res = await Promise.allSettled(files.map((f, i) => runners[i].run(readFileSync(path.join(opts.dir, f)))));
  const wallMs = Date.now() - t0;
  const peaks = runners.map((r) => r.stats.peakRssMb ?? 0);
  return { docs: files.length, ok: res.filter((r) => r.status === 'fulfilled').length, wallMs, peakRssEachMb: peaks, peakRssSumMb: peaks.reduce((a, b) => a + b, 0), memAvailBeforeMb: before, memAvailAfterMb: availableMb() };
}

if (require.main === module && process.argv.includes('--parallel')) {
  const dir = arg('dir', path.join(__dirname, '../../test/fixtures'));
  void benchParallel({ dir, n: Number(arg('parallel', '3')), maxRssMb: Number(arg('max-rss', '700')), timeoutMs: Number(arg('timeout', '60000')), minFreeMb: Number(arg('min-free', '800')) }).then((r) => console.log(JSON.stringify(r)));
} else if (require.main === module) {
  const dir = arg('dir', path.join(__dirname, '../../test/fixtures'));
  void bench({ dir, runs: Number(arg('runs', '3')), concurrency: Number(arg('concurrency', '1')), maxRssMb: Number(arg('max-rss', '700')), timeoutMs: Number(arg('timeout', '60000')), minFreeMb: Number(arg('min-free', '800')), method: arg('method', 'otomatik') as PrepMethod, childFile: distChild() }).then((r) => {
    const outFile = arg('out', '');
    if (outFile) writeFileSync(outFile, JSON.stringify(r, null, 2));
    console.log(JSON.stringify(r.summary));
    console.log(JSON.stringify(r.fieldStats));
    console.log(`Dosya: ${r.files.length}, boş bellek önce ${r.host.memAvailBeforeMb ?? '?'} MB, en düşük ${r.host.memAvailMinMb ?? '?'} MB`);
  });
}
