import { Body, Controller, DefaultValuePipe, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { RemitosService } from './remitos.service.js';
import { CreateRemitoDto } from './dto/create-remito.dto.js';
import { UsuarioActual } from '../auth/usuario-actual.decorator.js';
import type { UsuarioAutenticado } from '../auth/jwt-auth.guard.js';
import { AnularRemitoDto } from './dto/anular-remito.dto.js';
import { ReemplazarUnidadDto } from './dto/reemplazar-unidad.dto.js';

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

  @Get(':numero')
  findByNumero(@Param('numero', ParseIntPipe) numero: number) {
    return this.remitosService.findByNumero(numero);
  }

  @Post(':numero/anular')
  anularRemito(
    @Param('numero', ParseIntPipe) numero: number,
    @Body() dto: AnularRemitoDto,
    @UsuarioActual() usuario: UsuarioAutenticado,
  ) {
    return this.remitosService.anularRemito(numero, dto, usuario.operador);
  }

  @Get(':numero/unidades-disponibles')
  getUnidadesDisponibles(
    @Param('numero', ParseIntPipe) numero: number,
    @Query('codart', ParseIntPipe) codart: number,
  ) {
    return this.remitosService.getUnidadesDisponiblesParaReemplazo(
      numero,
      codart,
    );
  }

  @Patch(':numero/reemplazar-unidad')
  reemplazarUnidad(
    @Param('numero', ParseIntPipe) numero: number,
    @Body() dto: ReemplazarUnidadDto,
    @UsuarioActual() usuario: UsuarioAutenticado,
  ) {
    return this.remitosService.reemplazarUnidad(
      numero,
      dto,
      usuario.operador,
    );
  }

  @Get('stock-disponible')
    getStockDisponible(
      @Query('codart', ParseIntPipe) codart: number,
      @Query('sucursal', ParseIntPipe) sucursal: number,
      @Query('search') search?: string,
    ) {
  return this.remitosService.getStockDisponible(codart, sucursal, search);
  }
}