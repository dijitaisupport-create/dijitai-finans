/** Yalnız yerel geliştirme/test veritabanını sıfırlar. Hedef localhost üzerinde ve adı "_dev" veya "_test" ile bitmeli. */
import { execSync } from 'node:child_process';
import { Client } from 'pg';

async function main() {
  const url = new URL(process.env.DATABASE_OWNER_URL ?? '');
  const db = url.pathname.slice(1);
  if (process.env.NODE_ENV === 'production' || !/_(dev|test)$/.test(db) || !['localhost', '127.0.0.1'].includes(url.hostname)) {
    console.error(`Reddedildi: yalnız localhost üzerindeki *_dev/*_test veritabanı sıfırlanabilir (hedef: ${db})`);
    process.exit(1);
  }
  const admin = new URL(url.toString());
  admin.pathname = '/postgres';
  const c = new Client({ connectionString: admin.toString() });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
  await c.query(`CREATE DATABASE "${db}"`);
  await c.end();
  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: process.env });
  if (process.argv.includes('--seed')) execSync('npx tsx src/seed/seed.ts', { stdio: 'inherit', env: process.env });
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
