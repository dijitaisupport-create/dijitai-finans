import { Injectable, OnModuleDestroy, Inject } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from '../generated/prisma/client';
import { AppConfig, CONFIG } from '../config';

export type Tx = Prisma.TransactionClient;

export interface TenantContext {
  tenantId: string;
  userId?: string | null;
}

@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly client: PrismaClient;

  constructor(@Inject(CONFIG) config: AppConfig) {
    const adapter = new PrismaPg({ connectionString: config.DATABASE_URL, max: config.DB_POOL_MAX });
    this.client = new PrismaClient({ adapter });
  }

  /**
   * Her istek işlem kapsamlı müşteri bağlamıyla çalışır. set_config(..., true)
   * yalnız bu işlem için geçerlidir; bağlantı havuza döndüğünde bağlam taşınmaz.
   */
  async tx<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>, opts?: { isolation?: Prisma.TransactionIsolationLevel; timeoutMs?: number }): Promise<T> {
    return this.client.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true)`;
        return fn(tx);
      },
      { isolationLevel: opts?.isolation, timeout: opts?.timeoutMs ?? 20000, maxWait: 10000 },
    );
  }

  /** Müşteri bağlamı olmadan yalnız giriş fonksiyonu çağrılabilir */
  async findUserForLogin(email: string) {
    const rows = await this.client.$queryRaw<
      { id: string; tenantId: string; passwordHash: string; role: string; status: string; scopeVersion: number }[]
    >`SELECT * FROM auth_find_user(${email})`;
    return rows[0] ?? null;
  }

  async onModuleDestroy() {
    await this.client.$disconnect();
  }
}
