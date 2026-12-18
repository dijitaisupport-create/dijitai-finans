import type { PrismaClient } from '../generated/prisma/client';

const NUM = ['maxBusinesses', 'maxBranches', 'maxActiveUsers', 'maxActiveEmployees', 'maxDocumentMb'] as const;
const LABEL: Record<(typeof NUM)[number], string> = { maxBusinesses: 'İşletme', maxBranches: 'Şube', maxActiveUsers: 'Etkin kullanıcı', maxActiveEmployees: 'Etkin personel', maxDocumentMb: 'Belge alanı (MB)' };

type Changes = Partial<Record<(typeof NUM)[number] | 'planName' | 'validUntil' | 'note', string | undefined>>;

/** Sahip rolüyle (RLS dışı) çalışır; yalnız sunucu komutu kullanır. Her değişiklik denetim kaydına yazılır. */
export async function setTenantPlan(db: PrismaClient, slug: string, c: Changes) {
  const t = await db.tenant.findUnique({ where: { slug } });
  if (!t) throw new Error(`"${slug}" kısa adlı müşteri yok`);
  const data: Record<string, unknown> = {};
  for (const k of NUM) {
    const v = c[k];
    if (v === undefined) continue;
    if (v === 'yok') data[k] = null;
    else if (/^\d{1,7}$/.test(v)) data[k] = Number(v);
    else throw new Error(`${LABEL[k]} için sayı veya "yok" yazın`);
  }
  if (c.planName !== undefined) data.planName = c.planName === 'yok' ? null : c.planName.slice(0, 60);
  if (c.note !== undefined) data.note = c.note === 'yok' ? null : c.note.slice(0, 300);
  if (c.validUntil !== undefined) {
    if (c.validUntil === 'yok') data.validUntil = null;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(c.validUntil)) data.validUntil = new Date(`${c.validUntil}T00:00:00Z`);
    else throw new Error('Bitiş tarihi YYYY-AA-GG biçiminde olmalı');
  }
  await db.$transaction(async (tx) => {
    const before = await tx.tenantPlan.findUnique({ where: { tenantId: t.id } });
    await tx.tenantPlan.upsert({ where: { tenantId: t.id }, create: { tenantId: t.id, ...data, updatedAt: new Date() }, update: { ...data, updatedAt: new Date() } });
    await tx.auditLog.create({ data: { tenantId: t.id, userId: null, action: 'tenant.plan', entity: 'tenant', entityId: t.id, data: JSON.parse(JSON.stringify({ before, after: data })) } });
  });
}

export async function tenantPlanStatus(db: PrismaClient, slug: string) {
  const t = await db.tenant.findUnique({ where: { slug } });
  if (!t) throw new Error(`"${slug}" kısa adlı müşteri yok`);
  const p = await db.tenantPlan.findUnique({ where: { tenantId: t.id } });
  const w = { tenantId: t.id };
  const docs = await db.document.aggregate({ where: w, _sum: { size: true } });
  const used = {
    maxBusinesses: await db.business.count({ where: w }),
    maxBranches: await db.branch.count({ where: w }),
    maxActiveUsers: await db.user.count({ where: { ...w, status: 'ACTIVE' } }),
    maxActiveEmployees: await db.employee.count({ where: { ...w, active: true } }),
    maxDocumentMb: Math.ceil((docs._sum.size ?? 0) / (1024 * 1024)),
  };
  return NUM.map((k) => ({ key: k, label: LABEL[k], used: used[k], limit: p?.[k] ?? null }));
}
