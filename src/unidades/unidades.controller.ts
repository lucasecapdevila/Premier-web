import { Controller, DefaultValuePipe, Get, ParseIntPipe, Query } from '@nestjs/common';
import { UnidadesService } from './unidades.service.js';

@Controller('unidades')
export class UnidadesController {
  constructor(private readonly unidades: UnidadesService) {}

  @Get()
  listar(@Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number) {
    return this.unidades.listar(Math.min(Math.max(limit, 1), 100));
  }
}