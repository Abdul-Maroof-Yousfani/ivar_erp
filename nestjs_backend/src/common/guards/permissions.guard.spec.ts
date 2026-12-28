import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './permissions.guard';
import { PermissionGuard } from './permission.guard';

describe('PermissionsGuard & PermissionGuard', () => {
  const createContext = (user?: any): ExecutionContext =>
    ({
      getHandler: () => jest.fn(),
      getClass: () => jest.fn(),
      switchToHttp: () => ({
        getRequest: () => ({ user }),
      }),
    }) as unknown as ExecutionContext;

  describe('PermissionsGuard', () => {
    const createGuard = (requiredPermissions?: string[]) => {
      const reflector = {
        getAllAndOverride: jest.fn().mockReturnValue(requiredPermissions),
      } as unknown as Reflector;
      const prismaMaster = {
        user: { findUnique: jest.fn().mockResolvedValue(null) },
        role: { findUnique: jest.fn().mockResolvedValue(null) },
      } as any;
      const cacheManager = {
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn(),
      } as any;

      return new PermissionsGuard(reflector, prismaMaster, cacheManager);
    };

    it('throws friendly ForbiddenException with admin contact when permission is missing', async () => {
      const guard = createGuard(['hr.attendance.request']);
      const ctx = createContext({
        userId: 'user-1',
        permissions: ['hr.attendance.view'],
      });

      await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
      await expect(guard.canActivate(ctx)).rejects.toThrow(
        "hr.attendance.request: You don't have this permission. Please contact admin.",
      );
    });

    it('throws friendly ForbiddenException when user is missing', async () => {
      const guard = createGuard(['hr.attendance.request']);
      const ctx = createContext(undefined);

      await expect(guard.canActivate(ctx)).rejects.toThrow(
        "hr.attendance.request: You don't have this permission. Please contact admin.",
      );
    });

    it('allows access when user has required permission or wildcard', async () => {
      const guard = createGuard(['hr.attendance.request']);

      await expect(
        guard.canActivate(
          createContext({ permissions: ['hr.attendance.request'] }),
        ),
      ).resolves.toBe(true);

      await expect(
        guard.canActivate(createContext({ permissions: ['*'] })),
      ).resolves.toBe(true);
    });
  });

  describe('PermissionGuard', () => {
    it('throws friendly ForbiddenException when required permission is missing', () => {
      const GuardClass = PermissionGuard('hr.dashboard.view');
      const guard = new GuardClass();

      expect(() =>
        guard.canActivate(
          createContext({ permissions: ['hr.attendance.view'] }),
        ),
      ).toThrow(
        "hr.dashboard.view: You don't have this permission. Please contact admin.",
      );
    });

    it('throws friendly ForbiddenException when user permissions are missing', () => {
      const GuardClass = PermissionGuard('hr.dashboard.view');
      const guard = new GuardClass();

      expect(() => guard.canActivate(createContext({}))).toThrow(
        "hr.dashboard.view: You don't have this permission. Please contact admin.",
      );
    });
  });
});
