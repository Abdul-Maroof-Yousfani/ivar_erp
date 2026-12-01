import { AttendanceService } from './attendance.service';

describe('AttendanceService - Geofence Validation (checkIn / checkOut)', () => {
  const employeeUuid = 'd746f3dc-23a1-472a-9a6f-9cacde25efe9';
  const headOfficeLocation = {
    id: '450404de-0ba0-41ca-a29e-e494177ee65c',
    name: 'Head Office (Karachi)',
    latitude: 24.8450603,
    longitude: 67.0982435,
    geoFenceEnabled: true,
    geoFenceRadius: 20,
  };

  let prisma: any;
  let service: AttendanceService;

  beforeEach(() => {
    prisma = {
      employee: {
        findUnique: jest.fn(),
      },
      attendance: {
        findUnique: jest.fn(),
      },
    };
    const activityLogs: any = { log: jest.fn() };
    const notifications: any = {};
    service = new AttendanceService(prisma, activityLogs, notifications);

    jest
      .spyOn(service, 'create')
      .mockResolvedValue({ status: true, data: { id: 'att-new' } } as any);
    jest
      .spyOn(service, 'update')
      .mockResolvedValue({ status: true, data: { id: 'att-1' } } as any);
  });

  it('blocks checkOut when outside geofence radius and allowRemoteAttendance is false', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: 'Current Location',
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: headOfficeLocation,
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
        latitude: 24.8320318,
        longitude: 67.1720031,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toContain('outside the allowed Head Office (Karachi) radius');
    expect(service.update).not.toHaveBeenCalled();
  });

  it('blocks checkOut when GPS coordinates are missing and geofence is enabled', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: null,
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: headOfficeLocation,
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toContain('GPS location (latitude & longitude) is required');
    expect(service.update).not.toHaveBeenCalled();
  });

  it('allows checkOut when inside geofence radius', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: null,
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: headOfficeLocation,
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
        latitude: 24.8450651,
        longitude: 67.0982528,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(service.update).toHaveBeenCalledTimes(1);
  });

  it('allows checkOut from anywhere when allowRemoteAttendance is true', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: null,
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: true,
      location: headOfficeLocation,
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
        latitude: 24.8320318,
        longitude: 67.1720031,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(service.update).toHaveBeenCalledTimes(1);
  });

  it('allows checkOut when geoFenceEnabled is false on assigned location', async () => {
    prisma.attendance.findUnique.mockResolvedValue({
      id: 'att-1',
      employeeId: employeeUuid,
      checkIn: new Date('2026-12-01T05:00:00Z'),
      checkOut: null,
      location: null,
      notes: null,
    });
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: { ...headOfficeLocation, geoFenceEnabled: false },
    });

    const res = await service.checkOut(
      {
        employeeId: employeeUuid,
        latitude: 24.8320318,
        longitude: 67.1720031,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(true);
    expect(service.update).toHaveBeenCalledTimes(1);
  });

  it('blocks checkIn when outside geofence radius and allowRemoteAttendance is false', async () => {
    prisma.employee.findUnique.mockResolvedValue({
      id: employeeUuid,
      allowRemoteAttendance: false,
      location: headOfficeLocation,
    });

    const res = await service.checkIn(
      {
        employeeId: employeeUuid,
        latitude: 24.8320318,
        longitude: 67.1720031,
      },
      { userId: 'user-1' },
    );

    expect(res.status).toBe(false);
    expect(res.message).toContain('outside the allowed Head Office (Karachi) radius');
    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
  });
});
