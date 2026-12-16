import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../src/config';
import { createApp } from '../src/bootstrap';
import { ownerClient } from '../src/seed/owner-client';
import { seedPilot, seedSecondTenant, DEMO_PASSWORD } from '../src/seed/seed';

export const OWNER_URL = process.env.TEST_DATABASE_OWNER_URL ?? 'postgresql://finans_owner:dev_owner_pw@localhost:5432/finans_test';
export const APP_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://finans_app:dev_app_pw@localhost:5432/finans_test';

export async function makeApp(extra: Record<string, string> = {}): Promise<NestExpressApplication> {
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_SECRET: 'test-secret-test-secret-test-secret-123', DB_POOL_MAX: '4', ...extra } as NodeJS.ProcessEnv);
  const app = await createApp(config);
  await app.init();
  return app;
}

export const owner = () => ownerClient(OWNER_URL);

/** Her senaryo kendi sentetik müşterisinde, birbirinden bağımsız çalışır */
export async function freshTenant(label = 't') {
  const db = owner();
  const slug = `${label}-${randomUUID().slice(0, 8)}`;
  const seeded = await seedPilot(db, { slug, withLedger: false, from: '2026-10-01', to: '2026-11-30' });
  const accounts = await db.moneyAccount.findMany({ where: { tenantId: seeded.tenantId } });
  const branches = await db.branch.findMany({ where: { tenantId: seeded.tenantId } });
  const activities = await db.activity.findMany({ where: { tenantId: seeded.tenantId } });
  const leases = await db.leaseContract.findMany({ where: { tenantId: seeded.tenantId } });
  return { db, slug, ...seeded, accounts, branches, activities, leases };
}

export async function secondTenant() {
  const db = owner();
  const slug = `ikinci-${randomUUID().slice(0, 8)}`;
  return { slug, ...(await seedSecondTenant(db, slug)), db };
}

export async function login(app: NestExpressApplication, email: string, password = DEMO_PASSWORD) {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post('/api/auth/giris').send({ email, password });
  if (r.status !== 200) throw new Error(`Giriş başarısız ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  return agent;
}

export const key = () => randomUUID();
