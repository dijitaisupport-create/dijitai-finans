/**
 * Kullanım (sunucuda, migrate.env ile — sahip rolü gerekir, çünkü uygulama rolü müşteri oluşturamaz):
 *   set -a; . /etc/dijitai-finans/migrate.env; set +a
 *   node dist/admin/provision-cli.js --tenant "Müşteri adı" --slug kisa-ad --group "Grup adı" --email kisi@alan.tr --name "Ad Soyad"
 * Parola komut satırından değil, standart girdiden okunur (ekrana ve geçmişe yazılmaz):
 *   read -rs P && printf '%s\n' "$P" | node dist/admin/provision-cli.js ...; unset P
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { provisionTenant } from './provision';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function readStdinLine(): Promise<string> {
  if (process.stdin.isTTY) throw new Error('Parolayı standart girdiden verin (bkz. dosya başındaki kullanım)');
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.split(/\r?\n/)[0];
}

async function main() {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error('DATABASE_OWNER_URL gerekli (migrate.env)');
  const password = await readStdinLine();
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 2 }) });
  try {
    const r = await provisionTenant(db, {
      tenantName: arg('tenant'),
      slug: arg('slug'),
      groupName: arg('group'),
      admin: { email: arg('email'), name: arg('name'), password },
    });
    console.log(`Müşteri açıldı. tenant=${r.tenantId} yönetici=${r.adminId}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e: unknown) => {
  const msg =
    e && typeof e === 'object' && 'issues' in e
      ? (e as { issues: { path: (string | number)[]; message: string }[] }).issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
      : e instanceof Error
        ? e.message
        : String(e);
  console.error(`Hata: ${msg}`);
  process.exit(1);
});
