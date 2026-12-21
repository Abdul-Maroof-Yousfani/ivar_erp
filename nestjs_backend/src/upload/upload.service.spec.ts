import { NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import { Readable } from 'stream';
import { PrismaService } from '../database/prisma.service';
import { UploadService } from './upload.service';

describe('UploadService - multi-tenant public image resolution & compression', () => {
  it('resolves and downloads upload without tenant request context by checking active companies', async () => {
    const mockFile = {
      id: 'file-1',
      filename: 'avatar.jpg',
      mimetype: 'image/jpeg',
      size: 12000,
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

  it('resizes and compresses oversized uploaded images and supports avatar preset', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ivar-upload-test-'));
    try {
      // Generate a high-res noisy 2400x1800 PNG image
      const width = 2400;
      const height = 1800;
      const rawPixels = Buffer.alloc(width * height * 3);
      for (let i = 0; i < rawPixels.length; i += 3) {
        rawPixels[i] = (i * 17) % 256;
        rawPixels[i + 1] = (i * 31) % 256;
        rawPixels[i + 2] = (i * 47) % 256;
      }
      const largePng = await sharp(rawPixels, {
        raw: { width, height, channels: 3 },
      })
        .png()
        .toBuffer();

      const createdRecords: any[] = [];
      const prisma: any = {
        fileUpload: {
          create: jest.fn().mockImplementation(async ({ data }: any) => {
            const rec = { id: `rec-${createdRecords.length + 1}`, createdAt: new Date(), ...data };
            createdRecords.push(rec);
            return rec;
          }),
        },
      };

      const service = new UploadService(prisma, { log: jest.fn() } as any);
      (service as any).uploadRoot = tmpDir;

      const mockFile: any = {
        filename: 'selfie.png',
        mimetype: 'image/png',
        toBuffer: async () => largePng,
      };

      const uploaded = await service.uploadFile(mockFile, 'user-1', undefined, {
        preset: 'avatar',
      });

      expect(uploaded.status).toBe(true);
      expect(uploaded.data.mimetype).toBe('image/jpeg');
      expect(uploaded.data.filename).toBe('selfie.jpg');
      expect(uploaded.data.size).toBeLessThan(largePng.length / 5);

      const savedFilePath = path.join(tmpDir, path.basename(createdRecords[0].path));
      const meta = await sharp(fs.readFileSync(savedFilePath)).metadata();
      expect(meta.width).toBeLessThanOrEqual(400);
      expect(meta.height).toBeLessThanOrEqual(400);
      expect(meta.format).toBe('jpeg');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('auto-compresses oversized stored images on read and serves subsequent reads from cache', async () => {
    const width = 2000;
    const height = 1500;
    const rawPixels = Buffer.alloc(width * height * 3);
    for (let i = 0; i < rawPixels.length; i += 3) {
      rawPixels[i] = (i * 13) % 256;
      rawPixels[i + 1] = (i * 29) % 256;
      rawPixels[i + 2] = (i * 53) % 256;
    }
    const largeJpeg = await sharp(rawPixels, {
      raw: { width, height, channels: 3 },
    })
      .jpeg({ quality: 95 })
      .toBuffer();

    expect(largeJpeg.length).toBeGreaterThan(200 * 1024);

    const mockFile = {
      id: 'big-img-1',
      filename: 'big.jpg',
      mimetype: 'image/jpeg',
      size: largeJpeg.length,
      path: 'uploads/big.jpg',
    };

    const service = new UploadService(
      {} as any,
      { log: jest.fn() } as any,
    );

    const fetchSpy = jest
      .spyOn(service as any, 'fetchUploadAcrossTenants')
      .mockResolvedValue({
        item: mockFile,
        stream: Readable.from(largeJpeg),
      });

    const first = await service.resolveAndDownloadUpload('big-img-1');
    const chunks1: Buffer[] = [];
    for await (const c of first.stream) chunks1.push(Buffer.from(c));
    const out1 = Buffer.concat(chunks1);
    const meta1 = await sharp(out1).metadata();

    expect(first.item.mimetype).toBe('image/jpeg');
    expect(out1.length).toBeLessThan(largeJpeg.length);
    expect(meta1.width).toBeLessThanOrEqual(1200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Second call should hit optimizedImageCache without calling fetchUploadAcrossTenants
    const second = await service.resolveAndDownloadUpload('big-img-1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(second.item.size).toBe(out1.length);
  });
});
