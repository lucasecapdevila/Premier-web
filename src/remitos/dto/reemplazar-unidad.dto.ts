import { IsInt, IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class ReemplazarUnidadDto {
  @IsInt()
  codart: number;

  @IsInt()
  unicode_saliente: number;

  @IsInt()
  unicode_entrante: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  motivo: string;
}