import { Inject, Injectable } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { MYSQL_POOL } from '../database/database.module.js';
import { FILTRO_UNIDAD_ACTIVA } from '../common/filtros.js';

@Injectable()
export class UnidadesService {
  constructor(@Inject(MYSQL_POOL) private readonly pool: Pool) {}

  async listar(limit: number) {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT * FROM jlv_detmotos WHERE ${FILTRO_UNIDAD_ACTIVA} LIMIT ?`,
      [limit],
    );
    return rows;
  }
}