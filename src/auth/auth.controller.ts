import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { AuthService } from './auth.service.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  login(@Body() body: { username?: unknown; password?: unknown }) {
    if (typeof body?.username !== 'string' || typeof body?.password !== 'string') {
      throw new BadRequestException('username y password son obligatorios');
    }
    return this.auth.login(body.username, body.password);
  }
}