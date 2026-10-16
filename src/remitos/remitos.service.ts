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
import { CreateRemitoDto } from './dto/create-remito.dto.js';
import { AnularRemitoDto } from './dto/anular-remito.dto.js';
import { obtenerNombreColor, obtenerNombreSucursal } from '../common/catalogos.js';
import { ReemplazarUnidadDto } from './dto/reemplazar-unidad.dto.js';

@Injectable()
export class RemitosService {
  constructor(@Inject(MYSQL_POOL) private readonly pool: Pool) {}

  private async incrementarTabla(
    conn: PoolConnection,
    rutaDbf: string,
  ): Promise<{ idciur: number; idtabla: number }> {
    await conn.query(
      `UPDATE jlv_nctablas 
       SET jlv_numeracion = jlv_numeracion + 1 
       WHERE jlv_ncdbf = ?`,
      [rutaDbf],
    );

    const [filas] = await conn.query<RowDataPacket[]>(
      `SELECT jlv_numeracion, jlv_idtabla 
       FROM jlv_nctablas 
       WHERE jlv_ncdbf = ? 
       LIMIT 1`,
      [rutaDbf],
    );

    if (filas.length === 0) {
      throw new InternalServerErrorException(
        `No se encontró la ruta en jlv_nctablas: ${rutaDbf}`,
      );
    }

    return {
      idciur: Number(filas[0].jlv_numeracion),
      idtabla: Number(filas[0].jlv_idtabla),
    };
  }

  private async insertarNetmysql(
    conn: PoolConnection,
    idciurRegistro: number,
    idtabla: number,
    fechas: { fechaDt: string; hoyYmd: string; horaStr: string },
  ): Promise<void> {
    const rutaNet = '/SISTROJO/FACTURA/TRANSFER/NETMYSQL.DBF';

    await conn.query(
      `UPDATE jlv_nctablas 
       SET jlv_numeracion = jlv_numeracion + 1 
       WHERE jlv_ncdbf = ?`,
      [rutaNet],
    );

    const [filas] = await conn.query<RowDataPacket[]>(
      `SELECT jlv_numeracion 
       FROM jlv_nctablas 
       WHERE jlv_ncdbf = ? 
       LIMIT 1`,
      [rutaNet],
    );

    if (filas.length === 0) {
      throw new InternalServerErrorException(
        `No se encontró ${rutaNet} en jlv_nctablas`,
      );
    }

    const idciurNet = Number(filas[0].jlv_numeracion);

    await conn.query(
      `INSERT INTO jlv_netmysql (
        jlv_idciur, jlv_centrexiut, jlv_idtabla, jlv_estado,
        jlv_aiut, id_borrado, jlvd_fecha, jlv_fecha,
        jlv_transnet, jlv_bloque, jlv_ncdif, jlv_hora
      ) VALUES (
        ?, ?, ?, 1,
        1, ' ', ?, ?,
        '0', 0, 0, ?
      )`,
      [
        idciurNet,
        idciurRegistro,
        idtabla,
        fechas.fechaDt,
        fechas.hoyYmd,
        fechas.horaStr,
      ],
    );
  }

  async crearRemito(dto: CreateRemitoDto, operador: string) {
    const { origen, destino, items } = dto;

    if (origen === 90 && destino !== 1) {
      throw new BadRequestException(
        'Para compras (origen 90), el destino debe ser 1 (Aguilares)',
      );
    }

    if (origen === destino) {
      throw new BadRequestException(
        'El origen y destino no pueden ser iguales',
      );
    }

    const esTraslado = origen !== 90;
    const conn: PoolConnection = await this.pool.getConnection();

    try {
      await conn.beginTransaction();

      // 1. Obtener secuencia de remito (REMITO_SUC_8) bajo lock
      const [secRemitoRows] = await conn.query<RowDataPacket[]>(
        `SELECT valor_actual FROM secuencias WHERE tipo = 'REMITO_SUC_8' AND estado = 0 FOR UPDATE`,
      );
      if (secRemitoRows.length === 0) {
        throw new InternalServerErrorException(
          'Secuencia REMITO_SUC_8 no configurada',
        );
      }

      const nroRemito = Number(secRemitoRows[0].valor_actual) + 1;

      await conn.query(
        `UPDATE secuencias 
         SET valor_actual = ?, fecha_actualizacion = CURDATE(), hora_actualizacion = CURTIME() 
         WHERE tipo = 'REMITO_SUC_8'`,
        [nroRemito],
      );

      const ahora = new Date();
      const fechaYmd =
        ahora.getFullYear().toString() +
        String(ahora.getMonth() + 1).padStart(2, '0') +
        String(ahora.getDate()).padStart(2, '0');
      const horaStr =
        String(ahora.getHours()).padStart(2, '0') +
        ':' +
        String(ahora.getMinutes()).padStart(2, '0') +
        ':' +
        String(ahora.getSeconds()).padStart(2, '0');
      const fechaDt = `${ahora.toISOString().slice(0, 10)} ${horaStr}`;

      // 2. Procesar artículos
      for (const item of items) {
        const [artRows] = await conn.query<RowDataPacket[]>(
          `SELECT jlv_codart, jlv_rubro, jlv_prpu FROM jlv_articulo WHERE jlv_codart = ? LIMIT 1`,
          [item.codart],
        );
        if (artRows.length === 0) {
          throw new BadRequestException(`El artículo ${item.codart} no existe`);
        }

        const rubro = Number(artRows[0].jlv_rubro);
        if (rubro !== 5 && rubro !== 13 && rubro !== 14) {
          throw new BadRequestException(
            `El artículo ${item.codart} pertenece al rubro ${rubro}. Solo se permiten rubros 5, 13 y 14`,
          );
        }

        const precio = Number(artRows[0].jlv_prpu) || 0;
        const cantidad = item.unidades.length;
        const observa = item.observa ?? '';

        // Estructura temporal para resolver datos antes de armar jlv_detmoto
        const unidadesAProcesar: Array<{
          unicode: number;
          motor: string;
          chasis: string;
          color: string;
          detmotosId?: number;
        }> = [];

        for (const u of item.unidades) {
          if (esTraslado) {
            if (!u.id) {
              throw new BadRequestException(
                `Debe proveer el id de detmotos para trasladar la unidad de color ${u.color}`,
              );
            }

            const [checkRows] = await conn.query<RowDataPacket[]>(
              `SELECT id, jlv_unicode, jlv_motor, jlv_chasis, jlv_color 
               FROM jlv_detmotos 
               WHERE id = ? AND ${FILTRO_UNIDAD_ACTIVA} AND jlv_sucursal = ? 
               FOR UPDATE`,
              [u.id, origen],
            );

            if (checkRows.length === 0) {
              throw new BadRequestException(
                `La unidad con ID ${u.id} ya no está disponible en la sucursal de origen (${origen})`,
              );
            }

            unidadesAProcesar.push({
              unicode: Number(checkRows[0].jlv_unicode),
              motor: checkRows[0].jlv_motor,
              chasis: checkRows[0].jlv_chasis,
              color: checkRows[0].jlv_color,
              detmotosId: u.id,
            });
          } else {
            // Alta: nro_trz bajo lock
            const [secTrzRows] = await conn.query<RowDataPacket[]>(
              `SELECT valor_actual FROM secuencias WHERE tipo = 'nro_trz' AND estado = 0 FOR UPDATE`,
            );
            if (secTrzRows.length === 0) {
              throw new InternalServerErrorException(
                'Secuencia nro_trz no configurada',
              );
            }

            const proximoUnicode = Number(secTrzRows[0].valor_actual) + 1;

            await conn.query(
              `UPDATE secuencias 
               SET valor_actual = ?, fecha_actualizacion = CURDATE(), hora_actualizacion = CURTIME() 
               WHERE tipo = 'nro_trz'`,
              [proximoUnicode],
            );

            let motorFinal: string;
            let chasisFinal: string;

            if (rubro === 13 || rubro === 14) {
              motorFinal = String(proximoUnicode);
              chasisFinal = String(proximoUnicode);
            } else {
              if (!u.motor || !u.chasis) {
                throw new BadRequestException(
                  `Motor y chasis son obligatorios para artículos de rubro ${rubro}`,
                );
              }
              motorFinal = u.motor;
              chasisFinal = u.chasis;
            }

            unidadesAProcesar.push({
              unicode: proximoUnicode,
              motor: motorFinal,
              chasis: chasisFinal,
              color: u.color,
            });
          }
        }

        // Armado del texto jlv_detmoto
        const lineasDetmoto = unidadesAProcesar.map(
          (u) => `Motor: ${u.motor} | Chasis: ${u.chasis} | Color: ${u.color}`,
        );
        const detmoto = lineasDetmoto.join('\n');

        // ================================================================
        // LLAMADA A: SINCRONIZACIÓN E INSERCIÓN DE jlv_movim
        // ================================================================
        const resMovim = await this.incrementarTabla(
          conn,
          '/SISTROJO/FACTURA/TABLAS/MOVIM.DBF',
        );

        await conn.query(
          `INSERT INTO jlv_movim (
            id_borrado, jlv_nro, jlv_codart, jlv_almacen, jlv_almdest,
            jlvd_fecha, jlv_fecha, jlv_de, jlv_a, jlv_cantidad,
            jlv_detmoto, jlv_transfer, jlv_remito, jlv_precio,
            jlv_fabrica, jlv_factura, jlvd_fechafact, jlv_fechafact,
            jlv_observa, jlv_operador, jlv_nrotransf, jlv_respuesta,
            jlv_parcial, jlvd_fechatrans, jlv_fechatrans,
            jlv_sucursal, jlv_tipo, jlv_aiut, jlv_transnet, jlv_estado,
            jlv_motivo_anula, jlv_motivo_edic, jlv_idciur
          ) VALUES (
            '', ?, ?, 100, 100,
            ?, ?, ?, ?, ?,
            ?, 0, 1, ?,
            '', 0, '1900-01-01 00:00:00', '',
            ?, ?, 0, 0,
            0.00, '1900-01-01 00:00:00', '',
            8, 1, 0, '', 0,
            '', '', ?
          )`,
          [
            nroRemito,
            item.codart,
            fechaDt,
            fechaYmd,
            origen,
            destino,
            cantidad,
            detmoto,
            precio,
            observa,
            operador,
            resMovim.idciur,
          ],
        );

        await this.insertarNetmysql(conn, resMovim.idciur, resMovim.idtabla, {
          fechaDt,
          hoyYmd: fechaYmd,
          horaStr,
        });

        // 3. Procesar unidades físicas
        for (const u of unidadesAProcesar) {
          // ================================================================
          // LLAMADA B: SINCRONIZACIÓN Y PERSISTENCIA DE jlv_detmotos
          // ================================================================
          const resDetmotos = await this.incrementarTabla(
            conn,
            '/SISTROJO/FACTURA/TABLAS/DETMOTOS.DBF',
          );

          if (esTraslado) {
            await conn.query(
              `UPDATE jlv_detmotos 
               SET jlv_sucursal = ?, jlv_remito = ?, jlv_idciur = ? 
               WHERE id = ?`,
              [destino, nroRemito, resDetmotos.idciur, u.detmotosId],
            );
          } else {
            await conn.query(
              `INSERT INTO jlv_detmotos (
                id_borrado, jlv_unicode, jlv_motor, jlv_chasis, jlv_color,
                jlv_remito, jlv_codigomoto, jlv_sucursal, jlv_almdest,
                jlv_codexpo, jlv_expo, jlv_estado, jlv_idciur
              ) VALUES (
                '', ?, ?, ?, ?,
                ?, ?, ?, 100,
                0, '', 0, ?
              )`,
              [
                u.unicode,
                u.motor,
                u.chasis,
                u.color,
                nroRemito,
                item.codart,
                destino,
                resDetmotos.idciur,
              ],
            );
          }

          await this.insertarNetmysql(
            conn,
            resDetmotos.idciur,
            resDetmotos.idtabla,
            {
              fechaDt,
              hoyYmd: fechaYmd,
              horaStr,
            },
          );

          // ================================================================
          // LLAMADA C: SINCRONIZACIÓN E INSERCIÓN DE jlv_motomov
          // ================================================================
          const resMotomov = await this.incrementarTabla(
            conn,
            '/SISTROJO/FACTURA/TABLAS/MOTOMOV.DBF',
          );

          await conn.query(
            `INSERT INTO jlv_motomov (
              id_borrado, jlv_unicode, jlv_motor, jlv_chasis, jlv_color,
              jlvd_fechamov, jlv_fechamov, jlv_horamov, jlv_remitomov,
              jlv_codigomoto, jlv_codexpo, jlv_expo, jlv_sucursal,
              jlv_almacen, jlv_almdest, jlv_de, jlv_a, jlv_operador, jlv_estado, jlv_idciur
            ) VALUES (
              '', ?, ?, ?, ?,
              ?, ?, ?, ?,
              ?, 0, '', 8,
              100, 100, ?, ?, ?, 0, ?
            )`,
            [
              u.unicode,
              u.motor,
              u.chasis,
              u.color,
              fechaDt,
              fechaYmd,
              horaStr,
              nroRemito,
              item.codart,
              origen,
              destino,
              operador,
              resMotomov.idciur,
            ],
          );

          await this.insertarNetmysql(
            conn,
            resMotomov.idciur,
            resMotomov.idtabla,
            {
              fechaDt,
              hoyYmd: fechaYmd,
              horaStr,
            },
          );
        }
      }

      await conn.commit();

      return {
        success: true,
        remito: nroRemito,
        origen,
        destino,
        tipo: esTraslado ? 'TRASLADO' : 'COMPRA',
      };
    } catch (error) {
      await conn.rollback();
      if (
        error instanceof BadRequestException ||
        error instanceof InternalServerErrorException
      ) {
        throw error;
      }
      throw new InternalServerErrorException(
        `Error al procesar el remito: ${(error as Error).message}`,
      );
    } finally {
      conn.release();
    }
  }

  async list(limit = 50, page = 1) {
    const lim = Math.min(Math.max(limit, 1), 100);
    const offset = (Math.max(page, 1) - 1) * lim;

    // Calculamos hoy y ayer en formato YYYYMMDD
    const hoy = new Date();
    const ayer = new Date();
    ayer.setDate(hoy.getDate() - 1);

    const formatYmd = (d: Date) =>
      d.getFullYear().toString() +
      String(d.getMonth() + 1).padStart(2, '0') +
      String(d.getDate()).padStart(2, '0');

    const fechaHoyStr = formatYmd(hoy);
    const fechaAyerStr = formatYmd(ayer);

    // En src/remitos/remitos.service.ts -> método list()
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT 
        m.jlv_nro AS nro,
        m.jlv_de AS de,
        m.jlv_a AS a,
        m.jlv_fecha AS fecha,
        m.jlvd_fecha AS fecha_dt,
        m.jlv_operador AS operador,
        m.jlv_estado AS estado,
        m.id_borrado AS id_borrado,
        m.jlv_motivo_anula AS motivo_anula,
        m.jlv_motivo_edic AS motivo_edic,
        COUNT(m.id) AS total_articulos,
        SUM(m.jlv_cantidad) AS total_unidades
      FROM jlv_movim m
      GROUP BY m.jlv_nro, m.jlv_de, m.jlv_a, m.jlv_fecha, m.jlvd_fecha, 
                m.jlv_operador, m.jlv_estado, m.id_borrado, 
                m.jlv_motivo_anula, m.jlv_motivo_edic
      ORDER BY m.jlv_fecha DESC, m.jlvd_fecha DESC, m.jlv_nro DESC
      LIMIT ? OFFSET ?`,
      [lim, offset],
    );

    const resultado = rows.map((r) => {
      const fechaRemito = String(r.fecha);
      const enVentana =
        fechaRemito === fechaHoyStr || fechaRemito === fechaAyerStr;
      const esAnulado = r.estado === 9 || r.id_borrado === 'S';

      return {
        ...r,
        en_ventana_24h: enVentana,
        es_anulado: esAnulado,
      };
    });

    return resultado;
  }

  async findByNumero(numero: number) {
  // 1. Obtener cabecera y artículos desde jlv_movim
  const [cabeceraRows] = await this.pool.query<RowDataPacket[]>(
    `SELECT 
      m.id,
      m.jlv_nro AS nro,
      m.jlv_de AS de,
      m.jlv_a AS a,
      m.jlv_codart AS codart,
      a.jlv_desc AS descripcion,
      m.jlv_cantidad AS cantidad,
      m.jlv_precio AS precio,
      m.jlv_observa AS observa,
      m.jlv_operador AS operador,
      m.jlv_fecha AS fecha,
      m.jlvd_fecha AS fecha_dt,
      m.jlv_estado AS estado,
      m.id_borrado AS id_borrado,
      m.jlv_motivo_anula AS motivo_anula,
      m.jlv_motivo_edic AS motivo_edic
     FROM jlv_movim m
     LEFT JOIN jlv_articulo a ON a.jlv_codart = m.jlv_codart
     WHERE m.jlv_nro = ?
     ORDER BY m.id ASC`,
    [numero],
  );

  if (cabeceraRows.length === 0) {
    throw new NotFoundException(`Remito ${numero} no encontrado`);
  }

  const primerItem = cabeceraRows[0];
  const fechaRemito = String(primerItem.fecha);
  const hoy = new Date();
  const ayer = new Date();
  ayer.setDate(hoy.getDate() - 1);

  const formatYmd = (d: Date) =>
    d.getFullYear().toString() +
    String(d.getMonth() + 1).padStart(2, '0') +
    String(d.getDate()).padStart(2, '0');

  const enVentana =
    fechaRemito === formatYmd(hoy) || fechaRemito === formatYmd(ayer);
  const esAnulado =
    primerItem.estado === 9 || primerItem.id_borrado === 'S';

  // 2. Reconstruir unidades físicas históricas desde jlv_motomov
  const [unidadesRows] = await this.pool.query<RowDataPacket[]>(
    `SELECT 
      mm.id,
      mm.jlv_unicode AS unicode,
      mm.jlv_motor AS motor,
      mm.jlv_chasis AS chasis,
      mm.jlv_color AS color_codigo,
      mm.jlv_codigomoto AS codart,
      a.jlv_desc AS descripcion,
      mm.jlvd_fechamov AS fecha_mov,
      mm.jlv_estado AS estado
     FROM jlv_motomov mm
     LEFT JOIN jlv_articulo a ON a.jlv_codart = mm.jlv_codigomoto
     WHERE mm.jlv_remitomov = ? AND mm.id_borrado <> 'S' AND mm.jlv_estado <> 9
     ORDER BY mm.id ASC`,
    [numero],
  );

  const unidades = unidadesRows.map((u) => ({
    ...u,
    color_nombre: obtenerNombreColor(u.color_codigo),
  }));

  return {
    remito: {
      nro: primerItem.nro,
      de: primerItem.de,
      de_nombre: obtenerNombreSucursal(primerItem.de),
      a: primerItem.a,
      a_nombre: obtenerNombreSucursal(primerItem.a),
      operador: primerItem.operador,
      fecha: primerItem.fecha,
      fecha_dt: primerItem.fecha_dt,
      es_anulado: esAnulado,
      en_ventana_24h: enVentana,
      motivo_anula: primerItem.motivo_anula,
      motivo_edic: primerItem.motivo_edic,
    },
    articulos: cabeceraRows.map((c) => ({
      codart: c.codart,
      descripcion: c.descripcion,
      cantidad: Number(c.cantidad),
      precio: Number(c.precio),
      observa: c.observa,
    })),
    unidades,
    total_unidades: unidades.length,
  };
}

  async anularRemito(numero: number, dto: AnularRemitoDto, operador: string) {
    const { motivo } = dto;
    const motivoLimpio = motivo.trim();

    if (!motivoLimpio) {
      throw new BadRequestException('El motivo de anulación es obligatorio');
    }

    const conn: PoolConnection = await this.pool.getConnection();

    try {
      await conn.beginTransaction();

      // 1. Lock y validación de existencia del remito en jlv_movim
      const [filasMovim] = await conn.query<RowDataPacket[]>(
        `SELECT id, jlv_nro, jlv_de, jlv_a, jlv_fecha, id_borrado, jlv_estado
         FROM jlv_movim
         WHERE jlv_nro = ? AND ${FILTRO_UNIDAD_ACTIVA}
         FOR UPDATE`,
        [numero],
      );

      if (filasMovim.length === 0) {
        throw new NotFoundException(
          `Remito ${numero} no encontrado o ya se encuentra anulado`,
        );
      }

      const primerMovim = filasMovim[0];
      const origen = Number(primerMovim.jlv_de);
      const destino = Number(primerMovim.jlv_a);
      const esTraslado = origen !== 90;

      // 2. Validación de ventana de 24 horas (hoy o ayer en YYYYMMDD)
      const hoy = new Date();
      const ayer = new Date();
      ayer.setDate(hoy.getDate() - 1);
      const formatYmd = (d: Date) =>
        d.getFullYear().toString() +
        String(d.getMonth() + 1).padStart(2, '0') +
        String(d.getDate()).padStart(2, '0');

      const fechaRemito = String(primerMovim.jlv_fecha);
      if (fechaRemito !== formatYmd(hoy) && fechaRemito !== formatYmd(ayer)) {
        throw new BadRequestException(
          `El remito ${numero} excede la ventana permitida para anulación (solo remitos de hoy o ayer)`,
        );
      }

      // 3. Reconstruir unidades asociadas desde jlv_motomov
      const [filasUnidades] = await conn.query<RowDataPacket[]>(
        `SELECT id, jlv_unicode, jlv_motor, jlv_chasis, jlv_color, jlv_codigomoto
         FROM jlv_motomov
         WHERE jlv_remitomov = ? AND id_borrado <> 'S' AND jlv_estado <> 9`,
        [numero],
      );

      if (filasUnidades.length === 0) {
        throw new BadRequestException(
          `El remito ${numero} no registra unidades asociadas en el historial de movimientos`,
        );
      }

      // 4. Validar trazabilidad bajo lock por cada unidad en jlv_detmotos
      for (const u of filasUnidades) {
        const [filasCheck] = await conn.query<RowDataPacket[]>(
          `SELECT id, jlv_unicode, jlv_remito, jlv_sucursal, id_borrado, jlv_estado
           FROM jlv_detmotos
           WHERE jlv_unicode = ? AND ${FILTRO_UNIDAD_ACTIVA}
           FOR UPDATE`,
          [u.jlv_unicode],
        );

        if (filasCheck.length === 0) {
          throw new BadRequestException(
            `La unidad unicode ${u.jlv_unicode} (Motor: ${u.jlv_motor}) no se encuentra activa en el stock`,
          );
        }

        const unidadStock = filasCheck[0];

        // Regla: el remito a anular debe ser el último remito que tocó la unidad
        if (Number(unidadStock.jlv_remito) !== numero) {
          throw new BadRequestException(
            `La unidad unicode ${u.jlv_unicode} registra movimientos posteriores (remito actual: ${unidadStock.jlv_remito}). No es posible anular este remito.`,
          );
        }

        // Regla en traslados: la unidad debe encontrarse aún en la sucursal de destino
        if (esTraslado && Number(unidadStock.jlv_sucursal) !== destino) {
          throw new BadRequestException(
            `La unidad unicode ${u.jlv_unicode} ya no se encuentra en la sucursal destino (${destino}). No es posible anular el traslado.`,
          );
        }
      }

      // Fechas para auditoría e historial
      const ahora = new Date();
      const fechaYmd = formatYmd(ahora);
      const horaStr =
        String(ahora.getHours()).padStart(2, '0') +
        ':' +
        String(ahora.getMinutes()).padStart(2, '0') +
        ':' +
        String(ahora.getSeconds()).padStart(2, '0');
      const fechaDt = `${ahora.toISOString().slice(0, 10)} ${horaStr}`;

      // 5. Baja lógica de la cabecera en jlv_movim y registro en sincronización
      for (const mov of filasMovim) {
        await conn.query(
          `UPDATE jlv_movim
           SET id_borrado = 'S', jlv_estado = 9, jlv_motivo_anula = ?
           WHERE id = ?`,
          [motivoLimpio, mov.id],
        );

        const resMovim = await this.incrementarTabla(
          conn,
          '/SISTROJO/FACTURA/TABLAS/MOVIM.DBF',
        );

        await this.insertarNetmysql(conn, resMovim.idciur, resMovim.idtabla, {
          fechaDt,
          hoyYmd: fechaYmd,
          horaStr,
        });
      }

      // 6. Procesar unidades: revertir en jlv_detmotos e insertar reversión en jlv_motomov
      for (const u of filasUnidades) {
        const resDetmotos = await this.incrementarTabla(
          conn,
          '/SISTROJO/FACTURA/TABLAS/DETMOTOS.DBF',
        );

        if (esTraslado) {
          // Traslado: la unidad vuelve a la sucursal de origen
          await conn.query(
            `UPDATE jlv_detmotos
             SET jlv_sucursal = ?, jlv_idciur = ?
             WHERE jlv_unicode = ?`,
            [origen, resDetmotos.idciur, u.jlv_unicode],
          );
        } else {
          // Compras: baja lógica completa de la unidad
          await conn.query(
            `UPDATE jlv_detmotos
             SET id_borrado = 'S', jlv_estado = 9, jlv_idciur = ?
             WHERE jlv_unicode = ?`,
            [resDetmotos.idciur, u.jlv_unicode],
          );
        }

        await this.insertarNetmysql(
          conn,
          resDetmotos.idciur,
          resDetmotos.idtabla,
          {
            fechaDt,
            hoyYmd: fechaYmd,
            horaStr,
          },
        );

        // Movimiento de reversión en jlv_motomov
        const resMotomov = await this.incrementarTabla(
          conn,
          '/SISTROJO/FACTURA/TABLAS/MOTOMOV.DBF',
        );

        // En caso de compras, la reversión vuelve hacia origen 90; en traslado va de destino a origen
        const deReversion = destino;
        const aReversion = origen;

        await conn.query(
          `INSERT INTO jlv_motomov (
            id_borrado, jlv_unicode, jlv_motor, jlv_chasis, jlv_color,
            jlvd_fechamov, jlv_fechamov, jlv_horamov, jlv_remitomov,
            jlv_codigomoto, jlv_codexpo, jlv_expo, jlv_sucursal,
            jlv_almacen, jlv_almdest, jlv_de, jlv_a, jlv_operador, jlv_estado, jlv_idciur
          ) VALUES (
            '', ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, 0, '', 8,
            100, 100, ?, ?, ?, 9, ?
          )`,
          [
            u.jlv_unicode,
            u.jlv_motor,
            u.jlv_chasis,
            u.jlv_color,
            fechaDt,
            fechaYmd,
            horaStr,
            numero,
            u.jlv_codigomoto,
            deReversion,
            aReversion,
            operador,
            resMotomov.idciur,
          ],
        );

        await this.insertarNetmysql(
          conn,
          resMotomov.idciur,
          resMotomov.idtabla,
          {
            fechaDt,
            hoyYmd: fechaYmd,
            horaStr,
          },
        );
      }

      await conn.commit();

      return {
        success: true,
        remito: numero,
        tipo: esTraslado ? 'TRASLADO_REVERTIDO' : 'COMPRA_DADA_DE_BAJA',
        motivo: motivoLimpio,
        total_unidades_revertidas: filasUnidades.length,
      };
    } catch (error) {
      await conn.rollback();
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException ||
        error instanceof InternalServerErrorException
      ) {
        throw error;
      }
      throw new InternalServerErrorException(
        `Error al anular el remito: ${(error as Error).message}`,
      );
    } finally {
      conn.release();
    }
  }

  async getUnidadesDisponiblesParaReemplazo(
    numeroRemito: number,
    codart: number,
  ) {
    // 1. Obtener datos del remito
    const [remitoRows] = await this.pool.query<RowDataPacket[]>(
      `SELECT jlv_nro, jlv_de, jlv_a, jlv_fecha, id_borrado, jlv_estado
       FROM jlv_movim
       WHERE jlv_nro = ? AND ${FILTRO_UNIDAD_ACTIVA}
       LIMIT 1`,
      [numeroRemito],
    );

    if (remitoRows.length === 0) {
      throw new NotFoundException(
        `Remito ${numeroRemito} no encontrado o inactivo`,
      );
    }

    const remito = remitoRows[0];
    const origen = Number(remito.jlv_de);

    if (origen === 90) {
      throw new BadRequestException(
        'Los remitos de compra (origen 90) no admiten reemplazo de unidades de stock',
      );
    }

    // 2. Unidades activas del artículo en la sucursal origen que no estén ya en este remito
    const [disponibles] = await this.pool.query<RowDataPacket[]>(
      `SELECT 
        dm.id,
        dm.jlv_unicode AS unicode,
        dm.jlv_motor AS motor,
        dm.jlv_chasis AS chasis,
        dm.jlv_color AS color_codigo,
        dm.jlv_codigomoto AS codart
       FROM jlv_detmotos dm
       WHERE dm.jlv_codigomoto = ?
         AND dm.jlv_sucursal = ?
         AND dm.jlv_remito <> ?
         AND ${FILTRO_UNIDAD_ACTIVA}
       ORDER BY dm.jlv_unicode ASC`,
      [codart, origen, numeroRemito],
    );

    return disponibles.map((u) => ({
      ...u,
      color_nombre: obtenerNombreColor(u.color_codigo),
    }));
  }

  async reemplazarUnidad(
    numeroRemito: number,
    dto: ReemplazarUnidadDto,
    operador: string,
  ) {
    const { codart, unicode_saliente, unicode_entrante, motivo } = dto;

    if (unicode_saliente === unicode_entrante) {
      throw new BadRequestException(
        'La unidad saliente y entrante no pueden ser la misma',
      );
    }

    const conn: PoolConnection = await this.pool.getConnection();

    try {
      await conn.beginTransaction();

      // 1. Validar remito bajo lock
      const [filasMovim] = await conn.query<RowDataPacket[]>(
        `SELECT id, jlv_nro, jlv_de, jlv_a, jlv_fecha, id_borrado, jlv_estado
         FROM jlv_movim
         WHERE jlv_nro = ? AND jlv_codart = ? AND ${FILTRO_UNIDAD_ACTIVA}
         FOR UPDATE`,
        [numeroRemito, codart],
      );

      if (filasMovim.length === 0) {
        throw new NotFoundException(
          `Remito ${numeroRemito} con artículo ${codart} no encontrado o inactivo`,
        );
      }

      const movim = filasMovim[0];
      const origen = Number(movim.jlv_de);
      const destino = Number(movim.jlv_a);

      if (origen === 90) {
        throw new BadRequestException(
          'Los remitos de compra no permiten reemplazo de unidades de stock',
        );
      }

      // Ventana de 24 horas
      const hoy = new Date();
      const ayer = new Date();
      ayer.setDate(hoy.getDate() - 1);
      const formatYmd = (d: Date) =>
        d.getFullYear().toString() +
        String(d.getMonth() + 1).padStart(2, '0') +
        String(d.getDate()).padStart(2, '0');

      const fechaRemito = String(movim.jlv_fecha);
      if (fechaRemito !== formatYmd(hoy) && fechaRemito !== formatYmd(ayer)) {
        throw new BadRequestException(
          `El remito ${numeroRemito} excede la ventana permitida para modificaciones (solo hoy o ayer)`,
        );
      }

      // 2. Validar unidad saliente bajo lock
      const [checkSaliente] = await conn.query<RowDataPacket[]>(
        `SELECT id, jlv_unicode, jlv_motor, jlv_chasis, jlv_color, jlv_sucursal, jlv_remito
         FROM jlv_detmotos
         WHERE jlv_unicode = ? AND jlv_codigomoto = ? AND ${FILTRO_UNIDAD_ACTIVA}
         FOR UPDATE`,
        [unicode_saliente, codart],
      );

      if (checkSaliente.length === 0) {
        throw new BadRequestException(
          `La unidad saliente (${unicode_saliente}) no existe activa para el artículo ${codart}`,
        );
      }

      const unidadSaliente = checkSaliente[0];

      if (Number(unidadSaliente.jlv_remito) !== numeroRemito) {
        throw new BadRequestException(
          `La unidad saliente (${unicode_saliente}) registra movimientos posteriores. No se puede reemplazar.`,
        );
      }

      if (Number(unidadSaliente.jlv_sucursal) !== destino) {
        throw new BadRequestException(
          `La unidad saliente (${unicode_saliente}) ya no se encuentra en la sucursal de destino (${destino})`,
        );
      }

      // 3. Validar unidad entrante bajo lock
      const [checkEntrante] = await conn.query<RowDataPacket[]>(
        `SELECT id, jlv_unicode, jlv_motor, jlv_chasis, jlv_color, jlv_sucursal, jlv_remito
         FROM jlv_detmotos
         WHERE jlv_unicode = ? AND jlv_codigomoto = ? AND ${FILTRO_UNIDAD_ACTIVA}
         FOR UPDATE`,
        [unicode_entrante, codart],
      );

      if (checkEntrante.length === 0) {
        throw new BadRequestException(
          `La unidad entrante (${unicode_entrante}) no existe activa para el artículo ${codart}`,
        );
      }

      const unidadEntrante = checkEntrante[0];

      if (Number(unidadEntrante.jlv_sucursal) !== origen) {
        throw new BadRequestException(
          `La unidad entrante (${unicode_entrante}) no está disponible en la sucursal de origen (${origen})`,
        );
      }

      // Fechas
      const ahora = new Date();
      const fechaYmd = formatYmd(ahora);
      const horaStr =
        String(ahora.getHours()).padStart(2, '0') +
        ':' +
        String(ahora.getMinutes()).padStart(2, '0') +
        ':' +
        String(ahora.getSeconds()).padStart(2, '0');
      const fechaDt = `${ahora.toISOString().slice(0, 10)} ${horaStr}`;

      // 4. Revertir unidad saliente a sucursal origen
      const resSyncSaliente = await this.incrementarTabla(
        conn,
        '/SISTROJO/FACTURA/TABLAS/DETMOTOS.DBF',
      );

      await conn.query(
        `UPDATE jlv_detmotos
         SET jlv_sucursal = ?, jlv_idciur = ?
         WHERE id = ?`,
        [origen, resSyncSaliente.idciur, unidadSaliente.id],
      );

      await this.insertarNetmysql(
        conn,
        resSyncSaliente.idciur,
        resSyncSaliente.idtabla,
        { fechaDt, hoyYmd: fechaYmd, horaStr },
      );

      // Desactivar el movimiento erróneo previo en jlv_motomov para que Seguimiento de Stock lo ignore
      await conn.query(
        `UPDATE jlv_motomov
         SET jlv_estado = 9, id_borrado = 'S'
         WHERE jlv_remitomov = ? AND jlv_unicode = ? AND jlv_codigomoto = ?`,
        [numeroRemito, unicode_saliente, codart],
      );

      // Movimiento de anulación/reversión en jlv_motomov con estado 9
      const resSyncMotomovSaliente = await this.incrementarTabla(
        conn,
        '/SISTROJO/FACTURA/TABLAS/MOTOMOV.DBF',
      );

      await conn.query(
        `INSERT INTO jlv_motomov (
          id_borrado, jlv_unicode, jlv_motor, jlv_chasis, jlv_color,
          jlvd_fechamov, jlv_fechamov, jlv_horamov, jlv_remitomov,
          jlv_codigomoto, jlv_codexpo, jlv_expo, jlv_sucursal,
          jlv_almacen, jlv_almdest, jlv_de, jlv_a, jlv_operador, jlv_estado, jlv_idciur
        ) VALUES (
          'S', ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, 0, '', 8,
          100, 100, ?, ?, ?, 9, ?
        )`,
        [
          unidadSaliente.jlv_unicode,
          unidadSaliente.jlv_motor,
          unidadSaliente.jlv_chasis,
          unidadSaliente.jlv_color,
          fechaDt,
          fechaYmd,
          horaStr,
          numeroRemito,
          codart,
          destino,
          origen,
          operador,
          resSyncMotomovSaliente.idciur,
        ],
      );

      await this.insertarNetmysql(
        conn,
        resSyncMotomovSaliente.idciur,
        resSyncMotomovSaliente.idtabla,
        { fechaDt, hoyYmd: fechaYmd, horaStr },
      );

      // 5. Transferir unidad entrante a sucursal destino
      const resSyncEntrante = await this.incrementarTabla(
        conn,
        '/SISTROJO/FACTURA/TABLAS/DETMOTOS.DBF',
      );

      await conn.query(
        `UPDATE jlv_detmotos
         SET jlv_sucursal = ?, jlv_remito = ?, jlv_idciur = ?
         WHERE id = ?`,
        [destino, numeroRemito, resSyncEntrante.idciur, unidadEntrante.id],
      );

      await this.insertarNetmysql(
        conn,
        resSyncEntrante.idciur,
        resSyncEntrante.idtabla,
        { fechaDt, hoyYmd: fechaYmd, horaStr },
      );

      // Movimiento regular para la unidad entrante en jlv_motomov
      const resSyncMotomovEntrante = await this.incrementarTabla(
        conn,
        '/SISTROJO/FACTURA/TABLAS/MOTOMOV.DBF',
      );

      await conn.query(
        `INSERT INTO jlv_motomov (
          id_borrado, jlv_unicode, jlv_motor, jlv_chasis, jlv_color,
          jlvd_fechamov, jlv_fechamov, jlv_horamov, jlv_remitomov,
          jlv_codigomoto, jlv_codexpo, jlv_expo, jlv_sucursal,
          jlv_almacen, jlv_almdest, jlv_de, jlv_a, jlv_operador, jlv_estado, jlv_idciur
        ) VALUES (
          '', ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, 0, '', 8,
          100, 100, ?, ?, ?, 0, ?
        )`,
        [
          unidadEntrante.jlv_unicode,
          unidadEntrante.jlv_motor,
          unidadEntrante.jlv_chasis,
          unidadEntrante.jlv_color,
          fechaDt,
          fechaYmd,
          horaStr,
          numeroRemito,
          codart,
          origen,
          destino,
          operador,
          resSyncMotomovEntrante.idciur,
        ],
      );

      await this.insertarNetmysql(
        conn,
        resSyncMotomovEntrante.idciur,
        resSyncMotomovEntrante.idtabla,
        { fechaDt, hoyYmd: fechaYmd, horaStr },
      );

      // 6. Actualizar jlv_detmoto y jlv_motivo_edic en jlv_movim
      const [unidadesActivasRemito] = await conn.query<RowDataPacket[]>(
        `SELECT jlv_motor, jlv_chasis, jlv_color
         FROM jlv_motomov
         WHERE jlv_remitomov = ? AND jlv_codigomoto = ? AND id_borrado <> 'S' AND jlv_estado <> 9`,
        [numeroRemito, codart],
      );

      const nuevoDetmoto = unidadesActivasRemito
        .map(
          (u) =>
            `Motor: ${u.jlv_motor} | Chasis: ${u.jlv_chasis} | Color: ${u.jlv_color}`,
        )
        .join('\n');

      await conn.query(
        `UPDATE jlv_movim
         SET jlv_detmoto = ?, jlv_motivo_edic = ?
         WHERE id = ?`,
        [nuevoDetmoto, motivo.trim(), movim.id],
      );

      await conn.commit();

      return {
        success: true,
        remito: numeroRemito,
        articulo: codart,
        reemplazo: {
          saliente: unicode_saliente,
          entrante: unicode_entrante,
        },
        motivo: motivo.trim(),
      };
    } catch (error) {
      await conn.rollback();
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException ||
        error instanceof InternalServerErrorException
      ) {
        throw error;
      }
      throw new InternalServerErrorException(
        `Error al reemplazar la unidad: ${(error as Error).message}`,
      );
    } finally {
      conn.release();
    }
  }

  async getStockDisponible(codart: number, sucursal: number, search?: string) {
    let query = `
    SELECT
      id,
      jlv_unicode AS unicode,
      jlv_motor AS motor,
      jlv_chasis AS chasis,
      jlv_color AS color_codigo,
      jlv_sucursal AS sucursal
    FROM jlv_detmotos
    WHERE jlv_codigomoto = ?
      AND jlv_sucursal = ?
      AND ${FILTRO_UNIDAD_ACTIVA}
  `;
    const params: any[] = [codart, sucursal];

    if (search && search.trim().length > 0) {
      query += ` AND (jlv_motor LIKE ? OR jlv_chasis LIKE ?)`;
      const patron = `%${search.trim()}%`;
      params.push(patron, patron);
    }

    query += ` ORDER BY id ASC LIMIT 200`;

    const [rows] = await this.pool.query<RowDataPacket[]>(query, params);

    return rows.map((u) => ({
      ...u,
      color_nombre: obtenerNombreColor(u.color_codigo),
    }));
  }
}
