import { defineConfig, devices } from '@playwright/test';

/**
 * Uçtan uca testler sentetik geliştirme verisiyle çalışır (pnpm db:reset-dev).
 * API (4000) ve web (3000) ayakta olmalı: `pnpm dev` veya üretim derlemesi.
 * Yerel Chrome yoksa: npx playwright install chromium
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000',
    locale: 'tr-TR',
    timezoneId: 'Europe/Istanbul',
    screenshot: 'only-on-failure',
    launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : undefined,
  },
  projects: [
    { name: 'masaustu', testIgnore: /\.mobil\.spec\.ts$/, use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobil', use: { ...devices['Pixel 7'], viewport: { width: 375, height: 812 } } },
  ],
});
