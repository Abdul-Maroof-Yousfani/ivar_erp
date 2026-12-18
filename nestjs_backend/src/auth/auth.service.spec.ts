import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';

describe('AuthService - me & updateMe employee contactNumber', () => {
  const createService = (overrides?: {
    userFindUnique?: jest.Mock;
    userUpdate?: jest.Mock;
    employeeFindUnique?: jest.Mock;
    departmentFindUnique?: jest.Mock;
    designationFindUnique?: jest.Mock;
  }) => {
    const prismaMaster: any = {
      user: {
        findUnique: overrides?.userFindUnique ?? jest.fn(),
        update: overrides?.userUpdate ?? jest.fn(),
      },
    };

    const prisma: any = {
      employee: {
        findUnique: overrides?.employeeFindUnique ?? jest.fn(),
      },
      department: {
        findUnique:
          overrides?.departmentFindUnique ??
          jest.fn().mockResolvedValue({ id: 'dept-1', name: 'FRP' }),
      },
      designation: {
        findUnique:
          overrides?.designationFindUnique ??
          jest.fn().mockResolvedValue({ id: 'desg-1', name: 'Head of FRP' }),
      },
    };

    const service = new AuthService(
      prismaMaster,
      {} as any,
      {} as any,
      prisma,
      {} as any,
      {} as any,
    );

    return { service, prismaMaster, prisma };
  };

  it('includes contactNumber on user.employee in me() without altering user.phone', async () => {
    const userFindUnique = jest
      .fn()
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'skashan360@gmail.com',
        firstName: 'KASHAN',
        lastName: 'ALI',
        phone: null,
        avatar: '/uploads/file-123',
        employeeId: 'IVAR-0003',
        status: 'active',
        roleId: 'role-1',
        role: { name: 'EMPLOYEE', permissions: [] },
        preferences: [],
      })
      .mockResolvedValueOnce({
        roleId: 'role-1',
        roleExpiresAt: null,
        role: { name: 'EMPLOYEE', permissions: [] },
        userPermissions: [],
      });

    const employeeFindUnique = jest.fn().mockResolvedValueOnce({
      id: 'emp-uuid-1',
      employeeId: 'IVAR-0003',
      departmentId: 'dept-1',
      designationId: 'desg-1',
      employeeName: 'KASHAN ALI',
      contactNumber: '03001234567',
    });

    const { service } = createService({ userFindUnique, employeeFindUnique });

    const res = await service.me('user-1');

    expect(res.status).toBe(true);
    expect(employeeFindUnique).toHaveBeenCalledTimes(1);
    expect(employeeFindUnique).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: {
        id: true,
        employeeId: true,
        departmentId: true,
        designationId: true,
        employeeName: true,
        contactNumber: true,
      },
    });
    expect(res.data.phone).toBeNull();
    expect(res.data.avatar).toBe('/api/uploads/file-123');
    expect(res.data.employee.contactNumber).toBe('03001234567');
    expect(res.data.employee.avatarUrl).toBe('/api/uploads/file-123');
    expect(res.data.employee.department).toEqual({ id: 'dept-1', name: 'FRP' });
    expect(res.data.employee.designation).toEqual({ id: 'desg-1', name: 'Head of FRP' });
  });

  it('includes contactNumber on user.employee in updateMe()', async () => {
    const userUpdate = jest.fn().mockResolvedValue({
      id: 'user-1',
      firstName: 'KASHAN',
      lastName: 'ALI',
      phone: '03334445566',
      employeeId: 'IVAR-0003',
      role: { name: 'EMPLOYEE', permissions: [] },
    });

    const employeeFindUnique = jest.fn().mockResolvedValue({
      id: 'emp-uuid-1',
      employeeId: 'IVAR-0003',
      departmentId: 'dept-1',
      designationId: 'desg-1',
      employeeName: 'KASHAN ALI',
      contactNumber: '03001234567',
    });

    const { service } = createService({
      userUpdate,
      employeeFindUnique,
    });

    const res = await service.updateMe('user-1', {
      phone: '03334445566',
      avatarUrl: '/api/uploads/new-pic?companyId=comp-1',
    });

    expect(res.status).toBe(true);
    expect(userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          phone: '03334445566',
          avatar: '/api/uploads/new-pic?companyId=comp-1',
        },
      }),
    );
    expect(res.data.employee.contactNumber).toBe('03001234567');
  });
});

describe('AuthService - concurrent POS Only & HRMS mobile sessions', () => {
  const makeLoginService = (roleName = 'pos-only') => {
    const passwordHash = bcrypt.hashSync('secret123', 4);
    const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
    const findMany = jest.fn().mockResolvedValue([]);
    const createSession = jest.fn().mockResolvedValue({ id: 'session-new' });

    const prismaMaster: any = {
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'user-pos-1',
          email: 'cashier@example.com',
          employeeId: 'EMP-101',
          firstName: 'Ali',
          lastName: 'Raza',
          password: passwordHash,
          status: 'active',
          tenantId: 'tenant-1',
          roleId: 'role-pos-only',
          role: {
            id: 'role-pos-only',
            name: roleName,
            isSystem: false,
            permissions: [
              { permission: { name: 'pos.sale.create', module: 'POS' } },
              { permission: { name: 'hr.dashboard.view', module: 'HR' } },
            ],
          },
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-pos-1',
          email: 'cashier@example.com',
          employeeId: 'EMP-101',
          firstName: 'Ali',
          lastName: 'Raza',
          password: passwordHash,
          status: 'active',
          tenantId: 'tenant-1',
          roleId: 'role-pos-only',
          roleExpiresAt: null,
          role: {
            id: 'role-pos-only',
            name: roleName,
            isSystem: false,
            permissions: [
              { permission: { name: 'pos.sale.create', module: 'POS' } },
              { permission: { name: 'hr.dashboard.view', module: 'HR' } },
            ],
          },
          userPermissions: [],
        }),
      },
      loginHistory: {
        create: jest.fn().mockResolvedValue({ id: 'hist-1' }),
      },
      userSession: {
        findMany,
        deleteMany,
        create: createSession,
      },
      desktopDevice: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };

    const prisma: any = {
      employee: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'emp-uuid-1',
          locationId: 'loc-1',
          status: 'active',
          employeeName: 'Ali Raza',
        }),
      },
      posSession: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };

    const service = new AuthService(
      prismaMaster,
      {} as any,
      {} as any,
      prisma,
      {} as any,
      {} as any,
    );

    return { service, prismaMaster, deleteMany, findMany, createSession };
  };

  it.each([
    {
      label: 'Flutter/Dart mobile HTTP client user-agent',
      userAgent: 'Dart/3.5 (dart:io)',
      meta: undefined,
    },
    {
      label: 'Android OkHttp client user-agent',
      userAgent: 'okhttp/4.12.0',
      meta: undefined,
    },
    {
      label: 'iOS CFNetwork client user-agent',
      userAgent: 'IvarHRMS/1.0 CFNetwork/1498.700.2 Darwin/23.6.0',
      meta: undefined,
    },
    {
      label: 'explicit platform android with generic user-agent',
      userAgent: 'Mozilla/5.0',
      meta: { platform: 'android', fcmToken: 'fcm-123', deviceId: 'dev-1' },
    },
    {
      label: 'employeeId mobile login without mobile user-agent',
      userAgent: undefined,
      meta: { isEmployeeIdLogin: true },
    },
  ])(
    'assigns MOBILE_APP session for HRMS mobile login ($label) without deleting DESKTOP/POS sessions',
    async ({ userAgent, meta }) => {
      const { service, deleteMany, createSession } = makeLoginService('pos-only');

      const res = await service.login(
        'EMP-101',
        'secret123',
        '127.0.0.1',
        userAgent,
        undefined,
        meta,
      );

      expect(res.status).toBe(true);
      expect(deleteMany).toHaveBeenCalledTimes(1);
      expect(deleteMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-pos-1',
          deviceType: 'MOBILE_APP',
        },
      });
      expect(createSession).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-pos-1',
          deviceType: 'MOBILE_APP',
        }),
      });
    },
  );

  it('keeps DESKTOP session type for desktop browser logins and does not delete MOBILE_APP sessions', async () => {
    const { service, deleteMany, createSession } = makeLoginService('pos-only');

    const res = await service.login(
      'cashier@example.com',
      'secret123',
      '127.0.0.1',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      'browser-1',
    );

    expect(res.status).toBe(true);
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-pos-1',
        deviceType: 'DESKTOP',
      },
    });
    expect(createSession).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-pos-1',
        deviceType: 'DESKTOP',
      }),
    });
  });

  it('assigns MOBILE session type for mobile browser logins without deleting DESKTOP or MOBILE_APP sessions', async () => {
    const { service, deleteMany, createSession } = makeLoginService('pos-only');

    const res = await service.login(
      'cashier@example.com',
      'secret123',
      '127.0.0.1',
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',
    );

    expect(res.status).toBe(true);
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-pos-1',
        deviceType: 'MOBILE',
      },
    });
    expect(createSession).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-pos-1',
        deviceType: 'MOBILE',
      }),
    });
  });

  it('assigns POS session type in posUserLoginStandard so mobile app logins never revoke POS terminal sessions', async () => {
    const { service, deleteMany, createSession } = makeLoginService('pos-only');

    const res = await service.posUserLoginStandard(
      'cashier@example.com',
      'secret123',
      {
        terminalId: 'term-1',
        posId: 'pos-1',
        locationId: 'loc-1',
        tenantId: 'tenant-1',
      },
      {
        ip: '127.0.0.1',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      },
    );

    expect(res.status).toBe(true);
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-pos-1',
        deviceType: 'POS',
      },
    });
    expect(createSession).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-pos-1',
        deviceType: 'POS',
      }),
    });
  });

  it('honors ELECTRON deviceType in validateDesktopSession', async () => {
    const { service, prismaMaster, deleteMany, createSession } =
      makeLoginService('pos-only');

    prismaMaster.desktopDevice.findUnique.mockResolvedValue({
      id: 'desktop-dev-1',
      userId: 'user-pos-1',
      machineId: 'machine-1',
      deviceToken: 'tok-1',
      hostname: 'POS-PC-01',
      status: 'active',
      appVersion: '1.0.0',
      user: await prismaMaster.user.findFirst(),
    });
    prismaMaster.desktopDevice.update.mockResolvedValue({});

    const res = await service.validateDesktopSession('tok-1', 'machine-1', {
      ipAddress: '127.0.0.1',
    });

    expect(res.status).toBe(true);
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-pos-1',
        deviceType: 'ELECTRON',
      },
    });
    expect(createSession).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-pos-1',
        deviceType: 'ELECTRON',
      }),
    });
  });
});
