import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { MYSQL_POOL } from '../database/database.module.js';

export interface ArticuloCatalogo {
  codart: number;
  descripcion: string;
  rubro: number;
  precio: number;
}

@Injectable()
export class ArticulosService {
  constructor(@Inject(MYSQL_POOL) private readonly pool: Pool) {}

  async buscar(q = '', limit = 20): Promise<ArticuloCatalogo[]> {
    const lim = Math.min(Math.max(limit, 1), 50);
    const busqueda = `%${q.trim()}%`;

    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT 
        jlv_codart AS codart,
        jlv_desc AS descripcion,
        CAST(jlv_rubro AS UNSIGNED) AS rubro,
        CAST(jlv_prpu AS DECIMAL(10,2)) AS precio
       FROM jlv_articulo
       WHERE jlv_rubro IN (5, 13, 14)
         AND (CAST(jlv_codart AS CHAR) LIKE ? OR jlv_desc LIKE ?)
       ORDER BY jlv_desc ASC
       LIMIT ?`,
      [busqueda, busqueda, lim],
    );

    return rows.map((r) => ({
      codart: Number(r.codart),
      descripcion: String(r.descripcion || '').trim(),
      rubro: Number(r.rubro),
      precio: Number(r.precio) || 0,
    }));
  }

  async findByCodigo(codart: number): Promise<ArticuloCatalogo> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT 
        jlv_codart AS codart,
        jlv_desc AS descripcion,
        CAST(jlv_rubro AS UNSIGNED) AS rubro,
        CAST(jlv_prpu AS DECIMAL(10,2)) AS precio
       FROM jlv_articulo
       WHERE jlv_codart = ?
       LIMIT 1`,
      [codart],
    );

    if (rows.length === 0) {
      throw new NotFoundException(`Artículo con código ${codart} no encontrado`);
    }

    const r = rows[0];
    return {
      codart: Number(r.codart),
      descripcion: String(r.descripcion || '').trim(),
      rubro: Number(r.rubro),
      precio: Number(r.precio) || 0,
    };
  }
}