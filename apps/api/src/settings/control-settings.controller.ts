import { Body, Controller, Get, Put } from '@nestjs/common';
import { z } from 'zod';
import { DEFAULT_PRICE_SETTINGS, PriceSettings } from '@dijitai-finans/core/ubl';
import { PrismaService, Tx } from '../common/prisma.service';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext } from '../auth/context';

export interface ControlSettings extends PriceSettings {
  /** Yönetici özetinin hazırlanacağı saat (Europe/Istanbul) */
  digestHour: number;
  /** Vadeden kaç gün önce hatırlatılacağı; 0 = vade günü */
  reminderDays: number[];
  /** Kaç gün gecikmede yöneticiye bildirilecek */
  escalateDays: number;
  emailEnabled: boolean;
  pushEnabled: boolean;
  /** POS geçişinde beklenen net ile gerçekleşen arasındaki kabul edilen fark (TL) */
  posTolerance: number;
  /** Komisyon oranı tanımlı değilken önerilecek en yüksek komisyon (yüzde) */
  posUnknownMaxPct: number;
  /** Şube masraflarında limitli kendiliğinden onay. Kapalıyken her şube masrafı merkez onayına gider (pilot: kapalı). */
  branchAutoApprove: boolean;
}
export const DEFAULT_CONTROL_SETTINGS: ControlSettings = { ...DEFAULT_PRICE_SETTINGS, digestHour: 9, reminderDays: [7, 3, 1, 0], escalateDays: 3, emailEnabled: false, pushEnabled: false, posTolerance: 1, posUnknownMaxPct: 5, branchAutoApprove: false };

/** Müşterinin kontrol ayarları; kayıt yoksa varsayılanlar (%15 birim fiyat, %30 toplam, %20 tahmin). */
export async function controlSettings(tx: Tx): Promise<ControlSettings & { updatedAt: string | null }> {
  const r = await tx.controlSetting.findFirst();
  if (!r) return { ...DEFAULT_CONTROL_SETTINGS, updatedAt: null };
  return {
    unitPricePct: Number(r.unitPricePct),
    totalPct: Number(r.totalPct),
    estimatePct: Number(r.estimatePct),
    minEffect: Number(r.minEffect),
    digestHour: r.digestHour,
    reminderDays: r.reminderDays.split(',').filter(Boolean).map(Number).sort((a, b) => b - a),
    escalateDays: r.escalateDays,
    emailEnabled: r.emailEnabled,
    pushEnabled: r.pushEnabled,
    posTolerance: Number(r.posTolerance),
    posUnknownMaxPct: Number(r.posUnknownMaxPct),
    branchAutoApprove: r.branchAutoApprove,
    updatedAt: r.updatedAt.toISOString(),
  };
}

const pct = z.number().min(1).max(500);
const SettingsDto = z
  .object({
    unitPricePct: pct,
    totalPct: pct,
    estimatePct: pct,
    minEffect: z.number().min(0).max(1_000_000),
    digestHour: z.number().int().min(0).max(23),
    reminderDays: z.array(z.number().int().min(0).max(30)).min(1).max(6),
    escalateDays: z.number().int().min(1).max(30),
    emailEnabled: z.boolean(),
    pushEnabled: z.boolean(),
    posTolerance: z.number().min(0).max(10_000).optional(),
    posUnknownMaxPct: z.number().min(0.1).max(20).optional(),
    branchAutoApprove: z.boolean().optional(),
  })
  .strict();

/** Fatura analizi eşikleri ve bildirim zamanlaması. Okuma merkez ekibine açık, değişiklik yalnız merkez yöneticisi. */
@Controller('kontrol-ayarlari')
export class ControlSettingsController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get()
  get(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => ({ ...(await controlSettings(tx)), defaults: DEFAULT_CONTROL_SETTINGS, canEdit: ctx.role === 'CENTER_ADMIN' }));
  }

  @Roles('CENTER_ADMIN')
  @Put()
  put(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = SettingsDto.parse(body);
    const days = [...new Set(d.reminderDays)].sort((a, b) => b - a).join(',');
    return this.db.tx(ctx, async (tx) => {
      const before = await controlSettings(tx);
      const data = { unitPricePct: d.unitPricePct, totalPct: d.totalPct, estimatePct: d.estimatePct, minEffect: d.minEffect, digestHour: d.digestHour, reminderDays: days, escalateDays: d.escalateDays, emailEnabled: d.emailEnabled, pushEnabled: d.pushEnabled, posTolerance: d.posTolerance ?? before.posTolerance, posUnknownMaxPct: d.posUnknownMaxPct ?? before.posUnknownMaxPct, branchAutoApprove: d.branchAutoApprove ?? before.branchAutoApprove, updatedById: ctx.userId, updatedAt: new Date() };
      await tx.controlSetting.upsert({ where: { tenantId: ctx.tenantId }, create: { tenantId: ctx.tenantId, ...data }, update: data });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'control_setting.update', entity: 'control_setting', entityId: ctx.tenantId, data: { before: { ...before, updatedAt: undefined }, after: { ...d, reminderDays: days } } } });
      return { ...(await controlSettings(tx)), defaults: DEFAULT_CONTROL_SETTINGS, canEdit: true };
    });
  }
}
