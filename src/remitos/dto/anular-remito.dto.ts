import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class AnularRemitoDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  motivo: string;
}