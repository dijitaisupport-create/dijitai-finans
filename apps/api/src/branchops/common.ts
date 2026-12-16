import { ConflictException, ForbiddenException } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import type { AuthContext } from '../auth/context';

export const hhmm = (d: Date | null) => (d ? d.toISOString().slice(11, 16) : null);
export const timeOf = (s: string) => new Date(`1970-01-01T${s}:00.000Z`);

export async function branchHours(tx: Tx, branchId: string): Promise<core.DayHours[]> {
  const rows = await tx.branchHours.findMany({ where: { branchId }, orderBy: { weekday: 'asc' } });
  return rows.map((r) => ({ weekday: r.weekday, closed: r.closed, opensAt: hhmm(r.opensAt), closesAt: hhmm(r.closesAt) }));
}

export const DEFAULT_BRANCH_SETTING = { cashAccountId: null as string | null, autoApproveLimit: '0', dailyAutoLimit: null as string | null, documentRequiredAbove: '0', requireQr: false };

export async function branchSetting(tx: Tx, branchId: string) {
  const s = await tx.branchSetting.findFirst({ where: { branchId } });
  if (!s) return { ...DEFAULT_BRANCH_SETTING };
  return { cashAccountId: s.cashAccountId, autoApproveLimit: s.autoApproveLimit.toFixed(2), dailyAutoLimit: s.dailyAutoLimit?.toFixed(2) ?? null, documentRequiredAbove: s.documentRequiredAbove.toFixed(2), requireQr: s.requireQr };
}

/** Şubenin belirtilen tarihte bağlı olduğu işletme */
export async function businessOfBranch(tx: Tx, branchId: string, date: string): Promise<string | null> {
  const a = await tx.$queryRaw<{ businessId: string }[]>`
    SELECT "businessId" FROM branch_assignment WHERE "branchId" = ${branchId}::uuid
      AND "validFrom" <= ${date}::date AND ("validTo" IS NULL OR "validTo" >= ${date}::date) LIMIT 1`;
  return a[0]?.businessId ?? null;
}

/** Şube kasası: ayarda seçilen (bu şubeye bağlı olmalı), yoksa şubeye bağlı tek etkin kasa */
export async function branchCash(tx: Tx, branchId: string, businessId: string, settingAccountId: string | null) {
  if (settingAccountId) {
    const a = await tx.moneyAccount.findUnique({ where: { id: settingAccountId } });
    if (a && a.active && a.kind === 'CASH' && a.businessId === businessId && a.branchId === branchId) return a;
  }
  const list = await tx.moneyAccount.findMany({ where: { branchId, businessId, kind: 'CASH', active: true } });
  return list.length === 1 ? list[0] : null;
}

export interface BranchCtx {
  branchId: string;
  branchName: string;
  businessId: string;
  businessName: string;
  today: string;
  local: { date: string; minute: number };
  hours: core.DayHours[];
  setting: Awaited<ReturnType<typeof branchSetting>>;
  cash: Awaited<ReturnType<typeof branchCash>>;
}

/** Şube personelinin oturum şubesi ve bugünün iş günü (çalışma saatine göre) */
export async function branchCtx(tx: Tx, ctx: AuthContext, tz: string, now = new Date()): Promise<BranchCtx> {
  if (ctx.role !== 'BRANCH_STAFF') throw new ForbiddenException({ message: 'Bu ekran şube personeli içindir', code: 'FORBIDDEN' });
  if (!ctx.branchId) throw new ConflictException({ message: 'Birden çok şubede yetkiniz var. Şubedeki QR bağlantısıyla giriş yapın.', code: 'BRANCH_REQUIRED' });
  const branch = await tx.branch.findUnique({ where: { id: ctx.branchId } });
  if (!branch || !branch.active) throw new DomainError('Şube bulunamadı veya kapalı', 'BRANCH_INACTIVE', 404);
  const hours = await branchHours(tx, branch.id);
  const local = core.localParts(now, tz);
  const today = core.businessDate(hours, local);
  const businessId = await businessOfBranch(tx, branch.id, today);
  if (!businessId) throw new DomainError('Şube bugün bir işletmeye bağlı değil. Merkez yöneticisine bildirin.', 'BRANCH_BUSINESS');
  const business = await tx.business.findUniqueOrThrow({ where: { id: businessId }, select: { name: true, shortName: true } });
  const setting = await branchSetting(tx, branch.id);
  const cash = await branchCash(tx, branch.id, businessId, setting.cashAccountId);
  return { branchId: branch.id, branchName: branch.name, businessId, businessName: business.shortName ?? business.name, today, local, hours, setting, cash };
}

/** Sunucu içi sistem işlemi (şube kasasına sayım/masraf kaydı) için kapsamı yalnız bu şubeyle sınırlı bağlam */
export function branchPostingCtx(ctx: AuthContext, b: Pick<BranchCtx, 'branchId'>): AuthContext {
  return { ...ctx, role: 'FINANCE_STAFF', permissions: ['informal_cash'], scope: { all: false, businessIds: [], branchIds: [b.branchId] } };
}
