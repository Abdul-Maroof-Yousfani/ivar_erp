import {
  IsOptional,
  IsNumber,
  Min,
  IsDateString,
  IsString,
  IsNotEmpty,
  IsArray,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class UpdateAccessoryConsumptionDto {
  @IsString()
  @IsNotEmpty()
  trackerAccessoryId: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  qtyUsed?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  qtyReturned?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  qtyShortage?: number;
}

export class UpdateConsumptionDto {
  @IsNumber()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  qtyUsed?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  qtyReturned?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  qtyShortage?: number;

  @IsDateString()
  @IsOptional()
  consumptionDate?: string;

  @IsString()
  @IsOptional()
  notes?: string;

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => UpdateAccessoryConsumptionDto)
  accessories?: UpdateAccessoryConsumptionDto[];
}
