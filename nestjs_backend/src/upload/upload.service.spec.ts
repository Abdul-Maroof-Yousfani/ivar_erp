import { NotFoundException } from '@nestjs/common';
import { Readable } from 'stream';
import { PrismaService } from '../database/prisma.service';
import { UploadService } from './upload.service';

describe('UploadService - multi-tenant public image resolution', () => {
  it('resolves and downloads upload without tenant request context by checking active companies', async () => {
    const mockFile = {
      id: 'file-1',
      filename: 'avatar.jpg',
      mimetype: 'image/jpeg',
      path: 'uploads/avatar.jpg',
    };

    const prisma: any = {
      fileUpload: {
        findUnique: jest.fn().mockImplementation(async () => {
          const store = PrismaService.asyncLocalStorage.getStore();
          if (store?.companyId === 'comp-2') return mockFile;
          return null;
        }),
      },
    };

    const prismaMaster: any = {
      company: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'comp-1',
            dbUrl: 'postgresql://u:p@localhost:5432/db1',
            tenant: { id: 'tenant-1', isActive: true },
          },
          {
            id: 'comp-2',
            dbUrl: 'postgresql://u:p@localhost:5432/db2',
            tenant: { id: 'tenant-2', isActive: true },
          },
        ]),
      },
    };

    const service = new UploadService(
      prisma,
      { log: jest.fn() } as any,
      prismaMaster,
      { decrypt: jest.fn() } as any,
    );

    const downloadSpy = jest
      .spyOn(service, 'downloadUpload')
      .mockResolvedValue({ item: mockFile, stream: Readable.from(['ok']) });

    const result = await service.resolveAndDownloadUpload('file-1');

    expect(result.item).toEqual(mockFile);
    expect(downloadSpy).toHaveBeenCalledWith('file-1');
  });

  it('throws NotFoundException when file does not exist in any active tenant', async () => {
    const prisma: any = {
      fileUpload: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };
    const prismaMaster: any = {
      company: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'comp-1',
            dbUrl: 'postgresql://u:p@localhost:5432/db1',
            tenant: { id: 'tenant-1', isActive: true },
          },
        ]),
      },
    };

    const service = new UploadService(
      prisma,
      { log: jest.fn() } as any,
      prismaMaster,
      { decrypt: jest.fn() } as any,
    );

    await expect(service.resolveAndDownloadUpload('missing')).rejects.toThrow(
      NotFoundException,
    );
  });
});
