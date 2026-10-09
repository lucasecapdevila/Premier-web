import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class UnidadRemitoDto {
  @IsOptional()
  @IsInt()
  id?: number; // Requerido en traslados para identificar la unidad origen

  @IsOptional()
  @IsString()
  @MaxLength(50)
  motor?: string; // Rubro 5 obligatorio en frontend; 13/14 opcional

  @IsOptional()
  @IsString()
  @MaxLength(50)
  chasis?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  color: string;
}

export class ArticuloRemitoDto {
  @IsInt()
  codart: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  observa?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => UnidadRemitoDto)
  unidades: UnidadRemitoDto[];
}

export class CreateRemitoDto {
  @IsInt()
  origen: number; // jlv_de

  @IsInt()
  destino: number; // jlv_a

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ArticuloRemitoDto)
  items: ArticuloRemitoDto[];
}