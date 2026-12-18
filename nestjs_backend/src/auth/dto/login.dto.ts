import {
  IsNotEmpty,
  IsString,
  IsOptional,
  Validate,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

@ValidatorConstraint({ name: 'exactlyOneLoginIdentifier', async: false })
export class ExactlyOneLoginIdentifierConstraint
  implements ValidatorConstraintInterface
{
  validate(_: unknown, args: ValidationArguments): boolean {
    const login = args.object as LoginDto;
    return Boolean(login.email) !== Boolean(login.employeeId);
  }

  defaultMessage(): string {
    return 'Exactly one of email or employeeId must be provided';
  }
}

export class LoginDto {
  @ApiPropertyOptional({
    example: 'admin@speedlimit.com or EMP-001',
    description:
      'Email address or employee ID. Existing web clients may continue using this field for either value.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  email?: string;

  @ApiPropertyOptional({
    example: 'EMP-001',
    description: 'Employee ID for mobile login. Send either employeeId or email, not both.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  employeeId?: string;

  @ApiProperty({ example: 'admin123' })
  @Validate(ExactlyOneLoginIdentifierConstraint)
  @IsNotEmpty()
  @IsString()
  password: string;

  @ApiPropertyOptional({ description: 'Optional Firebase FCM token for mobile push notifications' })
  @IsOptional()
  @IsString()
  fcmToken?: string;

  @ApiPropertyOptional({ example: 'android' })
  @IsOptional()
  @IsString()
  platform?: string;

  @ApiPropertyOptional({ description: 'Optional mobile device identifier' })
  @IsOptional()
  @IsString()
  deviceId?: string;

  @ApiPropertyOptional({ description: 'Optional mobile device name' })
  @IsOptional()
  @IsString()
  deviceName?: string;
}

export class RefreshTokenDto {
  @ApiPropertyOptional({
    example: 'eyJhbGciOiJIUzI1NiIsInR5c...',
    description: 'Optional if sent via cookie',
  })
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

export class ChangePasswordDto {
  @ApiProperty({ example: 'old_secure_password' })
  @IsNotEmpty()
  @IsString()
  oldPassword: string;

  @ApiProperty({ example: 'new_secure_password' })
  @IsNotEmpty()
  @IsString()
  newPassword: string;
}

export class UpdateUserProfileDto {
  @ApiPropertyOptional({ example: '550e8400-e29b-41d4-a716-446655440000' })
  @IsOptional()
  @IsString()
  id?: string;

  @ApiPropertyOptional({ example: 'John' })
  @IsOptional()
  @IsString()
  firstName?: string;

  @ApiPropertyOptional({ example: 'Doe' })
  @IsOptional()
  @IsString()
  lastName?: string;

  @ApiPropertyOptional({ example: '+923001234567' })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional({ example: 'https://example.com/avatar.jpg' })
  @IsOptional()
  @IsString()
  avatar?: string;

  @ApiPropertyOptional({ example: 'https://example.com/avatar.jpg' })
  @IsOptional()
  @IsString()
  avatarUrl?: string;

  @ApiPropertyOptional({ example: 'active' })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({ example: 'role-uuid' })
  @IsOptional()
  @IsString()
  roleId?: string;
}
