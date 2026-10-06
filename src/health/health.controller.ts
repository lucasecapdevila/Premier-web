import { Controller, Get, Inject } from '@nestjs/common';
import type { Pool } from 'mysql2/promise';
import { MYSQL_POOL } from '../database/database.module.js';

@Controller('health')
export class HealthController {
  constructor(@Inject(MYSQL_POOL) private readonly pool: Pool) {}

  @Get()
  async check() {
    await this.pool.query('SELECT 1');
    return { status: 'ok', database: 'up' };
  }
}