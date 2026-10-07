import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { MYSQL_POOL } from '../database/database.module.js';
import { FILTRO_UNIDAD_ACTIVA } from '../common/filtros.js';

const COLUMNAS_UNIDAD =
  'id, jlv_unicode, jlv_motor, jlv_chasis, jlv_color, jlv_sucursal, jlv_remito, jlv_codigomoto';

@Injectable()
export class UnidadesService {
  constructor(@Inject(MYSQL_POOL) private readonly pool: Pool) {}

  async list(limit: number) {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT ${COLUMNAS_UNIDAD} FROM jlv_detmotos WHERE ${FILTRO_UNIDAD_ACTIVA} LIMIT ?`,
      [limit],
    );
    return rows;
  }

  async findOne(id: number) {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT ${COLUMNAS_UNIDAD} FROM jlv_detmotos WHERE id = ? AND ${FILTRO_UNIDAD_ACTIVA} LIMIT 1`,
      [id],
    );
    if (rows.length === 0) {
      throw new NotFoundException(`Unidad ${id} no encontrada`);
    }
    return rows[0];
  }
}