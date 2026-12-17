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
