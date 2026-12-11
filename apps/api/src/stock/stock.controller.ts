import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';

const MoveDto = z.object({ itemId: uuid, fromWarehouseId: uuid, toWarehouseId: uuid, quantity: z.number().positive().max(1e9), date: isoDate });

/** Stok transferi para transferinden ayrıdır; depolar arası taşıma gider oluşturmaz */
@Controller('stok')
export class StockController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get('bakiye')
  balances(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ warehouseId: string; warehouse: string; businessId: string; branchId: string | null; itemId: string; item: string; unit: string; quantity: string }[]>`
        SELECT w.id "warehouseId", w.name warehouse, w."businessId", w."branchId", i.id "itemId", i.name item, i.unit, COALESCE(SUM(m.quantity),0)::text quantity
        FROM warehouse w CROSS JOIN stock_item i LEFT JOIN stock_movement m ON m."warehouseId" = w.id AND m."itemId" = i.id
        GROUP BY w.id, i.id ORDER BY w.name, i.name`;
      return rows.filter((r) => inScope(ctx.scope, r.businessId, r.branchId));
    });
  }

  @CenterStaff()
  @Post('transfer')
  transfer(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = MoveDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const [from, to] = await Promise.all([tx.warehouse.findUnique({ where: { id: dto.fromWarehouseId } }), tx.warehouse.findUnique({ where: { id: dto.toWarehouseId } })]);
      if (!from || !to || from.id === to.id) throw new DomainError('Geçerli iki farklı depo seçin', 'INVALID_REFERENCE');
      if (!inScope(ctx.scope, from.businessId, from.branchId) || !inScope(ctx.scope, to.businessId, to.branchId)) throw new DomainError('Kapsam dışı depo', 'OUT_OF_SCOPE', 403);
      const bal = await tx.stockMovement.aggregate({ where: { warehouseId: from.id, itemId: dto.itemId }, _sum: { quantity: true } });
      if (Number(bal._sum.quantity ?? 0) < dto.quantity) throw new DomainError('Kaynak depoda yeterli stok yok', 'INSUFFICIENT_STOCK');
      const groupId = randomUUID();
      const base = { tenantId: ctx.tenantId, itemId: dto.itemId, groupId, date: dateOf(dto.date), createdById: ctx.userId };
      await tx.stockMovement.createMany({ data: [ { ...base, warehouseId: from.id, quantity: -dto.quantity, type: 'TRANSFER_OUT' }, { ...base, warehouseId: to.id, quantity: dto.quantity, type: 'TRANSFER_IN' } ] });
      const crossBusiness = from.businessId !== to.businessId;
      if (crossBusiness) {
        await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: from.businessId, kind: 'INTERCO_STOCK', title: 'İşletmeler arası mal sevki: belge ve işlem türü incelenmeli', refType: 'stock_group', refId: groupId } });
      }
      return { groupId, crossBusiness };
    });
  }
}
