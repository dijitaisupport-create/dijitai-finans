/**
 * Yalnız yerel uçtan uca testler: boş (yeni kurulmuş) bir sentetik müşteri açar ve yönetici e-postasını yazar.
 * Kurulum rehberi testi bunu kullanır. Üretimde ve localhost dışı veritabanında reddedilir.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { provisionTenant } from '../admin/provision';

async function main() {
  const url = new URL(process.env.DATABASE_OWNER_URL ?? '');
  if (process.env.NODE_ENV === 'production' || !/_(dev|test)$/.test(url.pathname) || !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error('Reddedildi: yalnız localhost üzerindeki *_dev/*_test veritabanı');
  }
  const slug = `e2e-bos-${Date.now().toString(36)}`;
  const email = `yonetici@${slug}.test`;
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString(), max: 1 }) });
  try {
    await provisionTenant(db, { tenantName: 'Boş sentetik müşteri', slug, groupName: 'Boş sentetik grup', admin: { email, name: 'Kurulum Deneme', password: process.env.E2E_PASSWORD ?? 'Kurulum-Deneme-2026' } }, { allowTestIdentity: true });
    process.stdout.write(email);
  } finally {
    await db.$disconnect();
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
