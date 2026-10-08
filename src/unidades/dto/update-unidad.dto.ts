import { IsInt, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateUnidadDto {
  @IsInt()
  remito: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  motivo: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  motor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  chasis?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  color?: string;
}