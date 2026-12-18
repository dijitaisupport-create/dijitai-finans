import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, Public, RequirePermission } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';
import { DEVICE_COOKIE } from '../auth/auth.service';
import { QuickLoginService } from '../auth/quick-login.service';
import { MAX_DOC_BYTES } from '../documents/doc-store';
import { ShipmentService } from './shipment.service';
import { NfcService } from './nfc.service';

const qtyPos = z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(',', '.')).refine((v) => /^\d{1,12}(\.\d{1,3})?$/.test(v) && Number(v) > 0, 'Miktar sıfırdan büyük, en çok 3 ondalık olmalı');
const qty0 = z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(',', '.')).refine((v) => /^\d{1,12}(\.\d{1,3})?$/.test(v), 'Miktar 0 veya daha büyük, en çok 3 ondalık olmalı');
const Line = z.object({ name: z.string().trim().min(1).max(200), unit: z.string().trim().max(20).nullable().optional(), quantity: qtyPos, itemId: uuid.nullable().optional() }).strict();

const ShipmentDto = z
  .object({
    businessId: uuid,
    branchId: uuid,
    warehouseId: uuid.nullable().optional(),
    counterpartyId: uuid.nullable().optional(),
    senderWarehouseId: uuid.nullable().optional(),
    senderName: z.string().trim().min(2).max(80).nullable().optional(),
    waybillNo: z.string().trim().min(1).max(60).nullable().optional(),
    waybillDate: isoDate.nullable().optional(),
    expectedDate: isoDate,
    lines: z.array(Line).min(1).max(200),
  })
  .strict();

const ExternalShipmentDto = z
  .object({
    externalRef: z.string().trim().min(3).max(100),
    businessId: uuid,
    branchId: uuid,
    senderName: z.string().trim().min(2).max(80),
    expectedDate: isoDate,
    lines: z.array(Line).min(1).max(200),
  })
  .strict();

const ReceiveBody = z
  .object({
    outcome: z.enum(['FULL', 'WITH_DIFF', 'PARTIAL', 'REJECTED']),
    lines: z.array(z.object({ lineId: uuid, received: qty0, damaged: qty0.optional() }).strict()).max(200).default([]),
    note: z.string().trim().max(500).nullable().optional(),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'İşlem anahtarı geçersiz'),
  })
  .strict();

const Proof = z.object({ nonce: z.string().min(16).max(128), signature: z.string().min(16).max(256) }).strict();

const parseBody = (body: Record<string, unknown> | undefined) => (typeof body?.data === 'string' ? JSON.parse(body.data) : body);
const photoOf = (f: Express.Multer.File | undefined) => (f ? { buffer: f.buffer, originalname: f.originalname, size: f.size } : undefined);

/** Merkez › Mal kabulü › Sevkiyatlar (beklenen teslimatlar) */
@Controller('mal-kabul/beklenen')
@CenterStaff()
export class ShipmentCenterController {
  constructor(
    private readonly db: PrismaService,
    private readonly ship: ShipmentService,
  ) {}

  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, (tx) => this.ship.centerList(tx, ctx));
  }

  @Get(':id')
  detail(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, (tx) => this.ship.centerDetail(tx, ctx, id));
  }

  @Post()
  @HttpCode(201)
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = ShipmentDto.parse(body);
    if (!inScope(ctx.scope, d.businessId, d.branchId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
    return this.db.tx(ctx, (tx) => this.ship.create(tx, ctx, d));
  }

  @Post(':id/iptal')
  @HttpCode(200)
  cancel(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const d = await tx.expectedDelivery.findUnique({ where: { id } });
      if (!d || !inScope(ctx.scope, d.businessId, d.branchId)) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
      return this.ship.cancel(tx, ctx, id);
    });
  }

  /** İsteğe bağlı aşama kaydı: hazırlayan, depodan çıkaran, taşıyan */
  @Post(':id/asama')
  @HttpCode(201)
  stage(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = z.object({ stage: z.enum(['PREPARED', 'DISPATCHED', 'CARRIED']), actorName: z.string().trim().min(2, 'Kişi adını girin').max(80), note: z.string().trim().max(300).nullable().optional() }).strict().parse(body);
    return this.db.tx(ctx, (tx) => this.ship.addStage(tx, ctx, id, d));
  }

  /** Merkezde teslim alma kaydı (yöntem: merkez kullanıcısı). Şubedeki doğrulama yollarının yerine geçmez. */
  @Post(':id/kabul')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('foto', { limits: { fileSize: MAX_DOC_BYTES } }))
  receive(@Auth() ctx: AuthContext, @Param('id') id: string, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, unknown>) {
    uuid.parse(id);
    const d = ReceiveBody.parse(parseBody(body));
    return this.db.tx(ctx, (tx) => this.ship.receive(tx, ctx, { method: 'CENTER', userId: ctx.userId, employeeId: null, name: ctx.name, branchId: null, deviceId: null, operatorUserId: ctx.userId }, id, d, photoOf(file)), { timeoutMs: 30000 });
  }
}

/**
 * Holy Cup Master sevkiyat sözleşmesi (docs/paket-09.30/HOLY-CUP-MASTER-SEVKIYAT-SOZLESMESI.md). Doğrudan veritabanı
 * bağlantısı yok. (kaynak, externalRef) bir kez kaydedilir; stok sahibi EXTERNAL'dır (burada stok/finans hareketi yok).
 */
@Controller('entegrasyon/holy-cup-master')
@CenterStaff()
export class ShipmentIntegrationController {
  constructor(
    private readonly db: PrismaService,
    private readonly ship: ShipmentService,
  ) {}

  @Post('sevkiyat')
  @RequirePermission('import')
  @HttpCode(200)
  importShipment(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const { externalRef, ...d } = ExternalShipmentDto.parse(body);
    if (!inScope(ctx.scope, d.businessId, d.branchId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
    return this.db.tx(ctx, (tx) => this.ship.importExternal(tx, ctx, externalRef, d));
  }
}

/**
 * Yetkili şube terminali (eşleştirilmiş ortak cihaz, cihaz imzası): teslim alan kişinin kart + PIN ile doğrulanması
 * ve teslim alma. Oturum açılmaz. Kimlik (ad, görev, şube, teslim alma yetkisi) ancak doğru PIN'den sonra gösterilir.
 * Kart okutmak tek başına teslimat veya stok hareketi oluşturmaz.
 */
@Controller('terminal')
@Public()
export class TerminalController {
  constructor(
    private readonly db: PrismaService,
    private readonly ship: ShipmentService,
    private readonly nfc: NfcService,
    private readonly quick: QuickLoginService,
  ) {}

  private guard(req: Request) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, 120);
  }

  @Post('sinama')
  @HttpCode(200)
  challenge(@Req() req: Request) {
    this.guard(req);
    return this.quick.terminalChallenge(req.cookies?.[DEVICE_COOKIE]);
  }

  @Post('teslimat/kimlik')
  @HttpCode(200)
  async identify(@Req() req: Request, @Body() body: unknown) {
    this.guard(req);
    const d = z
      .object({ proof: Proof, card: z.union([z.object({ qr: z.string().trim().min(10).max(300) }).strict(), z.object({ nfc: z.string().trim().min(4).max(300) }).strict()]), pin: z.string().regex(/^\d{6}$/, 'PIN 6 haneli olmalı') })
      .strict()
      .parse(body);
    const device = await this.quick.terminal(req.cookies?.[DEVICE_COOKIE], d.proof);
    let cardId: string | null;
    let method: 'NFC_PIN' | 'QR_PIN';
    if ('nfc' in d.card) {
      cardId = (await this.nfc.identify(device, d.card.nfc, 'DELIVERY')).loginCardId;
      method = 'NFC_PIN';
    } else {
      cardId = await this.quick.cardIdFromQr(d.card.qr, device.tenantId);
      method = 'QR_PIN';
    }
    if (!cardId) throw new DomainError('Kart okunamadı veya bu cihazda kullanılamıyor. Yöneticinize başvurun.', 'CARD_REJECTED', 403);
    const h = await this.quick.verifyHolder(device, cardId, d.pin);
    return this.db.tx({ tenantId: device.tenantId }, async (tx) => {
      const id = await this.ship.identity(tx, h.employeeId, h.userId, device.branchId);
      const v = id.canReceive ? this.ship.issue({ tenantId: device.tenantId, userId: h.userId, employeeId: h.employeeId, name: id.name, branchId: device.branchId, deviceId: device.id, method }) : null;
      await tx.auditLog.create({ data: { tenantId: device.tenantId, userId: h.userId, action: 'delivery.verify_receiver', entity: 'branch_device', entityId: device.id, data: { method, canReceive: id.canReceive } } });
      return { ...id, method, ...(v ?? { verificationId: null, expiresAt: null }), deliveries: v ? await this.ship.branchOpen(tx, device.branchId) : [] };
    });
  }

  @Post('teslimat/bul')
  @HttpCode(200)
  async find(@Req() req: Request, @Body() body: unknown) {
    this.guard(req);
    const d = z.object({ verificationId: uuid, qr: z.string().trim().min(10).max(200).optional(), id: uuid.optional() }).strict().parse(body);
    const device = await this.quick.terminalDevice(req.cookies?.[DEVICE_COOKIE]);
    const v = this.ship.peek(d.verificationId, device.tenantId, device.id);
    const id = d.id ?? (d.qr ? this.ship.parseQr(d.qr, device.tenantId) : null);
    if (!id) throw new DomainError('Bu QR bir Dijitai teslimat kodu değil', 'QR_INVALID', 404);
    return this.db.tx({ tenantId: device.tenantId }, (tx) => this.ship.branchView(tx, v.branchId, id));
  }

  @Post('teslimat/:id/kabul')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('foto', { limits: { fileSize: MAX_DOC_BYTES } }))
  async receive(@Req() req: Request, @Param('id') id: string, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, unknown>) {
    this.guard(req);
    uuid.parse(id);
    const raw = parseBody(body) as Record<string, unknown>;
    const verificationId = uuid.parse(raw?.verificationId);
    const { verificationId: _v, ...rest } = raw;
    const d = ReceiveBody.parse(rest);
    const device = await this.quick.terminalDevice(req.cookies?.[DEVICE_COOKIE]);
    return this.db.tx(
      { tenantId: device.tenantId },
      async (tx) => {
        const rep = await this.ship.repeatOf(tx, d.idempotencyKey);
        if (rep) return rep;
        const v = this.ship.peek(verificationId, device.tenantId, device.id);
        if (!(await this.ship.receiverRight(tx, v.userId, v.employeeId, v.branchId))) throw new DomainError('Teslim alma yetkiniz yok', 'NO_RECEIVE_RIGHT', 403);
        const rctx: AuthContext = { userId: v.userId, tenantId: v.tenantId, role: 'BRANCH_STAFF', name: v.name, permissions: [], scope: { all: false, businessIds: [], branchIds: [v.branchId] }, branchId: v.branchId, deviceId: device.id };
        const r = await this.ship.receive(tx, rctx, { method: v.method, userId: v.userId, employeeId: v.employeeId, name: v.name, branchId: v.branchId, deviceId: device.id, operatorUserId: v.userId }, id, d, photoOf(file));
        this.ship.consume(verificationId);
        return r;
      },
      { timeoutMs: 30000 },
    );
  }
}
