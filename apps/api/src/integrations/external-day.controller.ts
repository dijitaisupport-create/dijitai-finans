import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { uuid } from '../common/validate';
import { Auth, CenterStaff, Public, RequirePermission, Roles } from '../auth/decorators';
import { AuthContext } from '../auth/context';
import { BranchMapDto, DayRevenueDto, DecideDto, ExternalDayService, PaymentMapDto } from './external-day.service';

const AckDto = z.object({ note: z.string().trim().min(3, 'Ne yaptığınızı kısaca yazın').max(500) }).strict();

/**
 * A7b — Holy Cup Master gün cirosu. Makine ucu oturum değil bağlantı anahtarıyla çalışır (`X-Finans-Key`; yalnız özeti
 * saklanır). Merkez uçları normal oturum ve yetkiyle: liste (merkez personeli), karar (onay yetkisi), ayarlar (merkez yöneticisi).
 */
@Controller()
export class ExternalDayController {
  constructor(private readonly svc: ExternalDayService) {}

  @Public()
  @Post('entegrasyon/holy-cup-master/gun-cirosu')
  async receive(@Headers('x-finans-key') key: string | undefined, @Body() body: unknown) {
    const auth = await this.svc.authenticate(key);
    return this.svc.receive(auth, DayRevenueDto.parse(body));
  }

  @CenterStaff()
  @Get('holy-cup-master/gun-cirolari')
  list(@Auth() ctx: AuthContext, @Query('bekleyen') pending?: string) {
    return this.svc.list(ctx, { pending: pending === '1' });
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('holy-cup-master/gun-cirolari/:id/karar')
  decide(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.svc.decide(ctx, uuid.parse(id), DecideDto.parse(body));
  }

  @CenterStaff()
  @RequirePermission('approve')
  @HttpCode(200)
  @Post('holy-cup-master/gun-cirolari/:id/duzeltme-goruldu')
  acknowledge(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.svc.acknowledgeCorrection(ctx, uuid.parse(id), AckDto.parse(body).note);
  }

  @CenterStaff()
  @Get('holy-cup-master/ayarlar')
  settings(@Auth() ctx: AuthContext) {
    return this.svc.settings(ctx);
  }

  @Roles('CENTER_ADMIN')
  @Put('holy-cup-master/sube-eslemesi')
  branchMap(@Auth() ctx: AuthContext, @Body() body: unknown) {
    return this.svc.setBranchMap(ctx, BranchMapDto.parse(body));
  }

  @Roles('CENTER_ADMIN')
  @Put('holy-cup-master/odeme-eslemesi')
  paymentMap(@Auth() ctx: AuthContext, @Body() body: unknown) {
    return this.svc.setPaymentMap(ctx, PaymentMapDto.parse(body));
  }

  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @Post('holy-cup-master/anahtar')
  rotateKey(@Auth() ctx: AuthContext) {
    return this.svc.rotateKey(ctx);
  }

  @Roles('CENTER_ADMIN')
  @RequirePermission('manage_users')
  @HttpCode(200)
  @Post('holy-cup-master/anahtar/iptal')
  revokeKey(@Auth() ctx: AuthContext) {
    return this.svc.revokeKey(ctx);
  }
}
