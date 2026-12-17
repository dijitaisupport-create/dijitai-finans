import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Inject, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppConfig, CONFIG } from '../config';
import { AuthService, COOKIE_NAME } from './auth.service';
import { Auth, Public, Roles } from './decorators';
import type { AuthContext } from './context';

const LoginDto = z.object({ email: z.string().email('Geçerli bir e-posta girin'), password: z.string().min(1, 'Parola gerekli'), branchLink: z.string().max(100).optional() });

/** Rol bazlı açılış sayfası: Patron doğrudan /ozet */
export function homePath(role: AuthContext['role']): string {
  return role === 'OWNER' ? '/ozet' : role === 'BRANCH_STAFF' ? '/sube' : '/panel';
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Post('giris')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const dto = LoginDto.parse(body);
    const { token, ctx } = await this.auth.login(dto.email, dto.password, req.ip ?? '', dto.branchLink);
    res.cookie(COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.COOKIE_SECURE === 'true',
      maxAge: this.config.SESSION_HOURS * 3600_000,
      path: '/',
    });
    return { user: publicUser(ctx), home: homePath(ctx.role) };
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
  return { id: ctx.userId, name: ctx.name, role: ctx.role, permissions: ctx.permissions, ...(ctx.role === 'BRANCH_STAFF' ? { branchId: ctx.branchId ?? null } : {}) };
}
