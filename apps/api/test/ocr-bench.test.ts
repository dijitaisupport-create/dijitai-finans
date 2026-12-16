/** Paket 06/A6: OCR performans ölçümü. Veritabanı kullanmaz; uygulamadaki kontrollü okuyucuyla aynı sınırlar. */
import { mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bench } from '../src/scripts/ocr-bench';

const fixture = path.join(__dirname, 'fixtures/fis-sentetik.jpg');
const fakeText = `const c=[];process.stdin.on('data',d=>c.push(d));process.stdin.on('end',()=>process.stdout.write(JSON.stringify({text:'ORNEK GIDA LTD\\nVKN 1234567890\\nFIS NO: 0042\\nTARIH 14.12.2026\\nTOPLAM 120,00'})))`;

describe('OCR ölçümü', () => {
  it('süre, bellek ve alan doğruluğunu ölçer; beklenen dosya yoksa doğruluk yazılmaz', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ocrb-'));
    copyFileSync(fixture, path.join(dir, 'a.jpg'));
    copyFileSync(fixture, path.join(dir, 'b.jpg'));
    writeFileSync(path.join(dir, 'a.expected.json'), JSON.stringify({ taxId: '1234567890', documentNo: '0042', vendorName: 'ORNEK GIDA', date: '2026-12-15' }));
    const r = await bench({ dir, runs: 2, concurrency: 1, maxRssMb: 400, timeoutMs: 5000, minFreeMb: 0, script: fakeText });
    expect(r.summary).toMatchObject({ okRuns: 4, failedRuns: 0, stoppedForMemory: false });
    expect(r.files[0].accuracy).toEqual({ checked: 4, correct: 3 }); // tarih bilerek yanlış beklendi
    expect(r.files[1].accuracy).toBeNull();
    expect(r.summary.accuracyPct).toBe(75);
    expect(JSON.stringify(r)).not.toContain('1234567890'); // sonuçta belge metni yok
  });

  it('boş bellek sınırın altındaysa okumadan durur', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ocrb-'));
    copyFileSync(fixture, path.join(dir, 'a.jpg'));
    const r = await bench({ dir, runs: 3, concurrency: 1, maxRssMb: 400, timeoutMs: 5000, minFreeMb: 800, freeMb: () => 500, script: fakeText });
    expect(r.summary).toMatchObject({ okRuns: 0, stoppedForMemory: true, accuracyPct: null, medianMs: null });
  });

  it('bellek tavanı aşılırsa okuma durdurulur ve hata kaydedilir', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ocrb-'));
    copyFileSync(fixture, path.join(dir, 'a.jpg'));
    const hog = `const a=[];setInterval(()=>a.push(Buffer.alloc(20*1024*1024,1)),20);process.stdin.resume()`;
    const r = await bench({ dir, runs: 1, concurrency: 1, maxRssMb: 120, timeoutMs: 10000, minFreeMb: 0, script: hog });
    expect(r.summary.failedRuns).toBe(1);
    expect(r.files[0].runs[0].error).toMatch(/bellek sınırını aştı/);
  });
});
