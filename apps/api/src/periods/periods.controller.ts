import { Body, Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { month, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles, RequirePermission } from '../auth/decorators';
import { AuthContext, canSeeBusiness } from '../auth/context';

const LockDto = z.object({ businessId: uuid, month });

/** Dönem kapanışı: kilitli döneme kayıt veritabanı tetikleyicisiyle reddedilir */
@Controller('donemler')
export class PeriodsController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => (await tx.periodLock.findMany({ orderBy: [{ month: 'desc' }] })).filter((p) => canSeeBusiness(ctx.scope, p.businessId)).map((p) => ({ businessId: p.businessId, month: p.month, lockedAt: p.lockedAt })));
  }

  @Roles('CENTER_ADMIN')
  @RequirePermission('period_close')
  @Post('kilitle')
  lock(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = LockDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
      const open = await tx.reviewItem.count({ where: { businessId: dto.businessId, status: 'OPEN', createdAt: { lte: new Date() } } });
      const r = await tx.periodLock.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, month: dto.month, lockedById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'period.lock', entity: 'period_lock', entityId: r.id, data: { ...dto, openReviewItems: open } } });
      return { id: r.id, openReviewItems: open };
    });
  }
}
