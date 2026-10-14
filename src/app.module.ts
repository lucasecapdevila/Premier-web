import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { ConfigModule } from '@nestjs/config';
import { UnidadesModule } from './unidades/unidades.module.js';
import { UsuariosModule } from './usuarios/usuarios.module.js';
import { AuthModule } from './auth/auth.module.js';
import { RemitosModule } from './remitos/remitos.module.js';
import { ArticulosModule } from './articulos/articulos.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    DatabaseModule, 
    HealthModule,
    UnidadesModule,
    UsuariosModule,
    AuthModule,
    RemitosModule,
    ArticulosModule
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
