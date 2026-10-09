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
      throw new BadRequestException('Para compras (origen 90), el destino debe ser 1 (Aguilares)');
    }

    if (origen === destino) {
      throw new BadRequestException('El origen y destino no pueden ser iguales');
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
        throw new InternalServerErrorException('Secuencia REMITO_SUC_8 no configurada');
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
              throw new InternalServerErrorException('Secuencia nro_trz no configurada');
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
      if (error instanceof BadRequestException || error instanceof InternalServerErrorException) {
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

    // Consulta consolidada: 1 fila por remito agrupando artículos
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
       ORDER BY m.jlv_nro DESC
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
}