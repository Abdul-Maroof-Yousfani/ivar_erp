import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  Min,
  IsDateString,
  IsArray,
  ArrayMinSize,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateTrackerAccessoryDto {
  @IsString()
  @IsNotEmpty()
  itemId: string;

  @IsString()
  @IsOptional()
  warehouseId?: string;

  @IsNumber()
  @Min(0.0001)
  @Type(() => Number)
  qtyIssued: number;

  @IsString()
  @IsOptional()
  notes?: string;
}

export class CreateFabricIssueDto {
  @IsString()
  @IsNotEmpty()
  supplierId: string;

  @IsString()
  @IsNotEmpty()
  itemId: string;

  @IsNumber()
  @Min(0.0001)
  @Type(() => Number)
  qtyIssued: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  unitCost?: number;

  @IsString()
  @IsNotEmpty()
  warehouseId: string;

  @IsDateString()
  @IsOptional()
  issueDate?: string;

  @IsString()
  @IsOptional()
  notes?: string;

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => CreateTrackerAccessoryDto)
  accessories?: CreateTrackerAccessoryDto[];
}

export class AddTrackerAccessoriesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateTrackerAccessoryDto)
  accessories: CreateTrackerAccessoryDto[];
}
