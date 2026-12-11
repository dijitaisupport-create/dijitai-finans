import { execSync } from 'node:child_process';
import { Client } from 'pg';

/** Gerçek, izole PostgreSQL test veritabanı (finans_test) her koşuda sıfırdan kurulur */
export default async function setup() {
  const owner = process.env.TEST_DATABASE_OWNER_URL ?? 'postgresql://finans_owner:dev_owner_pw@localhost:5432/finans_test';
  const url = new URL(owner);
  const db = url.pathname.slice(1);
  if (!db.endsWith('_test')) throw new Error('Test veritabanı adı _test ile bitmeli');
  const admin = new URL(owner);
  admin.pathname = '/postgres';
  const c = new Client({ connectionString: admin.toString() });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
  await c.query(`CREATE DATABASE "${db}"`);
  await c.end();
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_OWNER_URL: owner } });
  process.env.DATABASE_OWNER_URL = owner;
}
