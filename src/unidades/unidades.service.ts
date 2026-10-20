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
import {
  obtenerNombreColor,
  obtenerNombreSucursal,
} from '../common/catalogos.js';
import {
  EventoTrazabilidad,
  TrazabilidadUnidadResponse,
} from './dto/trazabilidad-unidad-response.dto.js';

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

  async findDisponiblesPorSucursal(sucursal: number, codart: number) {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT 
      id,
      jlv_unicode AS unicode,
      jlv_motor AS motor,
      jlv_chasis AS chasis,
      jlv_color AS color_codigo,
      jlv_codigomoto AS codart
        FROM jlv_detmotos
        WHERE jlv_sucursal = ? 
          AND jlv_codigomoto = ? 
          AND ${FILTRO_UNIDAD_ACTIVA}
        ORDER BY jlv_unicode ASC`,
      [sucursal, codart],
    );

    return rows.map((u) => ({
      ...u,
      color_nombre: obtenerNombreColor(u.color_codigo),
    }));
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
    dto: UpdateUnidadDto,
    operador: string,
  ) {
    const { remito, motivo, motor, chasis, color } = dto;

    if (!motor && !chasis && !color) {
      throw new BadRequestException(
        'Debe enviar al menos un cambio (motor, chasis o color)',
      );
    }

    const conn: PoolConnection = await this.pool.getConnection();

    try {
      await conn.beginTransaction();

      // 1. Validar el remito en jlv_movim (existencia, estado y ventana de 24hs)
      const [filasMovim] = await conn.query<RowDataPacket[]>(
        `SELECT id, jlv_fecha, id_borrado, jlv_estado 
         FROM jlv_movim 
         WHERE jlv_nro = ? AND ${FILTRO_UNIDAD_ACTIVA} 
         FOR UPDATE`,
        [remito],
      );

      if (filasMovim.length === 0) {
        throw new NotFoundException(
          `Remito ${remito} no encontrado o inactivo`,
        );
      }

      // Validación de ventana de 24 horas (hoy o ayer en formato YYYYMMDD)
      const fechaRemito = String(filasMovim[0].jlv_fecha);
      const hoy = new Date();
      const ayer = new Date();
      ayer.setDate(hoy.getDate() - 1);

      const formatearFecha = (d: Date) =>
        d.getFullYear().toString() +
        String(d.getMonth() + 1).padStart(2, '0') +
        String(d.getDate()).padStart(2, '0');

      const fechaHoyStr = formatearFecha(hoy);
      const fechaAyerStr = formatearFecha(ayer);

      if (fechaRemito !== fechaHoyStr && fechaRemito !== fechaAyerStr) {
        throw new BadRequestException(
          `El remito ${remito} excede la ventana de edición permitida (solo remitos de hoy o ayer)`,
        );
      }

      // 2. Validar pertenencia de la unidad al remito vía jlv_motomov
      const [filasPertenencia] = await conn.query<RowDataPacket[]>(
        `SELECT id 
         FROM jlv_motomov 
         WHERE jlv_remitomov = ? AND jlv_unicode = ? AND ${FILTRO_UNIDAD_ACTIVA} 
         LIMIT 1`,
        [remito, unicode],
      );

      if (filasPertenencia.length === 0) {
        throw new BadRequestException(
          `La unidad ${unicode} no pertenece al remito ${remito} o no registra movimientos en él`,
        );
      }

      // 3. Obtener la unidad actual bajo lock en jlv_detmotos
      const [filasUnidad] = await conn.query<RowDataPacket[]>(
        `SELECT id, jlv_unicode, jlv_motor, jlv_chasis, jlv_color, jlv_codigomoto, jlv_remito, jlv_estado 
         FROM jlv_detmotos 
         WHERE jlv_unicode = ? AND ${FILTRO_UNIDAD_ACTIVA} 
         FOR UPDATE`,
        [unicode],
      );

      if (filasUnidad.length === 0) {
        throw new NotFoundException(
          `Unidad con unicode ${unicode} no encontrada o inactiva`,
        );
      }

      const unidadActual = filasUnidad[0];

      // 4. Consultar rubro del artículo para validar si es 13 o 14
      const [filasArticulo] = await conn.query<RowDataPacket[]>(
        `SELECT jlv_rubro FROM jlv_articulo WHERE jlv_codigomoto = ? LIMIT 1`,
        [unidadActual.jlv_codigomoto],
      );

      const rubro =
        filasArticulo.length > 0 ? Number(filasArticulo[0].jlv_rubro) : 0;

      let nuevoMotor: string;
      let nuevoChasis: string;

      if (rubro === 13 || rubro === 14) {
        if (motor || chasis) {
          throw new BadRequestException(
            `Los artículos de rubro ${rubro} no permiten modificar motor ni chasis (usan su unicode)`,
          );
        }
        nuevoMotor = String(unicode);
        nuevoChasis = String(unicode);
      } else {
        nuevoMotor = motor ?? unidadActual.jlv_motor;
        nuevoChasis = chasis ?? unidadActual.jlv_chasis;
      }

      const nuevoColor = color ?? unidadActual.jlv_color;

      // 5. Actualizar jlv_detmotos
      await conn.query(
        `UPDATE jlv_detmotos 
         SET jlv_motor = ?, jlv_chasis = ?, jlv_color = ? 
         WHERE jlv_unicode = ?`,
        [nuevoMotor, nuevoChasis, nuevoColor, unicode],
      );

      // 6. Propagar cambios a jlv_motomov
      await conn.query(
        `UPDATE jlv_motomov 
         SET jlv_motor = ?, jlv_chasis = ?, jlv_color = ? 
         WHERE jlv_unicode = ?`,
        [nuevoMotor, nuevoChasis, nuevoColor, unicode],
      );

      // 7. Actualizar jlv_motivo_edic en jlv_movim
      await conn.query(
        `UPDATE jlv_movim 
         SET jlv_motivo_edic = ? 
         WHERE jlv_nro = ? AND ${FILTRO_UNIDAD_ACTIVA}`,
        [motivo, remito],
      );

      // 8. Registrar auditoría en hist_edic_unidad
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
          remito,
          operador,
          motivo,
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
        remito,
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

  async getTrazabilidadByUnicode(
    unicode: number,
  ): Promise<TrazabilidadUnidadResponse> {
    // 1. Estado actual y datos del artículo bajo filtro activo
    const [unidadRows] = await this.pool.query<RowDataPacket[]>(
      `SELECT 
    dm.id, dm.jlv_unicode, dm.jlv_motor, dm.jlv_chasis, dm.jlv_color,
    dm.jlv_sucursal, dm.jlv_remito, dm.jlv_codigomoto,
    a.jlv_desc AS descripcion
  FROM jlv_detmotos dm
  LEFT JOIN jlv_articulo a ON a.jlv_codart = dm.jlv_codigomoto
  WHERE dm.jlv_unicode = ? 
    AND dm.id_borrado <> 'S' 
    AND dm.jlv_estado <> 9
  LIMIT 1`,
      [unicode],
    );

    if (unidadRows.length === 0) {
      throw new NotFoundException(
        `Unidad con unicode ${unicode} no encontrada o inactiva`,
      );
    }

    const actual = unidadRows[0];

    // 2. Historial de movimientos (jlv_motomov) excluyendo anulaciones (estado 9 y bajas lógicas)
    const [movRows] = await this.pool.query<RowDataPacket[]>(
      `SELECT 
      mm.id,
      mm.jlv_unicode AS unicode,
      mm.jlv_motor AS motor,
      mm.jlv_chasis AS chasis,
      mm.jlv_color AS color_codigo,
      mm.jlv_remitomov AS remito,
      mm.jlv_de AS de,
      mm.jlv_a AS a,
      mm.jlv_operador AS operador,
      mm.jlvd_fechamov AS fecha_dt,
      mm.jlv_fechamov AS fecha_ymd,
      mm.jlv_horamov AS hora
    FROM jlv_motomov mm
    WHERE mm.jlv_unicode = ?
      AND mm.id_borrado <> 'S'
      AND mm.jlv_estado <> 9
    ORDER BY mm.jlvd_fechamov ASC, mm.id ASC`,
      [unicode],
    );

    // 3. Auditoría de rectificaciones físicas (hist_edic_unidad)
    const [auditRows] = await this.pool.query<RowDataPacket[]>(
      `SELECT 
      h.id,
      h.unicode,
      h.remito,
      h.operador,
      h.fecha,
      h.hora,
      h.motivo,
      h.motor_antiguo,
      h.motor_nuevo,
      h.chasis_antiguo,
      h.chasis_nuevo,
      h.color_antiguo,
      h.color_nuevo
    FROM hist_edic_unidad h
    WHERE h.unicode = ?
    ORDER BY h.fecha ASC, h.hora ASC, h.id ASC`,
      [unicode],
    );

    // 4. Mapeo y normalización de eventos
    const eventos: EventoTrazabilidad[] = [];

    for (const m of movRows) {
      const origenId = Number(m.de);
      const destinoId = Number(m.a);
      const tipo: EventoTrazabilidad['tipo'] =
        origenId === 90 ? 'ALTA' : 'TRASLADO';

      const fechaStr = m.fecha_dt
        ? new Date(m.fecha_dt).toISOString().slice(0, 10)
        : String(m.fecha_ymd);

      eventos.push({
        id: m.id,
        tipo,
        fecha: fechaStr,
        hora: m.hora ?? '00:00:00',
        operador: m.operador,
        remito: m.remito ? Number(m.remito) : null,
        origen_id: origenId,
        origen_nombre: obtenerNombreSucursal(origenId),
        destino_id: destinoId,
        destino_nombre: obtenerNombreSucursal(destinoId),
        detalles: {
          motor: m.motor,
          chasis: m.chasis,
          color_codigo: m.color_codigo,
          color_nombre: obtenerNombreColor(m.color_codigo),
        },
      });
    }

    for (const h of auditRows) {
      const cambios: EventoTrazabilidad['detalles']['cambios'] = [];

      if (h.motor_antiguo !== h.motor_nuevo) {
        cambios.push({
          campo: 'Motor',
          anterior: h.motor_antiguo,
          nuevo: h.motor_nuevo,
        });
      }
      if (h.chasis_antiguo !== h.chasis_nuevo) {
        cambios.push({
          campo: 'Chasis',
          anterior: h.chasis_antiguo,
          nuevo: h.chasis_nuevo,
        });
      }
      if (h.color_antiguo !== h.color_nuevo) {
        cambios.push({
          campo: 'Color',
          anterior: obtenerNombreColor(h.color_antiguo),
          nuevo: obtenerNombreColor(h.color_nuevo),
        });
      }

      const fechaStr = h.fecha
        ? new Date(h.fecha).toISOString().slice(0, 10)
        : '';

      eventos.push({
        id: h.id,
        tipo: 'RECTIFICACION',
        fecha: fechaStr,
        hora: h.hora ? String(h.hora) : '00:00:00',
        operador: h.operador,
        remito: h.remito ? Number(h.remito) : null,
        detalles: {
          motivo: h.motivo,
          cambios,
        },
      });
    }

    // 5. Ordenamiento cronológico unificado
    eventos.sort((a, b) => {
      const dtA = `${a.fecha} ${a.hora}`;
      const dtB = `${b.fecha} ${b.hora}`;
      return dtA.localeCompare(dtB);
    });

    return {
      unicode,
      unidad_actual: {
        codart: Number(actual.jlv_codigomoto),
        descripcion: actual.descripcion ?? 'Sin descripción',
        motor: actual.jlv_motor,
        chasis: actual.jlv_chasis,
        color_codigo: actual.jlv_color,
        color_nombre: obtenerNombreColor(actual.jlv_color),
        sucursal_id: Number(actual.jlv_sucursal),
        sucursal_nombre: obtenerNombreSucursal(actual.jlv_sucursal),
        remito_actual: Number(actual.jlv_remito),
      },
      eventos,
    };
  }
}
