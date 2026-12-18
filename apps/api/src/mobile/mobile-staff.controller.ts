import { Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, Roles } from '../auth/decorators';
import { AuthContext, isBranchManager } from '../auth/context';
import { fromTs } from '../staff/staff.service';
import { CORRECTION_KIND_LABEL, CORRECTION_STATUS_LABEL, MobileService, REVIEW_FLAG_LABEL } from './mobile.service';
import { StaffWorkService } from './staff-work.service';
import { ShipmentService } from '../shipments/shipment.service';
import { MAX_DOC_BYTES } from '../documents/doc-store';

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Saat SS:DD biçiminde olmalı');
/** Konum yalnız bu istek içinde işlenir; şemada saklanacak alan yok */
const Sample = z.object({ lat: z.number(), lng: z.number(), accuracy: z.number().min(0), sampledAt: z.number() }).strict();
const Proof = z.object({ nonce: z.string().min(10).max(100), signature: z.string().min(40).max(200) }).strict();
const ClockDto = z.object({ key: z.string().min(16).max(64), sample: Sample.nullable().optional(), proof: Proof.optional(), branchId: uuid.nullable().optional(), closeBreak: z.boolean().optional() }).strict();
const BreakDto = z.object({ key: z.string().min(16).max(64), proof: Proof.optional() }).strict();
const CheckDto = z.object({ action: z.enum(['START', 'END']), sample: Sample.nullable().optional(), branchId: uuid.nullable().optional() }).strict();
const DeviceDto = z.object({ publicKey: z.string().min(80).max(400), label: z.string().trim().min(2, 'Telefon adı en az 2 karakter').max(60), code: z.string().trim().max(20).optional(), reason: z.enum(['REPLACED', 'BROWSER_RESET']).nullable().optional() }).strict();
export const CorrectionDto = z.object({ kind: z.enum(['START', 'END', 'BOTH', 'BREAK']), date: isoDate, start: hm.nullable().optional(), end: hm.nullable().optional(), reason: z.string().trim().min(3, 'Gerekçe en az 3 karakter').max(300), recordId: uuid.nullable().optional(), breakId: uuid.nullable().optional() }).strict();
const NoteDto = z.object({ note: z.string().trim().max(300).nullable().optional() }).strict();
const qty = z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(',', '.')).refine((v) => /^\d{1,12}(\.\d{1,3})?$/.test(v), 'Miktar 0 veya daha büyük, en çok 3 ondalık olmalı');
const ReceiveDto = z
  .object({
    outcome: z.enum(['FULL', 'WITH_DIFF', 'PARTIAL', 'REJECTED']),
    lines: z.array(z.object({ lineId: uuid, received: qty, damaged: qty.optional() }).strict()).max(200).default([]),
    note: z.string().trim().max(500).nullable().optional(),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'İşlem anahtarı geçersiz'),
    proof: z.object({ nonce: z.string().min(16).max(128), signature: z.string().min(16).max(256) }).strict(),
  })
  .strict();

/**
 * Ara paket 09.24–09.29 personel tarafı ("benim"): yalnız oturumdaki kişinin kendi verisi. Başka kişinin vardiyası,
 * görevi, zimmeti veya mesai kaydı bu uçlardan dönmez. Patron, merkez ve finans rolleri kapalıdır.
 */
@Controller('benim')
@Roles('BRANCH_STAFF')
export class MobileStaffController {
  constructor(
    private readonly db: PrismaService,
    private readonly mobile: MobileService,
    private readonly work: StaffWorkService,
    private readonly ship: ShipmentService,
  ) {}

  /** Mesai ve telefon kaydı yalnız kişisel oturumla (ortak kasa bilgisayarındaki kart oturumu mesai açmaz) */
  private personal(ctx: AuthContext) {
    if (ctx.via === 'CARD') throw new ForbiddenException({ message: 'Mesai yalnız kendi telefonunuzdan başlatılır', code: 'PERSONAL_DEVICE_ONLY' });
  }

  @Get('panel')
  panel(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const e = await this.mobile.me(tx, ctx);
      if (!e) return { enabled: false, linked: false, message: core.GEO_MESSAGE.NOT_LINKED };
      const s = await this.mobile.setting(tx, e.branchId);
      if (!s?.staffMobileEnabled) return { enabled: false, linked: true };
      const t = await this.mobile.today(tx, e);
      const role = e.jobRoleId ? await tx.jobRole.findUnique({ where: { id: e.jobRoleId }, select: { name: true } }) : null;
      const home = t.branches.find((b) => b.id === e.branchId);
      const devices = await this.mobile.devicesOf(tx, ctx.userId);
      const active = devices.find((d) => d.status === 'ACTIVE');
      const pending = devices.find((d) => d.status === 'PENDING');
      const open = await this.mobile.openRecord(tx, e.id);
      const pick = this.mobile.pickShift(t, e.branchId);
      const target = open?.branchId ?? pick.branchId;
      const ts = await this.mobile.setting(tx, target);
      const tasks = await this.work.myTasks(tx, ctx, e);
      const deliveries = await this.ship.staffDeliveries(tx, ctx, e);
      const resp = await this.work.responsibilitiesOf(tx, e);
      const leave = t.shifts.some((x) => core.isLeaveKind(x.kind) && x.workDate === t.today);
      const brk = await this.mobile.breakState(tx, open);
      return {
        enabled: true,
        linked: true,
        firstName: e.fullName.split(' ')[0],
        role: role?.name ?? e.title ?? null,
        branch: home?.name ?? null,
        now: t.local,
        today: t.today,
        shifts: t.shifts.filter((x) => x.workDate === t.today || x.kind === 'WORK'),
        dayState: core.DAY_STATE_LABEL[core.dayState(t.shifts.filter((x) => x.workDate === t.today), !!open)],
        onLeave: leave,
        device: active ? 'ACTIVE' : pending ? 'PENDING' : 'NONE',
        geo: ts?.geoClockEnabled && ts.geoLat != null ? { enabled: true, checkOnEnd: ts.geoCheckOnEnd, branchName: t.branches.find((b) => b.id === target)?.name ?? null } : { enabled: false },
        chooseBranch: pick.ambiguous ? t.branches : null,
        open: open ? { id: open.id, start: fromTs(open.actualStart), branchName: t.branches.find((b) => b.id === open.branchId)?.name ?? null } : null,
        breaks: brk,
        tasks: tasks.enabled ? { progress: tasks.progress, items: tasks.tasks } : null,
        deliveries: deliveries.allowed ? deliveries.deliveries.length : null,
        hasResponsibilities: resp.responsibilities.length > 0 || resp.custody.length > 0,
      };
    });
  }

  /** Takvimim: yayımlanmış bu ve gelecek hafta; izinli / planlanmadı / çalışıyor ayrı. Konum istenmez. */
  @Get('takvim')
  calendar(@Auth() ctx: AuthContext, @Query() q: unknown) {
    const { hafta } = z.object({ hafta: isoDate.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const { e } = await this.mobile.requireMobile(tx, ctx);
      const today = core.todayInTz(this.mobile.tz());
      const from = core.weekStartOf(hafta ?? today);
      const to = core.addDaysIso(from, 13);
      const rows = await tx.workShift.findMany({ where: { employeeId: e.id, workDate: { gte: dateOf(from), lte: dateOf(to) } }, orderBy: [{ workDate: 'asc' }, { startsAt: 'asc' }] });
      const pub = new Set((await tx.scheduleWeek.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.weekId))] }, status: 'PUBLISHED' }, select: { id: true } })).map((w) => w.id));
      const live = rows.filter((r) => pub.has(r.weekId));
      const recs = await tx.workRecord.findMany({ where: { employeeId: e.id, workDate: { gte: dateOf(from), lte: dateOf(to) } } });
      const branches = new Map((await tx.branch.findMany({ where: { id: { in: [...new Set(live.map((r) => r.branchId))] } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
      const weeks = [from, core.addDaysIso(from, 7)].map((ws) => ({
        weekStart: ws,
        published: live.some((r) => fmtDate(r.workDate)! >= ws && fmtDate(r.workDate)! <= core.addDaysIso(ws, 6)),
        days: Array.from({ length: 7 }, (_, i) => {
          const date = core.addDaysIso(ws, i);
          const sh = live.filter((r) => fmtDate(r.workDate) === date);
          const working = recs.some((r) => fmtDate(r.workDate) === date && r.status === 'STARTED' && !r.actualEnd);
          const state = core.dayState(sh, working);
          return { date, today: date === today, state, stateLabel: core.DAY_STATE_LABEL[state], shifts: sh.map((r) => ({ kind: r.kind, kindLabel: core.SHIFT_KIND_LABEL[r.kind as core.ShiftKind], start: fromTs(r.startsAt)?.slice(11, 16) ?? null, end: fromTs(r.endsAt)?.slice(11, 16) ?? null, branchName: branches.get(r.branchId) ?? '—', temporary: r.branchId !== e.branchId })) };
        }),
      }));
      const next = live.find((r) => r.kind === 'WORK' && fromTs(r.startsAt)! > this.mobile.localNow());
      const leaves = live.filter((r) => core.isLeaveKind(r.kind)).map((r) => ({ date: fmtDate(r.workDate), kindLabel: core.SHIFT_KIND_LABEL[r.kind as core.ShiftKind] }));
      return { weeks, next: next ? { date: fmtDate(next.workDate), start: fromTs(next.startsAt)?.slice(11, 16), end: fromTs(next.endsAt)?.slice(11, 16), branchName: branches.get(next.branchId) ?? '—' } : null, leaves };
    });
  }

  // ------------------------------------------------------------ telefon

  @Get('cihaz')
  device(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      await this.mobile.requireMobile(tx, ctx);
      const rows = await this.mobile.devicesOf(tx, ctx.userId);
      return { devices: rows.filter((d) => d.status !== 'CODE_ISSUED').slice(0, 5).map((d) => this.mobile.deviceView(d)), hasCode: rows.some((d) => d.status === 'CODE_ISSUED' && (d.codeExpiresAt ?? new Date(0)) > new Date()) };
    });
  }

  @Post('cihaz/talep')
  @HttpCode(201)
  requestDevice(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.personal(ctx);
    const d = DeviceDto.parse(body);
    return this.db.tx(ctx, (tx) => this.mobile.requestDevice(tx, ctx, d));
  }

  // ------------------------------------------------------------ mesai

  @Post('mesai/sinama')
  @HttpCode(200)
  challenge(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.personal(ctx);
    const { action } = z.object({ action: z.enum(['START', 'END', 'RECEIVE', 'BREAK']) }).strict().parse(body);
    return this.db.tx(ctx, (tx) => this.mobile.challenge(tx, ctx, action));
  }

  @Post('mesai/kontrol')
  @HttpCode(200)
  check(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.personal(ctx);
    const d = CheckDto.parse(body);
    return this.db.tx(ctx, (tx) => this.mobile.check(tx, ctx, d.action, d.sample ? core.parseSample(d.sample) : null, d.branchId));
  }

  @Post('mesai/basla')
  @HttpCode(200)
  start(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.personal(ctx);
    const d = ClockDto.parse(body);
    return this.db.tx(ctx, (tx) => this.mobile.start(tx, ctx, { key: d.key, sample: d.sample ? core.parseSample(d.sample) : null, proof: d.proof, branchId: d.branchId }));
  }

  @Post('mesai/bitir')
  @HttpCode(200)
  end(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.personal(ctx);
    const d = ClockDto.parse(body);
    return this.db.tx(ctx, (tx) => this.mobile.end(tx, ctx, { key: d.key, sample: d.sample ? core.parseSample(d.sample) : null, proof: d.proof, closeBreak: d.closeBreak }));
  }

  // ------------------------------------------------------------ mola (09.33): konum istenmez, kayıtlı telefon imzası istenir

  @Post('mola/basla')
  @HttpCode(200)
  breakStart(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.personal(ctx);
    const d = BreakDto.parse(body);
    return this.db.tx(ctx, (tx) => this.mobile.breakStart(tx, ctx, d));
  }

  @Post('mola/bitir')
  @HttpCode(200)
  breakEnd(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.personal(ctx);
    const d = BreakDto.parse(body);
    return this.db.tx(ctx, (tx) => this.mobile.breakEnd(tx, ctx, d));
  }

  /** Açık mesaideki mola durumu (panel bunu da döner; sayaç yenilemesi için hafif uç) */
  @Get('mola')
  breakState(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const { e } = await this.mobile.requireMobile(tx, ctx);
      const open = await this.mobile.openRecord(tx, e.id);
      return { open: !!open, breaks: await this.mobile.breakState(tx, open) };
    });
  }

  /** Kendi mesai kayıtlarım (son 14 gün) ve düzeltme taleplerim */
  @Get('mesai')
  records(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const { e } = await this.mobile.requireMobile(tx, ctx);
      const today = core.todayInTz(this.mobile.tz());
      const recs = await tx.workRecord.findMany({ where: { employeeId: e.id, workDate: { gte: dateOf(core.addDaysIso(today, -14)) } }, orderBy: [{ workDate: 'desc' }, { actualStart: 'desc' }] });
      const cs = await tx.workCorrection.findMany({ where: { employeeId: e.id }, orderBy: { requestedAt: 'desc' }, take: 20 });
      return {
        records: recs.map((r) => ({ id: r.id, date: fmtDate(r.workDate), status: r.status, statusLabel: core.WORK_STATUS_LABEL[r.status as core.WorkStatus], start: fromTs(r.actualStart), end: fromTs(r.actualEnd), breakMinutes: r.breakMinutes ?? 0, reviewLabel: r.reviewFlag ? REVIEW_FLAG_LABEL[r.reviewFlag] : null })),
        corrections: cs.map((c) => ({ id: c.id, kind: c.kind, kindLabel: CORRECTION_KIND_LABEL[c.kind], claimedStart: fromTs(c.claimedStart), claimedEnd: fromTs(c.claimedEnd), reason: c.reason, status: c.status, statusLabel: CORRECTION_STATUS_LABEL[c.status], requestedAt: c.requestedAt.toISOString() })),
      };
    });
  }

  @Post('mesai/duzeltme')
  @HttpCode(201)
  correction(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = CorrectionDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const { e } = await this.mobile.requireMobile(tx, ctx);
      return this.mobile.requestCorrection(tx, ctx, e, d);
    });
  }

  // ------------------------------------------------------------ görevler, sorumluluklar, teslimatlar

  @Get('gorevler')
  tasks(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => this.work.myTasks(tx, ctx, await this.mobile.requireMe(tx, ctx)));
  }

  @Post('gorevler/:id/tamamla')
  @HttpCode(200)
  done(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = NoteDto.parse(body ?? {});
    return this.db.tx(ctx, async (tx) => this.work.markTask(tx, ctx, await this.mobile.requireMe(tx, ctx), id, 'DONE', d.note || null));
  }

  @Post('gorevler/:id/sorun')
  @HttpCode(200)
  problem(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const d = NoteDto.parse(body ?? {});
    return this.db.tx(ctx, async (tx) => this.work.markTask(tx, ctx, await this.mobile.requireMe(tx, ctx), id, 'PROBLEM', d.note || null));
  }

  /** Personel kartı → Sorumluluklarım → Zimmetlerim (yalnız okuma) */
  @Get('sorumluluklar')
  responsibilities(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const e = await this.mobile.requireMe(tx, ctx);
      const r = await this.work.responsibilitiesOf(tx, e);
      return { name: e.fullName, responsibilities: r.responsibilities.map(({ branchId: _b, fromTemplate: _f, ...x }) => x), custody: r.custody };
    });
  }

  @Get('teslimatlar')
  deliveries(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => this.ship.staffDeliveries(tx, ctx, await this.mobile.requireMe(tx, ctx)));
  }

  /** Teslimat QR'ı (basılı belge veya ekrandan): yalnız kendi şubesindeki sevkiyatı açar; kayıt oluşturmaz */
  @Post('teslimatlar/qr')
  @HttpCode(200)
  deliveryByQr(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const { qr } = z.object({ qr: z.string().trim().min(10).max(200) }).strict().parse(body);
    return this.db.tx(ctx, async (tx) => {
      const e = await this.mobile.requireMe(tx, ctx);
      const id = this.ship.parseQr(qr, ctx.tenantId);
      if (!id) throw new DomainError('Bu QR bir Dijitai teslimat kodu değil', 'QR_INVALID', 404);
      return this.ship.staffDetail(tx, ctx, e, id);
    });
  }

  @Get('teslimatlar/:id')
  delivery(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => this.ship.staffDetail(tx, ctx, await this.mobile.requireMe(tx, ctx), id));
  }

  /**
   * Teslim al (kayıtlı kişisel telefon): telefon anahtarıyla imzalı sınama zorunlu (mesai/sinama, eylem RECEIVE).
   * İsteğe bağlı fotoğraf "foto" alanıyla, veriler "data" alanında JSON olarak gönderilir.
   */
  @Post('teslimatlar/:id/kabul')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('foto', { limits: { fileSize: MAX_DOC_BYTES } }))
  receive(@Auth() ctx: AuthContext, @Param('id') id: string, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, unknown>) {
    uuid.parse(id);
    if (ctx.via === 'CARD') throw new ForbiddenException({ message: 'Ortak cihazda teslim alma, kart ve PIN ile terminal ekranından yapılır', code: 'PERSONAL_DEVICE_ONLY' });
    const d = ReceiveDto.parse(typeof body?.data === 'string' ? JSON.parse(body.data) : body);
    return this.db.tx(
      ctx,
      async (tx) => {
        const rep = await this.ship.repeatOf(tx, d.idempotencyKey);
        if (rep) return rep;
        const e = await this.mobile.requireMe(tx, ctx);
        if (!e.branchId || !(await this.ship.receiverRight(tx, ctx.userId, e.id, e.branchId))) throw new NotFoundException({ message: 'Teslimat bulunamadı', code: 'NOT_FOUND' });
        const dev = await this.mobile.deviceProof(tx, ctx, 'RECEIVE', d.proof);
        return this.ship.receive(tx, ctx, { method: 'PERSONAL_DEVICE', userId: ctx.userId, employeeId: e.id, name: e.fullName, branchId: e.branchId, deviceId: null, operatorUserId: ctx.userId }, id, d, file ? { buffer: file.buffer, originalname: file.originalname, size: file.size } : undefined).then((r) => ({ ...r, personalDeviceId: dev.id }));
      },
      { timeoutMs: 30000 },
    );
  }

  /** Şube yöneticisi değilse ekip uçları yok; bu uç yalnız menüde gösterim için */
  @Get('yetkiler')
  rights(@Auth() ctx: AuthContext) {
    if (ctx.role !== 'BRANCH_STAFF') throw new DomainError('Bu bölüm şube personeli içindir', 'FORBIDDEN', 403);
    return { manager: isBranchManager(ctx) };
  }
}
