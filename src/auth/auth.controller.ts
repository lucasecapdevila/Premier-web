import { BadRequestException, Body, Controller, Get, Post } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import type { UsuarioAutenticado } from './jwt-auth.guard.js';
import { Public } from './public.decorator.js';
import { UsuarioActual } from './usuario-actual.decorator.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  login(@Body() body: { username?: unknown; password?: unknown }) {
    if (typeof body?.username !== 'string' || typeof body?.password !== 'string') {
      throw new BadRequestException('username y password son obligatorios');
    }
    return this.auth.login(body.username, body.password);
  }

  @Get('me')
  me(@UsuarioActual() usuario: UsuarioAutenticado) {
    return usuario;
  }
}