import { Controller, Get, Inject } from '@nestjs/common';
import type { Pool } from 'mysql2/promise';
import { MYSQL_POOL } from '../database/database.module.js';
import { Public } from '../auth/public.decorator.js';

@Controller('health')
export class HealthController {
  constructor(@Inject(MYSQL_POOL) private readonly pool: Pool) {}

  @Public()
  @Get()
  async check() {
    await this.pool.query('SELECT 1');
    return { status: 'ok', database: 'up' };
  }

  @Get('db-actual')
  async getDbActual() {
    const [rows] = await this.pool.query('SELECT DATABASE() AS base_activa, CURRENT_USER() AS usuario');
    return rows;
  }
}