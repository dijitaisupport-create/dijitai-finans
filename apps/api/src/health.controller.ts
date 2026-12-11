import { Controller, Get } from '@nestjs/common';
import { PrismaService } from './common/prisma.service';
import { Public } from './auth/decorators';

@Controller('saglik')
export class HealthController {
  constructor(private readonly db: PrismaService) {}

  /** İzleme için: veritabanı erişimi dahil. Hassas bilgi döndürmez. */
  @Public()
  @Get()
  async health() {
    await this.db.client.$queryRaw`SELECT 1`;
    return { status: 'ok', time: new Date().toISOString() };
  }
}
