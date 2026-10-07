import { Module } from '@nestjs/common';
import { UnidadesService } from './unidades.service.js';
import { UnidadesController } from './unidades.controller.js';

@Module({
  providers: [UnidadesService],
  controllers: [UnidadesController]
})
export class UnidadesModule {}
