import {
  IsNotEmpty,
  IsString,
  IsOptional,
  IsEnum,
  IsNumber,
  IsArray,
  ArrayMinSize,
  ValidateNested,
  Min,
  Max,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AllowanceSlabDto {
  @ApiProperty({ example: 0 })
  @IsNumber({}, { message: 'Min salary must be a number' })
  @Type(() => Number)
  @Min(0, { message: 'Min salary must be >= 0' })
  minSalary: number;

  @ApiPropertyOptional({ example: 30000 })
  @IsOptional()
  @IsNumber({}, { message: 'Max salary must be a number' })
  @Type(() => Number)
  @Min(0, { message: 'Max salary must be >= 0' })
  maxSalary?: number | null;

  @ApiProperty({ example: 1500 })
  @IsNumber({}, { message: 'Allowance amount must be a number' })
  @Type(() => Number)
  @Min(0, { message: 'Allowance amount must be >= 0' })
  amount: number;
}

export class CreateAllowanceHeadDto {
  @ApiProperty({ example: 'House Rent Allowance' })
  @IsNotEmpty()
  @IsString()
  name: string;

  @ApiPropertyOptional({
    example: 'Amount',
    enum: ['Amount', 'Percentage', 'Slab'],
  })
  @IsOptional()
  @IsEnum(['Amount', 'Percentage', 'Slab'])
  calculationType?: string;

  @ApiPropertyOptional({ example: 1000 })
  @ValidateIf((o) => o.calculationType === 'Amount')
  @IsNotEmpty({ message: 'Amount is required when calculation type is Amount' })
  @IsNumber({}, { message: 'Amount must be a number' })
  @Type(() => Number)
  @Min(0, { message: 'Amount must be greater than or equal to 0' })
  amount?: number;

  @ApiPropertyOptional({ example: 10 })
  @ValidateIf((o) => o.calculationType === 'Percentage')
  @IsNotEmpty({
    message: 'Percentage is required when calculation type is Percentage',
  })
  @IsNumber({}, { message: 'Percentage must be a number' })
  @Type(() => Number)
  @Min(0, { message: 'Percentage must be greater than or equal to 0' })
  @Max(100, { message: 'Percentage must be less than or equal to 100' })
  percentage?: number;

  @ApiPropertyOptional({ type: [AllowanceSlabDto] })
  @ValidateIf((o) => o.calculationType === 'Slab')
  @IsArray({ message: 'Slabs must be an array' })
  @ArrayMinSize(1, { message: 'At least one salary slab is required' })
  @ValidateNested({ each: true })
  @Type(() => AllowanceSlabDto)
  slabs?: AllowanceSlabDto[];

  @ApiPropertyOptional({ example: 'active' })
  @IsOptional()
  @IsString()
  status?: string;
}

export class UpdateAllowanceHeadDto {
  @ApiProperty({ example: 'ah-uuid' })
  @IsNotEmpty()
  @IsString()
  id: string;

  @ApiProperty({ example: 'Medical Allowance' })
  @IsNotEmpty()
  @IsString()
  name: string;

  @ApiPropertyOptional({
    example: 'Amount',
    enum: ['Amount', 'Percentage', 'Slab'],
  })
  @IsOptional()
  @IsEnum(['Amount', 'Percentage', 'Slab'])
  calculationType?: string;

  @ApiPropertyOptional({ example: 0 })
  @ValidateIf((o) => o.calculationType === 'Amount')
  @IsOptional()
  @IsNumber({}, { message: 'Amount must be a number' })
  @Type(() => Number)
  @Min(0, { message: 'Amount must be greater than or equal to 0' })
  amount?: number;

  @ApiPropertyOptional({ example: 15 })
  @ValidateIf((o) => o.calculationType === 'Percentage')
  @IsOptional()
  @IsNumber({}, { message: 'Percentage must be a number' })
  @Type(() => Number)
  @Min(0, { message: 'Percentage must be greater than or equal to 0' })
  @Max(100, { message: 'Percentage must be less than or equal to 100' })
  percentage?: number;

  @ApiPropertyOptional({ type: [AllowanceSlabDto] })
  @ValidateIf((o) => o.calculationType === 'Slab')
  @IsOptional()
  @IsArray({ message: 'Slabs must be an array' })
  @ArrayMinSize(1, { message: 'At least one salary slab is required' })
  @ValidateNested({ each: true })
  @Type(() => AllowanceSlabDto)
  slabs?: AllowanceSlabDto[];

  @ApiPropertyOptional({ example: 'active' })
  @IsOptional()
  @IsString()
  status?: string;
}
