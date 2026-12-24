import { Body, Controller, Get, Headers, HttpCode, NotFoundException, Param, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { uuid } from '../common/validate';
import { Auth, Public, Roles } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { linkHash } from '../auth/auth.service';
import { QuickLoginService } from '../auth/quick-login.service';

const TOKEN_PREFIX = 'djf_ad_';
export const INTEGRATION_HEADER = 'x-dijitai-entegrasyon';

const CreateDto = z.object({ label: z.string().trim().min(2).max(80), branchIds: z.array(uuid).min(1).max(200) }).strict();
const VerifyDto = z
  .object({
    branchId: uuid,
    card: z.union([z.object({ qr: z.string().trim().min(10).max(300) }).strict(), z.object({ nfc: z.string().trim().min(4).max(300) }).strict()]),
    pin: z.string().regex(/^\d{6}$/, 'PIN 6 haneli olmalı'),
    terminalRef: z.string().trim().max(64).regex(/^[A-Za-z0-9._:-]*$/, 'Kasa kimliği yalnız harf, rakam ve . _ : - içerir').optional(),
    /** LOGIN: kasaya giriş; ACTION: yetki isteyen işlemin onayı (iptal, indirim, ikram, kasa açma…) */
    purpose: z.enum(['LOGIN', 'ACTION']).default('LOGIN'),
    action: z.string().trim().min(2).max(60).optional(),
    actionRef: z.string().trim().max(64).regex(/^[A-Za-z0-9._:-]*$/, 'İşlem kimliği yalnız harf, rakam ve . _ : - içerir').optional(),
  })
  .refine((v) => v.purpose === 'LOGIN' || !!v.action, { message: 'İşlem onayında işlem adı gerekli', path: ['action'] })
  .strict();

type ClientRow = { id: string; tenantId: string; kind: string; branchIds: string[]; valid: boolean };

/**
 * Dijitai Pass ↔ Adisyon. Merkez yöneticisi Adisyon için şube sınırlı bir entegrasyon anahtarı üretir; anahtar bir kez
 * gösterilir, yalnız özeti saklanır. Ayrıntı: docs/entegrasyon/ADISYON-DIJITAI-PASS-SOZLESMESI.md
 */
@Controller('entegrasyon-istemcileri')
@Roles('CENTER_ADMIN')
export class IntegrationClientsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.integrationClient.findMany({ orderBy: { createdAt: 'desc' } });
      return { items: rows.map((c) => ({ id: c.id, kind: c.kind, label: c.label, tokenHint: c.tokenHint, branchIds: c.branchIds, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt, revokedAt: c.revokedAt, active: !c.revokedAt })) };
    });
  }

  @Post()
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = CreateDto.parse(body);
    const branchIds = [...new Set(d.branchIds)];
    return this.db.tx(ctx, async (tx) => {
      if ((await tx.branch.count({ where: { id: { in: branchIds }, active: true } })) !== branchIds.length) throw new DomainError('Şubeyi listeden seçin (etkin şube)', 'INVALID_REFERENCE');
      const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
      const c = await tx.integrationClient.create({ data: { tenantId: ctx.tenantId, kind: 'ADISYON', label: d.label, tokenHash: linkHash(token), tokenHint: token.slice(-4), branchIds, createdById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'integration_client.create', entity: 'integration_client', entityId: c.id, data: { kind: c.kind, label: c.label, branches: branchIds.length } } });
      return { id: c.id, token, tokenHint: c.tokenHint, note: 'Anahtar yalnız bir kez gösterilir. Adisyon sunucusunun gizli ayarlarına kaydedin; sohbete, e-postaya veya koda yazmayın.' };
    });
  }

  @Post(':id/iptal')
  @HttpCode(200)
  revoke(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.integrationClient.findUnique({ where: { id } });
      if (!c) throw new NotFoundException({ message: 'Anahtar bulunamadı', code: 'NOT_FOUND' });
      if (c.revokedAt) return { id, revokedAt: c.revokedAt };
      const u = await tx.integrationClient.update({ where: { id }, data: { revokedAt: new Date(), revokedById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'integration_client.revoke', entity: 'integration_client', entityId: id } });
      return { id, revokedAt: u.revokedAt };
    });
  }
}

/**
 * Adisyon kasası: personelin Dijitai Pass kartı (QR) + PIN doğrulaması. Oturum AÇMAZ, finansal veya stok kaydı
 * OLUŞTURMAZ. Kimlik ancak doğru PIN'den sonra döner. Hatalı PIN Finans'taki kart deneme sınırına sayılır.
 */
@Controller('entegrasyon/adisyon/pass')
@Public()
export class AdisyonPassController {
  constructor(
    private readonly db: PrismaService,
    private readonly quick: QuickLoginService,
  ) {}

  private async client(token: string | undefined): Promise<ClientRow> {
    if (!token || !token.startsWith(TOKEN_PREFIX) || token.length > 120) throw new UnauthorizedException({ message: 'Entegrasyon anahtarı geçersiz', code: 'INTEGRATION_AUTH' });
    const rows = await this.db.client.$queryRaw<ClientRow[]>`SELECT * FROM integration_client_lookup(${linkHash(token)})`;
    const c = rows[0];
    if (!c || !c.valid || c.kind !== 'ADISYON') throw new UnauthorizedException({ message: 'Entegrasyon anahtarı geçersiz', code: 'INTEGRATION_AUTH' });
    return c;
  }

  @Post('dogrula')
  @HttpCode(200)
  async verify(@Req() req: Request, @Headers(INTEGRATION_HEADER) token: string | undefined, @Body() body: unknown) {
    this.quick.throttle(`int-ip:${req.ip ?? ''}`, 240);
    const c = await this.client(token);
    this.quick.throttle(`int:${c.id}`, 120);
    const d = VerifyDto.parse(body);
    if (!c.branchIds.includes(d.branchId)) throw new DomainError('Bu anahtar bu şube için yetkili değil', 'BRANCH_NOT_ALLOWED', 403);
    // NFC kart doğrulayıcısı (NTAG 424 DNA) henüz yok: üretimde NFC kabul edilmez, Adisyon QR + PIN kullanır
    if ('nfc' in d.card) throw new DomainError('NFC kart doğrulaması henüz hazır değil. Kartın QR kodunu okutun.', 'NFC_NOT_READY', 409);
    const cardId = await this.quick.cardIdFromQr(d.card.qr, c.tenantId);
    if (!cardId) {
      await this.db.tx({ tenantId: c.tenantId }, (tx) => tx.auditLog.create({ data: { tenantId: c.tenantId, action: 'integration.pass_rejected', entity: 'integration_client', entityId: c.id, data: { branchId: d.branchId, terminalRef: d.terminalRef ?? null, reason: 'CARD_UNKNOWN' } } }));
      throw new DomainError('Kart okunamadı veya bu işletmede kullanılamıyor. Yöneticinize başvurun.', 'CARD_REJECTED', 403);
    }
    const h = await this.quick.verifyHolder({ id: null, tenantId: c.tenantId, branchId: d.branchId }, cardId, d.pin);
    return this.db.tx({ tenantId: c.tenantId }, async (tx) => {
      const emp = await tx.employee.findUniqueOrThrow({ where: { id: h.employeeId }, select: { id: true, fullName: true } });
      const u = await tx.user.findUniqueOrThrow({ where: { id: h.userId }, select: { permissions: true } });
      const br = await tx.branch.findUniqueOrThrow({ where: { id: d.branchId }, select: { id: true, name: true, code: true } });
      const at = new Date();
      await tx.integrationClient.update({ where: { id: c.id }, data: { lastUsedAt: at } });
      await tx.auditLog.create({ data: { tenantId: c.tenantId, userId: h.userId, action: 'integration.pass_verify', entity: 'integration_client', entityId: c.id, data: { branchId: d.branchId, terminalRef: d.terminalRef ?? null, method: 'QR_PIN', purpose: d.purpose, action: d.action ?? null, actionRef: d.actionRef ?? null } } });
      return {
        subject: emp.id,
        name: emp.fullName,
        branch: { id: br.id, code: br.code, name: br.name },
        permissions: { cash: u.permissions.includes('branch_cash'), manager: u.permissions.includes('branch_manager') },
        method: 'QR_PIN',
        purpose: d.purpose,
        verifiedAt: at.toISOString(),
      };
    });
  }
}
