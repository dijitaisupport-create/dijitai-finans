import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { Roles } from '../auth/decorators';
import { OpsStatusService } from './ops-status.service';

/** Sistem durumu: yalnız merkez yöneticisi. Sunucuda hiçbir şeyi değiştirmez. */
@Controller('sistem-durumu')
export class OpsController {
  constructor(private readonly ops: OpsStatusService) {}

  @Roles('CENTER_ADMIN')
  @Get()
  async get(@Query() q: unknown) {
    const { saat } = z.object({ saat: z.enum(['24', '168']).default('24') }).parse(q);
    const hours = Number(saat);
    const [backup, history, restore, resources, alerts, recovery] = await Promise.all([this.ops.backup(), this.ops.backupHistory(), this.ops.restoreTest(), this.ops.resources(hours, hours === 24 ? 96 : 168), this.ops.alerts(), this.ops.recoveryPoint()]);
    return { configured: this.ops.configured, hours, backup, history, restore, resources, latest: resources[resources.length - 1] ?? null, alerts, recovery };
  }
}
