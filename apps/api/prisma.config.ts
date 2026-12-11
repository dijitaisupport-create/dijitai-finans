import { defineConfig } from 'prisma/config';

// Migration'lar sahip rolüyle (DATABASE_OWNER_URL) çalışır; uygulama kısıtlı rolle bağlanır.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_OWNER_URL ?? '' },
});
