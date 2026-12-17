import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Inject, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppConfig, CONFIG } from '../config';
import { AuthService, COOKIE_NAME, DEVICE_COOKIE } from './auth.service';
import { QuickLoginService } from './quick-login.service';
import { AllowLocked, Auth, Public, Roles } from './decorators';
import type { AuthContext } from './context';

const durationMs = z.number().int().min(0).max(600000).optional();
const key = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'Geçersiz istek anahtarı');
const LoginDto = z.object({ email: z.string().email('Geçerli bir e-posta girin'), password: z.string().min(1, 'Parola gerekli'), branchLink: z.string().max(100).optional(), durationMs });
const pin = z.string().regex(/^\d{6}$/, 'PIN 6 haneli rakam olmalı');
const ScanDto = z.object({ card: z.string().min(1).max(200), scanKey: key, proof: z.object({ nonce: z.string().max(100), signature: z.string().max(200) }).strict() }).strict();
const VerifyDto = z.object({ requestId: z.string().uuid(), attemptKey: key, pin: pin.optional(), activationCode: z.string().regex(/^\d{6}$/, 'Etkinleştirme kodu 6 haneli').optional(), newPin: pin.optional(), durationMs }).strict();
const PairDto = z.object({ token: z.string().min(1).max(100), publicKey: z.string().min(1).max(400), platform: z.string().trim().max(40).optional() }).strict();
const PasskeyRegDto = z.object({ challengeId: z.string().uuid(), label: z.string().trim().min(1, 'Ad girin').max(60), response: z.any() }).strict();
const PasskeyLoginDto = z.object({ challengeId: z.string().uuid(), response: z.any(), durationMs }).strict();
const PinChangeDto = z.object({ currentPin: pin, newPin: pin }).strict();
const CardPasskeyStartDto = z.object({ card: z.string().min(1).max(200), scanKey: key }).strict();
const CardPasskeyFinishDto = z.object({ requestId: z.string().uuid(), challengeId: z.string().uuid(), response: z.any(), durationMs }).strict();
const StepUpDto = z.object({ password: z.string().min(1).max(200).optional(), challengeId: z.string().uuid().optional(), response: z.any().optional() }).strict();

/** Rol bazlı açılış sayfası: Patron doğrudan /ozet */
export function homePath(role: AuthContext['role']): string {
  return role === 'OWNER' ? '/ozet' : role === 'BRANCH_STAFF' ? '/sube' : '/panel';
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly quick: QuickLoginService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private setSession(res: Response, token: string, hours = this.config.SESSION_HOURS) {
    res.cookie(COOKIE_NAME, token, { httpOnly: true, sameSite: 'lax', secure: this.config.COOKIE_SECURE === 'true', maxAge: hours * 3600_000, path: '/' });
  }

  @Public()
  @Post('giris')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const dto = LoginDto.parse(body);
    const { token, ctx } = await this.auth.login(dto.email, dto.password, req.ip ?? '', dto.branchLink, req.cookies?.[DEVICE_COOKIE], dto.durationMs);
    this.setSession(res, token);
    return { user: publicUser(ctx), home: homePath(ctx.role) };
  }

  // ------------------------------------------------------------ Paket 09.23: yetkili şube cihazı

  /** Bu tarayıcı yetkili şube cihazı mı? (yalnız şube adı ve cihaz etiketi) */
  @Public()
  @Get('cihaz')
  async device(@Req() req: Request) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    return this.quick.deviceStatus(req.cookies?.[DEVICE_COOKIE]);
  }

  @Public()
  @Post('cihaz/eslestir')
  @HttpCode(200)
  async pair(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    const d = PairDto.parse(body);
    const r = await this.quick.pair(d.token, d.publicKey, d.platform);
    res.cookie(DEVICE_COOKIE, r.secret, { httpOnly: true, sameSite: 'lax', secure: this.config.COOKIE_SECURE === 'true', maxAge: 400 * 86400_000, path: '/' });
    // Cihazda açık bir kişisel oturum varsa kapatılır; cihaz artık ortak kullanımdadır
    res.clearCookie(COOKIE_NAME, { path: '/' });
    return { branchName: r.branchName, label: r.label };
  }

  /** Bu tarayıcıdaki cihaz yetkisini bırakır (sunucudaki kayıt merkezden iptal edilir) */
  @Public()
  @Post('cihaz/birak')
  @HttpCode(200)
  forgetDevice(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(DEVICE_COOKIE, { path: '/' });
    res.clearCookie(COOKIE_NAME, { path: '/' });
    return { ok: true };
  }

  // ------------------------------------------------------------ Paket 09.23: kişisel kart

  /** Cihaz sınaması (cihaz kendi anahtarıyla imzalar; tek kullanımlık, 60 sn) */
  @Public()
  @Post('cihaz/sinama')
  @HttpCode(200)
  async deviceChallenge(@Req() req: Request) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    return this.quick.deviceChallenge(req.cookies?.[DEVICE_COOKIE]);
  }

  /** Kart okutma: kart içeriği yalnız POST gövdesinde gelir (adres ve günlüklerde yer almaz) */
  @Public()
  @Post('kart/okut')
  @HttpCode(200)
  async scan(@Body() body: unknown, @Req() req: Request) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    return this.quick.scan(ScanDto.parse(body), req.cookies?.[DEVICE_COOKIE]);
  }

  @Public()
  @Post('kart/dogrula')
  @HttpCode(200)
  async verify(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    const r = await this.quick.verify(VerifyDto.parse(body), req.cookies?.[DEVICE_COOKIE]);
    this.setSession(res, r.token, this.config.CARD_SESSION_HOURS);
    return { user: publicUser(r.ctx), home: homePath(r.ctx.role), shift: r.shift, greeting: r.greeting };
  }

  @Public()
  @Post('kart/vazgec')
  @HttpCode(200)
  async cancel(@Body() body: unknown, @Req() req: Request) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    const d = z.object({ requestId: z.string().uuid() }).strict().parse(body);
    return this.quick.cancel(d.requestId, req.cookies?.[DEVICE_COOKIE]);
  }

  /** Kişisel telefon: kart + aynı hesaba bağlı geçiş anahtarı */
  @Public()
  @Post('kart/anahtar')
  @HttpCode(200)
  async cardPasskeyStart(@Body() body: unknown, @Req() req: Request) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    return this.quick.cardPasskeyStart(CardPasskeyStartDto.parse(body));
  }

  @Public()
  @Post('kart/anahtar/giris')
  @HttpCode(200)
  async cardPasskeyFinish(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    const r = await this.quick.cardPasskeyFinish(CardPasskeyFinishDto.parse(body));
    this.setSession(res, r.token);
    return { user: publicUser(r.ctx), home: homePath(r.ctx.role) };
  }

  @Roles('BRANCH_STAFF')
  @Get('kartim')
  myCard(@Auth() ctx: AuthContext) {
    return this.quick.myCard(ctx);
  }

  @Roles('BRANCH_STAFF')
  @Post('kart/pin')
  @HttpCode(200)
  changePin(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = PinChangeDto.parse(body);
    return this.quick.changePin(ctx, d.currentPin, d.newPin);
  }

  /** İlk PIN'i kendi doğrulanmış hesabında belirleme (kişisel oturum) */
  @Roles('BRANCH_STAFF')
  @Post('kart/ilk-pin')
  @HttpCode(200)
  setInitialPin(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = z.object({ newPin: pin }).strict().parse(body);
    return this.quick.setInitialPin(ctx, d.newPin);
  }

  // ------------------------------------------------------------ Paket 09.23: ortak cihaz oturumu

  @Roles('CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER', 'BRANCH_STAFF')
  @AllowLocked()
  @Post('kilitle')
  @HttpCode(200)
  lock(@Auth() ctx: AuthContext) {
    return this.quick.lockScreen(ctx);
  }

  @Roles('BRANCH_STAFF')
  @AllowLocked()
  @Post('kilit-ac')
  @HttpCode(200)
  resume(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = z.object({ pin }).strict().parse(body);
    return this.quick.resume(ctx, d.pin);
  }

  @Roles('BRANCH_STAFF')
  @Post('yonetici-dogrula/secenekler')
  @HttpCode(200)
  stepUpOptions(@Auth() ctx: AuthContext) {
    return this.quick.stepUpOptions(ctx);
  }

  @Roles('BRANCH_STAFF')
  @Post('yonetici-dogrula')
  @HttpCode(200)
  stepUp(@Auth() ctx: AuthContext, @Body() body: unknown) {
    return this.quick.stepUp(ctx, StepUpDto.parse(body));
  }

  // ------------------------------------------------------------ Paket 09.23: geçiş anahtarı

  @Public()
  @Post('gecis-anahtari/secenekler')
  @HttpCode(200)
  async passkeyOptions(@Req() req: Request) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    return this.quick.authenticationOptions();
  }

  @Public()
  @Post('gecis-anahtari/giris')
  @HttpCode(200)
  async passkeyLogin(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    const d = PasskeyLoginDto.parse(body);
    const r = await this.quick.passkeyLogin(d.challengeId, d.response, req.cookies?.[DEVICE_COOKIE], d.durationMs);
    this.setSession(res, r.token);
    return { user: publicUser(r.ctx), home: homePath(r.ctx.role) };
  }

  @Roles('CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER', 'BRANCH_STAFF')
  @Post('gecis-anahtari/kayit-secenekleri')
  @HttpCode(200)
  passkeyRegOptions(@Auth() ctx: AuthContext) {
    return this.quick.registrationOptions(ctx);
  }

  @Roles('CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER', 'BRANCH_STAFF')
  @Post('gecis-anahtari/kayit')
  @HttpCode(201)
  passkeyRegister(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = PasskeyRegDto.parse(body);
    return this.quick.register(ctx, d.challengeId, d.response, d.label);
  }

  @Roles('CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER', 'BRANCH_STAFF')
  @Get('gecis-anahtarlari')
  passkeys(@Auth() ctx: AuthContext) {
    return this.quick.listPasskeys(ctx);
  }

  @Roles('CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER', 'BRANCH_STAFF')
  @Post('gecis-anahtarlari/:id/kaldir')
  @HttpCode(200)
  removePasskey(@Auth() ctx: AuthContext, @Param('id') id: string) {
    z.string().uuid().parse(id);
    return this.quick.removePasskey(ctx, id);
  }

  @Public()
  @Post('cikis')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.quick.logout(req.cookies?.[COOKIE_NAME]);
    res.clearCookie(COOKIE_NAME, { path: '/' });
    return { ok: true };
  }

  /** QR bağlantısı: giriş ekranında yalnız şube adını gösterir (başka bilgi dönmez) */
  @Public()
  @Get('sube-baglantisi/:token')
  async link(@Param('token') token: string, @Req() req: Request) {
    this.linkThrottle(req.ip ?? '');
    const l = await this.auth.lookupLink(token);
    if (!l || !l.valid) throw new NotFoundException({ message: 'Şube giriş bağlantısı geçersiz veya süresi dolmuş', code: 'LINK_INVALID' });
    return { branchName: l.branchName };
  }

  private linkHits = new Map<string, { n: number; until: number }>();
  private linkThrottle(ip: string) {
    const now = Date.now();
    const h = this.linkHits.get(ip);
    const n = h && h.until > now ? h.n + 1 : 1;
    this.linkHits.set(ip, { n, until: h && h.until > now ? h.until : now + 60_000 });
    if (n > 30) throw new HttpException({ message: 'Çok fazla deneme. Bir dakika sonra tekrar deneyin.', code: 'RATE_LIMIT' }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /** Paket 09.19: davet bağlantısı (yalnız ad ve geçerlilik döner) */
  @Public()
  @Get('davet/:token')
  async invite(@Param('token') token: string, @Req() req: Request) {
    this.linkThrottle(req.ip ?? '');
    const i = await this.auth.lookupInvite(token);
    if (!i || !i.valid) throw new NotFoundException({ message: 'Davet bağlantısı geçersiz, kullanılmış veya süresi dolmuş', code: 'INVITE_INVALID' });
    return { name: i.userName };
  }

  @Public()
  @Post('davet/:token')
  @HttpCode(200)
  async acceptInvite(@Param('token') token: string, @Body() body: unknown, @Req() req: Request) {
    this.linkThrottle(req.ip ?? '');
    const d = z.object({ password: z.string().min(10, 'Parola en az 10 karakter').max(200) }).parse(body);
    return this.auth.acceptInvite(token, d.password);
  }

  @Roles('CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER', 'BRANCH_STAFF')
  @AllowLocked()
  @Get('ben')
  async me(@Auth() ctx: AuthContext) {
    return { user: publicUser(ctx), home: homePath(ctx.role), terminal: await this.quick.terminalSettings(ctx) };
  }
}

function publicUser(ctx: AuthContext) {
  return { id: ctx.userId, name: ctx.name, role: ctx.role, permissions: ctx.permissions, via: ctx.via ?? 'PASSWORD', sharedDevice: !!ctx.deviceId, locked: !!ctx.locked, stepUpAvailable: !!ctx.stepUpAvailable, ...(ctx.role === 'BRANCH_STAFF' ? { branchId: ctx.branchId ?? null } : {}) };
}
