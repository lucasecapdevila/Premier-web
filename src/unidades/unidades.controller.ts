import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Query,
} from '@nestjs/common';
import { UnidadesService } from './unidades.service.js';
import { UpdateUnidadDto } from './dto/update-unidad.dto.js';
import { UsuarioActual } from '../auth/usuario-actual.decorator.js';
import type { UsuarioAutenticado } from '../auth/jwt-auth.guard.js';

@Controller('unidades')
export class UnidadesController {
  constructor(private readonly unidades: UnidadesService) {}

  @Get()
  list(@Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number) {
    return this.unidades.list(Math.min(Math.max(limit, 1), 100));
  }

  @Get('stock/disponibles')
  getStockDisponible(
    @Query('sucursal', ParseIntPipe) sucursal: number,
    @Query('codart', ParseIntPipe) codart: number,
  ) {
    return this.unidades.findDisponiblesPorSucursal(sucursal, codart);
  }

  @Get(':unicode')
  findByUnicode(@Param('unicode', ParseIntPipe) unicode: number) {
    return this.unidades.findByUnicode(unicode);
  }

  @Patch(':unicode')
  update(
    @Param('unicode', ParseIntPipe) unicode: number,
    @Body() dto: UpdateUnidadDto,
    @UsuarioActual() usuario: UsuarioAutenticado,
  ) {
    return this.unidades.updateByUnicode(unicode, dto, usuario.operador);
  }

  @Get(':unicode/trazabilidad')
  getTrazabilidad(@Param('unicode', ParseIntPipe) unicode: number) {
    return this.unidades.getTrazabilidadByUnicode(unicode);
  }
}
