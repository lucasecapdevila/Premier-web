import { Body, Controller, DefaultValuePipe, Get, ParseIntPipe, Post, Query } from '@nestjs/common';
import { RemitosService } from './remitos.service.js';
import { CreateRemitoDto } from './dto/create-remito.dto.js';
import { UsuarioActual } from '../auth/usuario-actual.decorator.js';
import type { UsuarioAutenticado } from '../auth/jwt-auth.guard.js';

@Controller('remitos')
export class RemitosController {
  constructor(private readonly remitosService: RemitosService) {}

  @Post()
  crearRemito(
    @Body() dto: CreateRemitoDto,
    @UsuarioActual() usuario: UsuarioAutenticado,
  ) {
    return this.remitosService.crearRemito(dto, usuario.operador);
  }

  @Get()
  list(
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    return this.remitosService.list(limit, page);
  }
}