import {
  IsNotEmpty,
  IsString,
  IsNumber,
  IsOptional,
  IsDateString,
  IsArray,
  ValidateNested,
  IsInt,
  IsIn,
  Min,
  Max,
  MinLength,
  MaxLength,
  Matches,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateLoanRequestItemDto {
  @ApiProperty({ example: 'emp-uuid' })
  @IsNotEmpty()
  @IsString()
  employeeId: string;

  @ApiProperty({ example: 'lt-uuid' })
  @IsNotEmpty()
  @IsString()
  loanTypeId: string;

  @ApiProperty({ example: 50000 })
  @IsNotEmpty()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  amount: number;

  @ApiProperty({ example: '2026-12-29' })
  @IsNotEmpty()
  @IsDateString()
  requestedDate: string;

  @ApiPropertyOptional({ example: '2027-01' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'repaymentStartMonthYear must be in YYYY-MM format',
  })
  repaymentStartMonthYear?: string;

  @ApiProperty({ example: 6, minimum: 1, maximum: 6 })
  @IsNotEmpty()
  @IsInt()
  @Min(1)
  @Max(6)
  @Type(() => Number)
  numberOfInstallments: number;

  @ApiProperty({ example: 'Medical expenses' })
  @IsNotEmpty()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason: string;

  @ApiPropertyOptional({ example: 'Urgent' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  additionalDetails?: string;
}

export class CreateLoanRequestDto {
  @ApiProperty({ type: [CreateLoanRequestItemDto] })
  @IsNotEmpty()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateLoanRequestItemDto)
  loanRequests: CreateLoanRequestItemDto[];
}

export class CreateMyLoanRequestDto {
  @ApiProperty({ example: 'lt-uuid' })
  @IsNotEmpty()
  @IsString()
  loanTypeId: string;

  @ApiProperty({ example: 100000 })
  @IsNotEmpty()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  amount: number;

  @ApiProperty({ example: 6, minimum: 1, maximum: 6 })
  @IsNotEmpty()
  @IsInt()
  @Min(1)
  @Max(6)
  @Type(() => Number)
  numberOfInstallments: number;

  @ApiPropertyOptional({ example: '2027-01' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'repaymentStartMonthYear must be in YYYY-MM format',
  })
  repaymentStartMonthYear?: string;

  @ApiProperty({ example: 'Family medical expenses' })
  @IsNotEmpty()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason: string;

  @ApiPropertyOptional({ example: 'Supporting info' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  additionalDetails?: string;
}

export class UpdateLoanRequestDto {
  @ApiPropertyOptional({ example: 'lt-uuid' })
  @IsOptional()
  @IsString()
  loanTypeId?: string;

  @ApiPropertyOptional({ example: 55000 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  amount?: number;

  @ApiPropertyOptional({ example: '2026-12-29' })
  @IsOptional()
  @IsDateString()
  requestedDate?: string;

  @ApiPropertyOptional({ example: '2027-02' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'repaymentStartMonthYear must be in YYYY-MM format',
  })
  repaymentStartMonthYear?: string;

  @ApiPropertyOptional({ example: 6, minimum: 1, maximum: 6 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(6)
  @Type(() => Number)
  numberOfInstallments?: number;

  @ApiPropertyOptional({ example: 'Updated Reason' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional({ example: 'Updated details' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  additionalDetails?: string;
}

export class ApproveLoanRequestDto {
  @ApiPropertyOptional({
    example: 'Verified eligibility and salary ratio. Approved.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;

  @ApiPropertyOptional({ example: 'Incomplete documents' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  rejectionReason?: string;

  @ApiPropertyOptional({
    example: 120000,
    description: 'Optional adjusted amount (only if current step has canAdjust=true)',
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  amount?: number;

  @ApiPropertyOptional({
    example: 6,
    minimum: 1,
    maximum: 6,
    description: 'Optional adjusted installments (only if current step has canAdjust=true)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(6)
  @Type(() => Number)
  numberOfInstallments?: number;

  @ApiPropertyOptional({
    example: '2027-02',
    description: 'Optional adjusted repayment start month (YYYY-MM)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'repaymentStartMonthYear must be in YYYY-MM format',
  })
  repaymentStartMonthYear?: string;
}

export class DisburseLoanDto {
  @ApiPropertyOptional({ example: '2027-01-05' })
  @IsOptional()
  @IsDateString()
  disbursedAt?: string;

  @ApiProperty({
    example: 'bank',
    enum: ['bank', 'cash', 'cheque', 'payroll'],
  })
  @IsNotEmpty()
  @IsString()
  @IsIn(['bank', 'cash', 'cheque', 'payroll'])
  paymentMode: string;

  @ApiPropertyOptional({ example: 'TRX-2027-001' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  paymentReference?: string;

  @ApiProperty({ example: 'Transferred via online banking' })
  @IsNotEmpty()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  remarks: string;
}

export class CancelLoanRequestDto {
  @ApiPropertyOptional({ example: 'No longer required' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

export class ReassignLoanStepDto {
  @ApiProperty({ example: 1 })
  @IsNotEmpty()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  level: number;

  @ApiProperty({ example: 'user-uuid' })
  @IsNotEmpty()
  @IsString()
  approverUserId: string;

  @ApiProperty({ example: 'HOD on leave, reassigned to acting head' })
  @IsNotEmpty()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  remarks: string;
}

export class ListMyLoanQueryDto {
  @ApiPropertyOptional({
    enum: ['pending', 'in_process', 'completed', 'rejected', 'cancelled'],
  })
  @IsOptional()
  @IsString()
  workflowStatus?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @Type(() => Number)
  limit?: number;
}
