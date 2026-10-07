import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { UsuariosService } from '../usuarios/usuarios.service.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly usuarios: UsuariosService,
    private readonly jwt: JwtService,
  ) {}

  async login(username: string, password: string) {
    const usuario = await this.usuarios.findByUsername(username);
    if (
      !usuario ||
      usuario.activo !== 1 ||
      !(await argon2.verify(usuario.password_hash, password))
    ) {
      throw new UnauthorizedException('Credenciales inválidas');
    }
    const payload = { sub: usuario.id, operador: usuario.nombre_operador };
    return { accessToken: await this.jwt.signAsync(payload) };
  }
}