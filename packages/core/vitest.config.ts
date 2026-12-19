import { defineConfig } from 'vitest/config';

// Paket 10.1: TEST_NOW verilirse saat kaydırılır (takvim determinizmi denetimi); verilmezse etkisiz
export default defineConfig({ test: { setupFiles: ['test/clock-shift.ts'] } });
