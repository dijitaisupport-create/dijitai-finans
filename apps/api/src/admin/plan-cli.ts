/**
 * Paket 10 — müşteri lisansı ve kotaları (sunucuda, migrate.env ile; sahip rolü gerekir, uygulama rolü yalnız okur).
 *   set -a; . /etc/dijitai-finans/migrate.env; set +a
 *   node dist/admin/plan-cli.js --slug kisa-ad                       # durumu göster
 *   node dist/admin/plan-cli.js --slug kisa-ad --plan "Pilot" --isletme 5 --sube 12 --kullanici 10 --personel 100 --belge-mb 2048 --bitis 2027-12-31
 * Bir sınırı kaldırmak için değer olarak "yok" verin (ör. --sube yok). Verilmeyen alan değişmez.
 * Sınır yalnız yeni kayıt açmayı engeller; var olan kayıtlar silinmez, kapatılmaz.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { setTenantPlan, tenantPlanStatus } from './plan';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error('DATABASE_OWNER_URL gerekli (migrate.env)');
  const slug = arg('slug');
  if (!slug) throw new Error('--slug gerekli');
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 2 }) });
  try {
    const changes = { planName: arg('plan'), maxBusinesses: arg('isletme'), maxBranches: arg('sube'), maxActiveUsers: arg('kullanici'), maxActiveEmployees: arg('personel'), maxDocumentMb: arg('belge-mb'), validUntil: arg('bitis'), note: arg('not') };
    if (Object.values(changes).some((v) => v !== undefined)) await setTenantPlan(db, slug, changes);
    const st = await tenantPlanStatus(db, slug);
    for (const r of st) console.log(`${r.label.padEnd(18)} ${String(r.used).padStart(6)} / ${r.limit ?? 'sınırsız'}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
