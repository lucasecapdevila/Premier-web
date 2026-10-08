import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { MYSQL_POOL } from '../database/database.module.js';
import { FILTRO_UNIDAD_ACTIVA } from '../common/filtros.js';
import { UpdateUnidadDto } from './dto/update-unidad.dto.js';

const COLUMNAS_UNIDAD =
  'jlv_unicode, jlv_motor, jlv_chasis, jlv_color, jlv_sucursal, jlv_remito, jlv_codigomoto';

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

  async findByUnicode(unicode: number) {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT ${COLUMNAS_UNIDAD} FROM jlv_detmotos WHERE jlv_unicode = ? AND ${FILTRO_UNIDAD_ACTIVA} LIMIT 1`,
      [unicode],
    );

    if (rows.length === 0) {
      throw new NotFoundException(
        `Unidad con unicode ${unicode} no encontrada o inactiva`,
      );
    }

    return rows[0];
  }

  async updateByUnicode(
    unicode: number,
    cambios: UpdateUnidadDto,
    operador: string,
  ) {
    if (!cambios.motor && !cambios.chasis && !cambios.color) {
      throw new BadRequestException(
        'Debe enviar al menos un campo para actualizar',
      );
    }

    const conn: PoolConnection = await this.pool.getConnection();

    try {
      await conn.beginTransaction();

      const [filas] = await conn.query<RowDataPacket[]>(
        `SELECT jlv_unicode, jlv_motor, jlv_chasis, jlv_color, jlv_codigomoto, jlv_remito 
         FROM jlv_detmotos 
         WHERE jlv_unicode = ? AND ${FILTRO_UNIDAD_ACTIVA} 
         FOR UPDATE`,
        [unicode],
      );

      if (filas.length === 0) {
        throw new NotFoundException(
          `Unidad con unicode ${unicode} no encontrada o inactiva`,
        );
      }

      const unidadActual = filas[0];

      const nuevoMotor = cambios.motor ?? unidadActual.jlv_motor;
      const nuevoChasis = cambios.chasis ?? unidadActual.jlv_chasis;
      const nuevoColor = cambios.color ?? unidadActual.jlv_color;

      await conn.query(
        `UPDATE jlv_detmotos 
         SET jlv_motor = ?, jlv_chasis = ?, jlv_color = ? 
         WHERE jlv_unicode = ?`,
        [nuevoMotor, nuevoChasis, nuevoColor, unicode],
      );

      await conn.query(
        `UPDATE jlv_motomov 
         SET jlv_motor = ?, jlv_chasis = ?, jlv_color = ? 
         WHERE jlv_unicode = ?`,
        [nuevoMotor, nuevoChasis, nuevoColor, unicode],
      );

      await conn.query(
        `INSERT INTO hist_edic_unidad (
          unicode,
          remito,
          operador,
          fecha,
          hora,
          motivo,
          motor_antiguo,
          motor_nuevo,
          chasis_antiguo,
          chasis_nuevo,
          color_antiguo,
          color_nuevo,
          codart_antiguo,
          codart_nuevo
        ) VALUES (
          ?, ?, ?, CURDATE(), CURTIME(), ?,
          ?, ?,
          ?, ?,
          ?, ?,
          ?, ?
        )`,
        [
          unicode,
          unidadActual.jlv_remito ?? null,
          operador,
          'Edición vía API',
          unidadActual.jlv_motor,
          nuevoMotor,
          unidadActual.jlv_chasis,
          nuevoChasis,
          unidadActual.jlv_color,
          nuevoColor,
          unidadActual.jlv_codigomoto,
          unidadActual.jlv_codigomoto,
        ],
      );

      await conn.commit();

      return {
        success: true,
        unicode,
        actualizado: {
          motor: nuevoMotor,
          chasis: nuevoChasis,
          color: nuevoColor,
        },
      };
    } catch (error) {
      await conn.rollback();
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw new InternalServerErrorException(
        `Error al actualizar la unidad: ${(error as Error).message}`,
      );
    } finally {
      conn.release();
    }
  }
}
