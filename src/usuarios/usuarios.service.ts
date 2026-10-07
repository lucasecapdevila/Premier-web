import { Inject, Injectable } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { MYSQL_POOL } from '../database/database.module.js';

export interface Usuario extends RowDataPacket {
  id: number;
  username: string;
  password_hash: string;
  nombre_operador: string;
  activo: number;
}

@Injectable()
export class UsuariosService {
  constructor(@Inject(MYSQL_POOL) private readonly pool: Pool) {}

  async findByUsername(username: string): Promise<Usuario | null> {
    const [rows] = await this.pool.query<Usuario[]>(
      'SELECT id, username, password_hash, nombre_operador, activo FROM api_usuarios WHERE username = ? LIMIT 1',
      [username],
    );
    return rows[0] ?? null;
  }
}