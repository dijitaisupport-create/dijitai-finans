/**
 * Paket 09.14: ayrı okuma servisi (isteğe bağlı). OCR_MODE=worker iken API okuma işlerini işlemez; bu süreç kuyruktaki
 * işleri sırayla işler. Kendi systemd biriminde ayrı bellek tavanıyla çalışır (deploy/systemd/dijitai-finans-ocr.service),
 * böylece okuma API servisinin 768 MB sınırını paylaşmaz. HTTP portu açmaz. Kira (ocr_control) sayesinde API ile aynı
 * anda çalışsa bile sunucu genelinde tek okuma yapılır.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { AppConfig, CONFIG, loadConfig } from './config';
import { PrismaService } from './common/prisma.service';
import { OcrService } from './documents/ocr.service';

async function main() {
  const config: AppConfig = { ...loadConfig(), NOTIFY_SCHEDULER: 'off' };
  @Module({ providers: [{ provide: CONFIG, useValue: config }, PrismaService, OcrService] })
  class OcrWorkerModule {}
  const app = await NestFactory.createApplicationContext(OcrWorkerModule, { logger: ['error', 'warn', 'log'] });
  app.enableShutdownHooks();
  const ocr = app.get(OcrService);
  if (config.OCR_ENABLED !== 'on') console.log('OCR_ENABLED=off: okuma servisi bekliyor, iş işlemez');
  console.log(`Dijitai Finans okuma servisi çalışıyor (eşzamanlı ${config.OCR_CONCURRENCY}, bellek tavanı ${config.OCR_MAX_RSS_MB} MB)`);
  let stop = false;
  process.on('SIGTERM', () => (stop = true));
  while (!stop) {
    if (config.OCR_ENABLED === 'on') await ocr.tick().catch((e: unknown) => console.error(e instanceof Error ? e.message : e));
    await new Promise((r) => setTimeout(r, 10_000));
  }
  await app.close();
}
main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
