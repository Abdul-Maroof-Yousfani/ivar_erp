import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
  mixin,
  Type,
} from '@nestjs/common';
import { formatPermissionDeniedMessage } from '../utils/permission-error.util';

/**
 * PermissionGuard Factory
 * Use it like: @UseGuards(JwtAuthGuard, PermissionGuard('permission.name'))
 * Or: @UseGuards(JwtAuthGuard, PermissionGuard(['perm1', 'perm2']))
 */
export const PermissionGuard = (
  requiredPermissions: string | string[],
): Type<CanActivate> => {
  @Injectable()
  class PermissionGuardMixin implements CanActivate {
    canActivate(context: ExecutionContext): boolean {
      const { user } = context.switchToHttp().getRequest();

      const permissionsArray = Array.isArray(requiredPermissions)
        ? requiredPermissions
        : [requiredPermissions];

      if (!user || !user.permissions) {
        throw new ForbiddenException(
          formatPermissionDeniedMessage(permissionsArray),
        );
      }

      // If user has '*' permission, they are super admin/admin and bypass checks
      if (user.permissions.includes('*')) {
        return true;
      }

      const hasPermission = permissionsArray.some((permission) =>
        user.permissions.includes(permission),
      );

      if (!hasPermission) {
        throw new ForbiddenException(
          formatPermissionDeniedMessage(permissionsArray),
        );
      }

      return true;
    }
  }

  return mixin(PermissionGuardMixin);
};
