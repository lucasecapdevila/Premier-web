import { Module } from '@nestjs/common';
import { RemitosService } from './remitos.service.js';
import { RemitosController } from './remitos.controller.js';

@Module({
  providers: [RemitosService],
  controllers: [RemitosController]
})
export class RemitosModule {}
