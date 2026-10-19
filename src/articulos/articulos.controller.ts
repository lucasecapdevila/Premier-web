import {
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { ArticulosService } from './articulos.service.js';

@Controller('articulos')
export class ArticulosController {
  constructor(private readonly articulosService: ArticulosService) {}

  @Get()
  buscar(
    @Query('q') q = '',
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.articulosService.buscar(q, limit);
  }

  @Get(':codart')
  findByCodigo(@Param('codart', ParseIntPipe) codart: number) {
    return this.articulosService.findByCodigo(codart);
  }
}