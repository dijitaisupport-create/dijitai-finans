import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

/** Yalnız geliştirme/test: migration sahibi rolüyle bağlanır (RLS sahibi için uygulanmaz) */
export function ownerClient(url = process.env.DATABASE_OWNER_URL): PrismaClient {
  if (!url) throw new Error('DATABASE_OWNER_URL gerekli');
  if (process.env.NODE_ENV === 'production') throw new Error('Sentetik veri üretimde çalıştırılamaz');
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 4 }) });
}
