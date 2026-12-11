import { Body, Controller, Get, HttpCode, Post, Req, Res, Inject } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppConfig, CONFIG } from '../config';
import { AuthService, COOKIE_NAME } from './auth.service';
import { Auth, Public, Roles } from './decorators';
import type { AuthContext } from './context';

const LoginDto = z.object({ email: z.string().email('Geçerli bir e-posta girin'), password: z.string().min(1, 'Parola gerekli') });

/** Rol bazlı açılış sayfası: Patron doğrudan /ozet */
export function homePath(role: AuthContext['role']): string {
  return role === 'OWNER' ? '/ozet' : '/panel';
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
    const { token, ctx } = await this.auth.login(dto.email, dto.password, req.ip ?? '');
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

  @Roles('CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER')
  @Get('ben')
  me(@Auth() ctx: AuthContext) {
    return { user: publicUser(ctx), home: homePath(ctx.role) };
  }
}

function publicUser(ctx: AuthContext) {
  return { id: ctx.userId, name: ctx.name, role: ctx.role, permissions: ctx.permissions };
}
