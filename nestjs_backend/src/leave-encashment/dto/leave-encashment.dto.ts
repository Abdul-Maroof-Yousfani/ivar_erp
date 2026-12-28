import {
  IsNotEmpty,
  IsString,
  IsNumber,
  IsOptional,
  IsDateString,
  IsArray,
  ValidateNested,
  Min,
  MaxLength,
  IsIn,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateLeaveEncashmentItemDto {
  @ApiProperty({ example: 'emp-uuid' })
  @IsNotEmpty()
  @IsString()
  employeeId: string;

  @ApiProperty({ example: '2023-01-15' })
  @IsNotEmpty()
  @IsDateString()
  encashmentDate: string; // Date when leave is encashed

  @ApiProperty({ example: 12 })
  @IsNotEmpty()
  @IsNumber()
  encashmentDays: number; // Number of leave days encashed

  @ApiProperty({ example: 5000 })
  @IsNotEmpty()
  @IsNumber()
  encashmentAmount: number; // Total amount to be paid

  @ApiProperty({ example: '02' })
  @IsNotEmpty()
  @IsString()
  paymentMonth: string; // Format: "01" to "12"

  @ApiProperty({ example: '2023' })
  @IsNotEmpty()
  @IsString()
  paymentYear: string; // Format: "YYYY"

  @ApiProperty({ example: '2023-02' })
  @IsNotEmpty()
  @IsString()
  paymentMonthYear: string; // Format: "YYYY-MM"

  @ApiPropertyOptional({ example: 100000 })
  @IsOptional()
  @IsNumber()
  grossSalary?: number; // Employee's gross salary at time of encashment

  @ApiPropertyOptional({ example: 1200000 })
  @IsOptional()
  @IsNumber()
  annualSalary?: number; // Annual salary for per day calculation

  @ApiPropertyOptional({ example: 3287.67 })
  @IsOptional()
  @IsNumber()
  perDayAmount?: number; // Per day amount calculated

  @ApiPropertyOptional({
    example: 'leave-type-uuid',
    description:
      'When provided, balance is validated and amount is calculated on the server',
  })
  @IsOptional()
  @IsString()
  leaveTypeId?: string;

  @ApiPropertyOptional({ example: 'Need cash for family expense' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  employeeNote?: string;
}

export class CreateLeaveEncashmentDto {
  @ApiProperty({ type: [CreateLeaveEncashmentItemDto] })
  @IsNotEmpty()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateLeaveEncashmentItemDto)
  leaveEncashments: CreateLeaveEncashmentItemDto[];
}

export class UpdateLeaveEncashmentDto {
  @ApiPropertyOptional({ example: '2023-01-20' })
  @IsOptional()
  @IsDateString()
  encashmentDate?: string;

  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @IsNumber()
  encashmentDays?: number;

  @ApiPropertyOptional({ example: 6000 })
  @IsOptional()
  @IsNumber()
  encashmentAmount?: number;

  @ApiPropertyOptional({ example: '03' })
  @IsOptional()
  @IsString()
  paymentMonth?: string;

  @ApiPropertyOptional({ example: '2023' })
  @IsOptional()
  @IsString()
  paymentYear?: string;

  @ApiPropertyOptional({ example: '2023-03' })
  @IsOptional()
  @IsString()
  paymentMonthYear?: string;

  @ApiPropertyOptional({ example: 100000 })
  @IsOptional()
  @IsNumber()
  grossSalary?: number;

  @ApiPropertyOptional({ example: 1200000 })
  @IsOptional()
  @IsNumber()
  annualSalary?: number;

  @ApiPropertyOptional({ example: 3287.67 })
  @IsOptional()
  @IsNumber()
  perDayAmount?: number;

  @ApiPropertyOptional({
    example: 'pending',
    enum: ['pending', 'approved', 'rejected'],
  })
  @IsOptional()
  @IsString()
  approvalStatus?: string; // pending, approved, rejected

  @ApiPropertyOptional({ example: 'Policy violation' })
  @IsOptional()
  @IsString()
  rejectionReason?: string;

  @ApiPropertyOptional({
    example: 'active',
    enum: ['pending', 'active', 'completed', 'cancelled', 'rejected'],
  })
  @IsOptional()
  @IsString()
  status?: string; // pending, active, completed, cancelled, rejected
}

export class ApproveLeaveEncashmentDto {
  @ApiPropertyOptional({ example: 'Invalid request' })
  @IsOptional()
  @IsString()
  rejectionReason?: string;

  @ApiPropertyOptional({
    example: 'Leave balance verified',
    description: 'Remarks of the approver (mandatory when rejecting)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;

  @ApiPropertyOptional({
    example: 4,
    description: 'Approver may reduce/change the days (amount recalculated)',
  })
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  days?: number;

  @ApiPropertyOptional({
    example: 13000,
    description: 'Approver may override the final amount',
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  amount?: number;

  @ApiPropertyOptional({
    example: '02',
    description:
      'Payroll month (01-12). Required for HR Admin approval of mobile requests',
  })
  @IsOptional()
  @IsString()
  paymentMonth?: string;

  @ApiPropertyOptional({ example: '2027' })
  @IsOptional()
  @IsString()
  paymentYear?: string;
}

/** Mobile / self-service: employee submits his own encashment request */
export class CreateMyLeaveEncashmentDto {
  @ApiProperty({ example: 'leave-type-uuid' })
  @IsNotEmpty()
  @IsString()
  leaveTypeId: string;

  @ApiProperty({ example: 5, description: 'Number of leave days to encash' })
  @IsNotEmpty()
  @IsNumber()
  @Min(0.01)
  days: number;

  @ApiPropertyOptional({ example: 'Need cash for family expense' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CancelLeaveEncashmentDto {
  @ApiPropertyOptional({ example: 'Applied by mistake' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class ListMyLeaveEncashmentQueryDto {
  @ApiPropertyOptional({
    enum: [
      'submitted',
      'pending_hr_admin',
      'pending_ceo',
      'completed',
      'rejected',
      'cancelled',
    ],
  })
  @IsOptional()
  @IsString()
  @IsIn([
    'submitted',
    'pending_hr_admin',
    'pending_ceo',
    'completed',
    'rejected',
    'cancelled',
  ])
  workflowStatus?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  page?: number;

  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  limit?: number;
}
