import { Inject, Injectable } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { MYSQL_POOL } from '../database/database.module.js';

@Injectable()
export class ArticulosService {
  constructor(@Inject(MYSQL_POOL) private readonly pool: Pool) {}

  async buscarArticulos(termino?: string, limit = 20) {
    const lim = Math.min(Math.max(limit, 1), 50);

    if (!termino || termino.trim().length === 0) {
      const [rows] = await this.pool.query<RowDataPacket[]>(
        `SELECT jlv_codart AS codart, jlv_desc AS descripcion, jlv_rubro AS rubro, jlv_prpu AS precio
          FROM jlv_articulo
          WHERE jlv_rubro IN (5, 13, 14)
          ORDER BY jlv_desc ASC
          LIMIT ?`,
        [lim],
      );
      return rows;
    }

    const patron = `%${termino.trim()}%`;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT jlv_codart AS codart, jlv_desc AS descripcion, jlv_rubro AS rubro, jlv_prpu AS precio
        FROM jlv_articulo
        WHERE jlv_rubro IN (5, 13, 14)
          AND (jlv_desc LIKE ? OR CAST(jlv_codart AS CHAR) LIKE ?)
        ORDER BY jlv_desc ASC
        LIMIT ?`,
      [patron, patron, lim],
    );
    return rows;
  }
}
