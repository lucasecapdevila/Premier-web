import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateUnidadDto {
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