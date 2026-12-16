/**
 * Paket 08 — sentetik belge görüntüleri (Z raporu, POS gün sonu, fişler, fatura). GERÇEK BELGE DEĞİLDİR.
 * Chromium ile düz beyaz zemin + eş aralıklı yazı olarak çizilir; okuma motorunun alan çıkarımını sınamak için.
 * Gerçek fotoğraf koşulları (eğik, buruşuk, termal kağıt solması, gölge) burada yoktur: sonuçlar gerçek doğruluk değildir.
 *   node apps/api/test/fixtures/sentetik/uret.cjs
 */
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const docs = [
  {
    name: 'z-raporu',
    lines: ['SENTETIK KAFE LTD. STI.', 'Z RAPORU', 'TARIH 17.12.2026  SAAT 23:41', 'Z NO: 0187', 'FIS ADEDI 214', 'BRUT SATIS     88.600,00', 'IADE              350,00', 'NET TOPLAM     88.250,00', 'KDV %10         8.022,73', 'KUMULATIF TOPLAM 4.512.300,00'],
    expected: { date: '2026-12-17', time: '23:41', reportNo: '187', count: '214', gross: '88600.00', refund: '350.00', net: '88250.00' },
    kind: 'Z_RAPORU',
  },
  {
    name: 'pos-gun-sonu',
    lines: ['ORNEK BANKA', 'UYE ISYERI NO 000123456', 'TERMINAL NO: PA781234', 'GUN SONU RAPORU', '17/12/2026 23:55:10', 'BATCH NO 42', 'SATIS ADEDI 61', 'TOPLAM SATIS   32.600,00', 'IPTAL             100,00', 'NET TUTAR      32.500,00'],
    expected: { date: '2026-12-17', time: '23:55', terminal: '1234', reportNo: '42', count: '61', net: '32500.00' },
    kind: 'POS_SLIP',
  },
  {
    name: 'fis-temizlik-binlik',
    lines: ['ORNEK TEMIZLIK TIC. LTD. STI.', 'VKN 1234567890', 'TARIH 17.12.2026 SAAT 10:15', 'FIS NO 0042', 'TEMIZLIK MALZEMESI   1.250,00', 'TOPLAM              1.250,00', 'NAKIT               1.250,00'],
    expected: { vendorName: 'ORNEK TEMIZLIK', taxId: '1234567890', date: '2026-12-17', time: '10:15', documentNo: '0042', total: '1250.00', paymentMethod: 'CASH' },
    kind: 'FIS',
  },
  {
    name: 'fis-temizlik-duz',
    lines: ['ORNEK TEMIZLIK TIC. LTD. STI.', 'VKN 1234567890', 'TARIH 17.12.2026 SAAT 10:16', 'FIS NO 0043', 'TEMIZLIK MALZEMESI   1250,00', 'TOPLAM              1250,00', 'KREDI KARTI         1250,00'],
    expected: { vendorName: 'ORNEK TEMIZLIK', date: '2026-12-17', time: '10:16', documentNo: '0043', total: '1250.00', paymentMethod: 'CARD' },
    kind: 'FIS',
  },
  {
    name: 'fis-coklu-kdv',
    lines: ['ORNEK MARKET GIDA LTD. STI.', 'TARIH 17.12.2026 SAAT 12:02', 'FIS NO 0107', 'SU %1                  10,00', 'DETERJAN %20          100,00', 'INDIRIM                 5,00', 'KDV %1                  0,10', 'KDV %20                16,67', 'TOPKDV                 16,77', 'TOPLAM                105,00', 'NAKIT                  50,00', 'KREDI KARTI            55,00'],
    expected: { date: '2026-12-17', time: '12:02', documentNo: '0107', total: '105.00', vatTotal: '16.77' },
    kind: 'FIS',
  },
  {
    name: 'fatura-hizmet',
    lines: ['ORNEK BAKIM ONARIM TIC. LTD. STI.', 'VKN 1234567890', 'FATURA NO ABC2026000000123', 'TARIH 16.12.2026', 'KLIMA BAKIM HIZMETI   2.000,00', 'KDV %20                 400,00', 'GENEL TOPLAM          2.400,00'],
    expected: { taxId: '1234567890', documentNo: 'ABC2026000000123', date: '2026-12-16', total: '2400.00', vatTotal: '400.00' },
    kind: 'FATURA',
  },
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 640, height: 900 }, deviceScaleFactor: 1 });
  for (const d of docs) {
    const html = `<!doctype html><html><body style="margin:0;background:#fff"><pre style="font:28px/1.45 'DejaVu Sans Mono',monospace;color:#111;padding:32px;margin:0;width:576px">${d.lines.join('\n')}</pre></body></html>`;
    await page.setContent(html);
    const el = await page.$('pre');
    await el.screenshot({ path: path.join(__dirname, `${d.name}.jpg`), type: 'jpeg', quality: 85 });
    fs.writeFileSync(path.join(__dirname, `${d.name}.expected.json`), JSON.stringify({ kind: d.kind, ...d.expected }, null, 0) + '\n');
  }
  await browser.close();
  console.log(`${docs.length} sentetik belge üretildi`);
})();
