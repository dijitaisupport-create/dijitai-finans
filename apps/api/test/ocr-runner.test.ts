/**
 * Paket 05: kontrollü belge okuma. Ayrı süreç, sıra, zaman aşımı, bellek tavanı, boş bellek kontrolü ve çözünürlük
 * sınırı. Son test gerçek okuma motoruyla (yerel, Türkçe) sentetik bir fişi okur; belge dışarı gönderilmez.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as core from '@dijitai-finans/core';
import { OcrDeferred, OcrRejected, OcrRunner, imageSize } from '../src/documents/ocr-runner';

const LIMITS = { concurrency: 1, timeoutMs: 5000, maxRssMb: 400, minFreeMb: 0, maxPixels: 16_000_000 };
// En küçük geçerli PNG başlığı: 100×200
const png = (w = 100, h = 200) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const echo = `const c=[];process.stdin.on('data',d=>c.push(d));process.stdin.on('end',()=>{const n=Buffer.concat(c).length;setTimeout(()=>process.stdout.write(JSON.stringify({text:'boyut '+n})),150)})`;

describe('kontrollü okuma', () => {
  it('görüntü boyutu başlıktan okunur', () => {
    expect(imageSize(png(760, 1010))).toEqual({ width: 760, height: 1010 });
    expect(imageSize(readFileSync(path.join(__dirname, 'fixtures/fis-sentetik.jpg')))).toEqual({ width: 760, height: 1010 });
    expect(imageSize(Buffer.from('%PDF-1.4'))).toBeNull();
  });

  it('ayrı süreçte okur; eşzamanlılık sınırı aşılırsa sırayla bekler', async () => {
    const r = new OcrRunner(LIMITS, { script: echo });
    const t0 = Date.now();
    const out = await Promise.all([r.run(png()), r.run(png()), r.run(png())]);
    expect(out).toEqual(['boyut 33', 'boyut 33', 'boyut 33']);
    // Sırayla: en az 3 × 150 ms
    expect(Date.now() - t0).toBeGreaterThanOrEqual(450);
    expect(r.stats).toMatchObject({ done: 3, running: 0, waiting: 0, failed: 0 });
  });

  it('süre dolarsa süreç durdurulur', async () => {
    const r = new OcrRunner({ ...LIMITS, timeoutMs: 300 }, { script: 'setTimeout(()=>{}, 60000)' });
    await expect(r.run(png())).rejects.toThrow(/saniyede bitmedi/);
    expect(r.stats.failed).toBe(1);
  });

  it('bellek tavanı aşılırsa süreç durdurulur', async () => {
    const hog = 'const a=[];setInterval(()=>{a.push(Buffer.alloc(64*1024*1024,1))},20)';
    const r = new OcrRunner({ ...LIMITS, maxRssMb: 128 }, { script: hog });
    await expect(r.run(png())).rejects.toThrow(/bellek sınırını aştı/);
    expect(r.stats.peakRssMb).toBeGreaterThan(128);
  });

  it('sunucuda boş bellek azsa okuma ertelenir; çok büyük veya tanınmayan görüntü okunmaz', async () => {
    const r = new OcrRunner({ ...LIMITS, minFreeMb: 700 }, { script: echo, freeMb: () => 500 });
    await expect(r.run(png())).rejects.toBeInstanceOf(OcrDeferred);
    expect(r.stats.deferred).toBe(1);
    const big = new OcrRunner({ ...LIMITS, maxPixels: 1_000_000 }, { script: echo });
    await expect(big.run(png(4000, 3000))).rejects.toBeInstanceOf(OcrRejected);
    await expect(big.run(Buffer.from('MZ tanınmayan dosya'))).rejects.toBeInstanceOf(OcrRejected);
  });

  it('süreç hata verirse neden kaydedilir', async () => {
    const r = new OcrRunner(LIMITS, { script: 'process.stdin.resume();process.stdin.on("end",()=>{throw new Error("bozuk görüntü")})' });
    await expect(r.run(png())).rejects.toThrow(/Okuma süreci hata verdi/);
  });

  it('gerçek okuma motoru sentetik fişten alanları çıkarır', async () => {
    const r = new OcrRunner({ ...LIMITS, timeoutMs: 60000 });
    const text = await r.run(readFileSync(path.join(__dirname, 'fixtures/fis-sentetik.jpg')));
    const x = core.extractReceipt(text);
    expect(x.taxId.value).toBe('1234567890');
    expect(x.date.value).toBe('2026-12-14');
    expect(x.documentNo.value).toBe('0042');
    expect(x.vendorName.value).toMatch(/ORNEK GIDA/);
    expect(r.stats.peakRssMb).toBeGreaterThan(0);
  }, 90000);

  // Paket 09.2/09.4: ön işleme, PDF metin katmanı, taranmış PDF, HEIC. Orijinal belge değişmez.
  const SENT = (f: string) => readFileSync(path.join(__dirname, 'fixtures/sentetik', f));
  it('metin içeren PDF: OCR yapılmadan metin katmanı okunur', async () => {
    const r = new OcrRunner({ ...LIMITS, timeoutMs: 60000, maxRssMb: 700 });
    const o = await r.read(SENT('metin-fatura.pdf'));
    expect(o.prep?.method).toBe('pdf-metin');
    expect(o.text).toMatch(/FATURA NO: ABC2026000000123/);
    expect(core.validateDocument({ text: o.text, kind: 'FATURA' }).fields.find((f) => f.key === 'invoiceNo')).toMatchObject({ value: 'ABC2026000000123', status: 'OK' });
  }, 90000);

  it('taranmış PDF ve iPhone HEIC fotoğrafı görüntüye çevrilip okunur; orijinal tampon değişmez', async () => {
    const r = new OcrRunner({ ...LIMITS, timeoutMs: 90000, maxRssMb: 700 });
    const scanned = SENT('taranmis.pdf');
    const before = Buffer.from(scanned);
    const o = await r.read(scanned);
    expect(o.prep?.steps.join(' ')).toMatch(/Taranmış PDF: 1\/1 sayfa/);
    expect(o.text).toMatch(/ABC2026000000123/);
    expect(scanned.equals(before)).toBe(true);
    const h = await r.read(SENT('fis.heic'));
    expect(h.prep?.steps.join(' ')).toMatch(/HEIC/);
    expect(core.extractReceipt(h.text).date.value).toBe('2026-12-17');
  }, 180000);

  it('otomatik yöntem: özgün ve iyileştirilmiş kopyaları karşılaştırır, kalite raporu ve iyileştirilmiş görüntü döner', async () => {
    const r = new OcrRunner({ ...LIMITS, timeoutMs: 90000, maxRssMb: 700 });
    const o = await r.read(SENT('fis-coklu-kdv.jpg'), { method: 'otomatik', returnImage: true });
    expect(o.prep?.method).toMatch(/^otomatik \((yok|tam|temel)\)$/);
    expect(o.prep?.steps.join(' ')).toMatch(/Karşılaştırılan yöntemler/);
    expect(o.prep?.quality).toMatchObject({ ok: true });
    expect(o.lines.length).toBeGreaterThan(3);
    expect(o.image && Buffer.from(o.image, 'base64').subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))).toBe(true);
    expect(o.peakRssMb).toBeGreaterThan(0);
  }, 180000);
});
