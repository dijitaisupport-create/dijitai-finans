import { DEFAULT_INCOME_SOURCES, defaultCategoryRows } from '../expenses/defaults';
import { z } from 'zod';
import { PrismaClient } from '../generated/prisma/client';
import { hashPassword } from '../auth/password';
import { ROLE_DEFAULT_PERMISSIONS } from '../auth/context';

/**
 * Yeni müşteri (tenant) ve ilk merkez yöneticisini açar. Üretimde de kullanılır; sentetik veri üretmez.
 * - Tek işlemde çalışır: herhangi bir hata olursa hiçbir kayıt kalmaz.
 * - Aynı kısa ad veya e-posta zaten varsa reddeder (mevcut veriye dokunmaz).
 * - İşletme, şube, hesap ve hukuki bilgi oluşturmaz: bunlar uygulamada doğrulanmış bilgiyle girilir.
 * - Yalnız standart faaliyet türlerini (Kafe, Otopark, Kira geliri, Diğer) tanımlar.
 */
export const ProvisionInput = z.object({
  tenantName: z.string().trim().min(2).max(120),
  slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, 'Kısa ad yalnız küçük harf, rakam ve tire içermeli (3-40 karakter)'),
  groupName: z.string().trim().min(2).max(120),
  admin: z.object({
    email: z.string().trim().toLowerCase().email(),
    name: z.string().trim().min(2).max(120),
    password: z.string().min(12, 'Parola en az 12 karakter olmalı').max(200),
  }),
});
export type ProvisionInput = z.infer<typeof ProvisionInput>;

export const DEFAULT_ACTIVITIES: [string, string][] = [
  ['CAFE', 'Kafe'],
  ['PARKING', 'Otopark'],
  ['RENTAL', 'Kira geliri'],
  ['OTHER', 'Diğer faaliyet'],
];

/** Sentetik/test hesaplarının üretimde açılmasını önler */
function assertNotTestIdentity(input: ProvisionInput) {
  if (/\.test$|@example\.|sentetik/i.test(input.admin.email) || /sentetik/i.test(input.slug)) {
    throw new Error('Test veya sentetik kimlik bilgisiyle müşteri açılamaz');
  }
  if (input.admin.password === process.env.SEED_PASSWORD || input.admin.password === 'Dijitai-Demo-2026!') {
    throw new Error('Geliştirme parolası kullanılamaz');
  }
}

export async function provisionTenant(db: PrismaClient, raw: unknown, opts: { allowTestIdentity?: boolean } = {}) {
  const input = ProvisionInput.parse(raw);
  if (!opts.allowTestIdentity) assertNotTestIdentity(input);
  const passwordHash = await hashPassword(input.admin.password);
  return db.$transaction(async (tx) => {
    if (await tx.tenant.findUnique({ where: { slug: input.slug } })) throw new Error(`"${input.slug}" kısa adlı müşteri zaten var`);
    if (await tx.user.findUnique({ where: { email: input.admin.email } })) throw new Error('Bu e-posta adresiyle bir kullanıcı zaten var');
    const tenant = await tx.tenant.create({ data: { name: input.tenantName, slug: input.slug } });
    const group = await tx.group.create({ data: { tenantId: tenant.id, name: input.groupName } });
    for (const [code, name] of DEFAULT_ACTIVITIES) await tx.activity.create({ data: { tenantId: tenant.id, code, name } });
    await tx.expenseCategory.createMany({ data: defaultCategoryRows(tenant.id) });
    await tx.incomeSource.createMany({ data: DEFAULT_INCOME_SOURCES.map((name) => ({ tenantId: tenant.id, name })) });
    const admin = await tx.user.create({
      data: { tenantId: tenant.id, email: input.admin.email, name: input.admin.name, role: 'CENTER_ADMIN', passwordHash, permissions: ROLE_DEFAULT_PERMISSIONS.CENTER_ADMIN },
    });
    await tx.auditLog.create({ data: { tenantId: tenant.id, userId: null, action: 'tenant.provision', entity: 'tenant', entityId: tenant.id, data: { groupId: group.id, adminId: admin.id } } });
    return { tenantId: tenant.id, groupId: group.id, adminId: admin.id };
  });
}
