import { DeductionHeadService } from './deduction-head.service';

describe('DeductionHeadService', () => {
  let prisma: any;
  let masterDeleteGuard: any;
  let activityLogs: any;
  let service: DeductionHeadService;

  beforeEach(() => {
    prisma = {
      deductionHead: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
      },
    };
    masterDeleteGuard = {
      checkBlocked: jest.fn().mockResolvedValue(null),
    };
    activityLogs = {
      log: jest.fn().mockResolvedValue(undefined),
    };
    service = new DeductionHeadService(
      masterDeleteGuard,
      prisma,
      activityLogs,
    );
  });

  it('auto-creates active Petty Buyer deduction head when missing', async () => {
    const pettyBuyerHead = {
      id: 'dh-petty-1',
      name: 'Petty Buyer',
      status: 'active',
      isDeleted: false,
    };

    prisma.deductionHead.findFirst.mockResolvedValue(null);
    prisma.deductionHead.create.mockResolvedValue(pettyBuyerHead);
    prisma.deductionHead.findMany.mockResolvedValue([pettyBuyerHead]);

    const result = await service.list();

    expect(prisma.deductionHead.findFirst).toHaveBeenCalledWith({
      where: {
        name: { equals: 'Petty Buyer', mode: 'insensitive' },
      },
      select: { id: true },
    });
    expect(prisma.deductionHead.create).toHaveBeenCalledWith({
      data: { name: 'Petty Buyer', status: 'active' },
    });
    expect(result).toEqual({ status: true, data: [pettyBuyerHead] });
  });

  it('does not recreate Petty Buyer when it already exists', async () => {
    const existingHeads = [
      { id: 'dh-petty-1', name: 'Petty Buyer', status: 'active', isDeleted: false },
      { id: 'dh-tax-1', name: 'Income Tax', status: 'active', isDeleted: false },
    ];

    prisma.deductionHead.findFirst.mockResolvedValue({ id: 'dh-petty-1' });
    prisma.deductionHead.findMany.mockResolvedValue(existingHeads);

    const result = await service.list();

    expect(prisma.deductionHead.create).not.toHaveBeenCalled();
    expect(result).toEqual({ status: true, data: existingHeads });
  });

  it('ignores P2002 unique constraint race during ensureDefaultDeductionHeads', async () => {
    const existingHeads = [
      { id: 'dh-petty-1', name: 'Petty Buyer', status: 'active', isDeleted: false },
    ];

    prisma.deductionHead.findFirst.mockResolvedValue(null);
    prisma.deductionHead.create.mockRejectedValue({ code: 'P2002' });
    prisma.deductionHead.findMany.mockResolvedValue(existingHeads);

    const result = await service.list();

    expect(result).toEqual({ status: true, data: existingHeads });
  });
});
