import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Inject, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppConfig, CONFIG } from '../config';
import { AuthService, COOKIE_NAME, DEVICE_COOKIE } from './auth.service';
import { QuickLoginService } from './quick-login.service';
import { Auth, Public, Roles } from './decorators';
import type { AuthContext } from './context';

const durationMs = z.number().int().min(0).max(600000).optional();
const LoginDto = z.object({ email: z.string().email('Geçerli bir e-posta girin'), password: z.string().min(1, 'Parola gerekli'), branchLink: z.string().max(100).optional(), durationMs });
const pin = z.string().regex(/^\d{4,6}$/, 'PIN 4–6 haneli rakam olmalı');
const CardDto = z.object({ token: z.string().min(1).max(100), pin: pin.optional(), activationCode: z.string().regex(/^\d{6}$/, 'Etkinleştirme kodu 6 haneli').optional(), newPin: pin.optional(), durationMs }).strict();
const PairDto = z.object({ token: z.string().min(1).max(100), platform: z.string().trim().max(40).optional() }).strict();
const PasskeyRegDto = z.object({ challengeId: z.string().uuid(), label: z.string().trim().min(1, 'Ad girin').max(60), response: z.any() }).strict();
const PasskeyLoginDto = z.object({ challengeId: z.string().uuid(), response: z.any(), durationMs }).strict();
const PinChangeDto = z.object({ currentPin: pin, newPin: pin }).strict();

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
    const r = await this.quick.pair(d.token, d.platform);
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

  @Public()
  @Post('kart/kontrol')
  @HttpCode(200)
  async cardPreview(@Body() body: unknown, @Req() req: Request) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    const d = z.object({ token: z.string().min(1).max(100) }).strict().parse(body);
    return this.quick.cardPreview(d.token, req.cookies?.[DEVICE_COOKIE]);
  }

  @Public()
  @Post('kart')
  @HttpCode(200)
  async cardLogin(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.quick.throttle(`ip:${req.ip ?? ''}`, this.config.QUICK_LOGIN_IP_PER_MIN);
    const d = CardDto.parse(body);
    const r = await this.quick.cardLogin(d, req.cookies?.[DEVICE_COOKIE]);
    this.setSession(res, r.token, this.config.CARD_SESSION_HOURS);
    return { user: publicUser(r.ctx), home: homePath(r.ctx.role), shift: r.shift, greeting: r.greeting };
  }

  @Roles('BRANCH_STAFF')
  @Post('kart/pin')
  @HttpCode(200)
  changePin(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const d = PinChangeDto.parse(body);
    return this.quick.changePin(ctx, d.currentPin, d.newPin);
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
  logout(@Res({ passthrough: true }) res: Response) {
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
  @Get('ben')
  me(@Auth() ctx: AuthContext) {
    return { user: publicUser(ctx), home: homePath(ctx.role) };
  }
}

function publicUser(ctx: AuthContext) {
  return { id: ctx.userId, name: ctx.name, role: ctx.role, permissions: ctx.permissions, via: ctx.via ?? 'PASSWORD', sharedDevice: !!ctx.deviceId, ...(ctx.role === 'BRANCH_STAFF' ? { branchId: ctx.branchId ?? null } : {}) };
}
