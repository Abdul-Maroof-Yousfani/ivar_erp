import {
  IsArray,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
  ArrayMinSize,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ReconcileOmsOrderItemDto {
  @IsString()
  itemId: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  quantity: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  unitPrice: number;
}

export class ReconcileOmsOrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ReconcileOmsOrderItemDto)
  items: ReconcileOmsOrderItemDto[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  deliveryCharges?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  promoDiscountGross?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  voucherAmount?: number;

  @IsOptional()
  @IsBoolean()
  clearRedFlag?: boolean;

  @IsOptional()
  @IsBoolean()
  triggerFbrSync?: boolean;

  @IsOptional()
  @IsString()
  resolutionNote?: string;
}
