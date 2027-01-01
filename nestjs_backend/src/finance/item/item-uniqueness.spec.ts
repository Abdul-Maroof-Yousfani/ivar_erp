import * as fs from 'fs';
import * as path from 'path';
import { ItemService } from './item.service';
import {
  createInFileDuplicateTracker,
  findInFileDuplicates,
} from './item-uniqueness.util';
import { UploadProcessor } from '../../queue/processors/upload.processor';
import { CsvParserService } from '../../common/services/csv-parser.service';
import { ItemValidatorService } from '../../common/services/item-validator.service';

describe('Item Uniqueness (Description + Size + Color & BarCode)', () => {
  describe('ItemService.create & ItemService.update', () => {
    function createMockItemService(initialItems: any[]) {
      const items = initialItems.map((it) => ({ ...it }));
      const prisma: any = {
        $queryRaw: jest.fn().mockResolvedValue([{ itemId: '000010' }]),
        item: {
          findUnique: jest.fn(async ({ where }: any) => {
            return items.find((i) => i.id === where.id || i.itemId === where.itemId) || null;
          }),
          findFirst: jest.fn(async ({ where }: any) => {
            return (
              items.find((i) => {
                if (where?.id?.not && i.id === where.id.not) return false;
                if (where?.barCode?.equals) {
                  const target = where.barCode.equals.toLowerCase();
                  if ((i.barCode || '').toLowerCase() !== target) return false;
                }
                if (where?.description?.equals) {
                  const targetDesc = where.description.equals.toLowerCase();
                  if ((i.description || '').toLowerCase() !== targetDesc) return false;
                  if ((i.sizeId ?? null) !== (where.sizeId ?? null)) return false;
                  if ((i.colorId ?? null) !== (where.colorId ?? null)) return false;
                }
                return true;
              }) || null
            );
          }),
          create: jest.fn(async ({ data }: any) => {
            const created = { id: `uuid-${items.length + 1}`, ...data };
            items.push(created);
            return created;
          }),
          update: jest.fn(async ({ where, data }: any) => {
            const idx = items.findIndex((i) => i.id === where.id);
            items[idx] = { ...items[idx], ...data };
            return items[idx];
          }),
        },
      };
      const activityLogs: any = { log: jest.fn() };
      return { service: new ItemService(prisma, activityLogs), prisma, items };
    }

    it('rejects creating a duplicate item with the same description, size, and color (case-insensitive & trimmed)', async () => {
      const { service, prisma } = createMockItemService([
        {
          id: 'item-1',
          itemId: '000001',
          sku: 'IVAR-POLO',
          barCode: '106879',
          description: 'Classic Polo Shirt',
          sizeId: 'size-m',
          colorId: 'color-black',
          size: { name: 'M' },
          color: { name: 'Black' },
        },
      ]);

      const res = await service.create({
        sku: 'IVAR-POLO-NEW',
        barCode: '999999',
        description: '  classic polo shirt  ',
        sizeId: 'size-m',
        colorId: 'color-black',
      } as any);

      expect(res.status).toBe(false);
      expect(res.message).toContain('Classic Polo Shirt');
      expect(res.message).toContain('already exists');
      expect(prisma.item.create).not.toHaveBeenCalled();
    });

    it('rejects creating an item with a duplicate barcode (case-insensitive & trimmed)', async () => {
      const { service, prisma } = createMockItemService([
        {
          id: 'item-1',
          itemId: '000001',
          sku: 'IVAR-POLO',
          barCode: 'IVCFQZ001',
          description: 'Classic Polo Shirt',
          sizeId: 'size-m',
          colorId: 'color-black',
        },
      ]);

      const res = await service.create({
        sku: 'IVAR-OTHER',
        barCode: '  ivcfqz001 ',
        description: 'Different Shirt',
        sizeId: 'size-l',
        colorId: 'color-navy',
      } as any);

      expect(res.status).toBe(false);
      expect(res.message).toContain('barcode');
      expect(prisma.item.create).not.toHaveBeenCalled();
    });

    it('allows creating a variant with the same description when size or color differs', async () => {
      const { service, prisma } = createMockItemService([
        {
          id: 'item-1',
          itemId: '000001',
          sku: 'IVAR-POLO',
          barCode: '106879',
          description: 'Classic Polo Shirt',
          sizeId: 'size-m',
          colorId: 'color-black',
        },
      ]);

      const res = await service.create({
        sku: 'IVAR-POLO',
        barCode: '106880',
        description: 'Classic Polo Shirt',
        sizeId: 'size-l',
        colorId: 'color-black',
      } as any);

      expect(res.status).toBe(true);
      expect(prisma.item.create).toHaveBeenCalledTimes(1);
    });

    it('rejects updating an item to match another item description + size + color', async () => {
      const { service, prisma } = createMockItemService([
        {
          id: 'item-1',
          itemId: '000001',
          sku: 'IVAR-POLO',
          barCode: '106879',
          description: 'Classic Polo Shirt',
          sizeId: 'size-m',
          colorId: 'color-black',
          size: { name: 'M' },
          color: { name: 'Black' },
        },
        {
          id: 'item-2',
          itemId: '000002',
          sku: 'IVAR-POLO',
          barCode: '106880',
          description: 'Classic Polo Shirt',
          sizeId: 'size-l',
          colorId: 'color-black',
          size: { name: 'L' },
          color: { name: 'Black' },
        },
      ]);

      const res = await service.update('item-2', {
        sizeId: 'size-m',
      } as any);

      expect(res.status).toBe(false);
      expect(res.message).toContain('already exists');
      expect(prisma.item.update).not.toHaveBeenCalled();
    });

    it('allows updating unitPrice without modifying barcode or variant identity', async () => {
      const { service, prisma } = createMockItemService([
        {
          id: 'item-1',
          itemId: '000001',
          sku: 'IVAR-POLO',
          barCode: '106879',
          description: 'Classic Polo Shirt',
          sizeId: 'size-m',
          colorId: 'color-black',
          unitPrice: 2000,
        },
      ]);

      const res = await service.update('item-1', {
        unitPrice: 2500,
      } as any);

      expect(res.status).toBe(true);
      expect(prisma.item.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('UploadProcessor (Bulk Upload validation & import)', () => {
    function createProcessorDeps(dbItems: any[]) {
      const sizeIdByName: Record<string, string> = { m: 'size-m', l: 'size-l' };
      const colorIdByName: Record<string, string> = { black: 'color-black', navy: 'color-navy' };

      const upserted: any[] = [];
      const updated: any[] = [];

      const prisma: any = {
        $queryRaw: jest.fn().mockResolvedValue([{ max_id: 100 }]),
        $transaction: jest.fn(async (ops: Promise<any>[]) => Promise.all(ops)),
        item: {
          findMany: jest.fn(async ({ where }: any) => {
            const orList = where?.OR || [];
            return dbItems.filter((it) =>
              orList.some((cond: any) => {
                if (cond.itemId?.in) return cond.itemId.in.includes(it.itemId);
                if (cond.barCode?.in) {
                  const targets = cond.barCode.in.map((b: string) => b.toLowerCase());
                  return targets.includes((it.barCode || '').toLowerCase());
                }
                if (cond.description?.equals) {
                  return (
                    (it.description || '').toLowerCase() === cond.description.equals.toLowerCase() &&
                    (it.sizeId ?? null) === (cond.sizeId ?? null) &&
                    (it.colorId ?? null) === (cond.colorId ?? null)
                  );
                }
                return false;
              }),
            );
          }),
          upsert: jest.fn(async ({ create }: any) => {
            upserted.push(create);
            dbItems.push({ id: `db-${dbItems.length + 1}`, ...create });
            return create;
          }),
          update: jest.fn(async ({ where, data }: any) => {
            updated.push({ id: where.id, data });
            return { id: where.id, ...data };
          }),
        },
      };

      const masterData: any = {
        getOrCreateSize: jest.fn(async (name: string) =>
          name ? sizeIdByName[name.trim().toLowerCase()] || null : null,
        ),
        getOrCreateColor: jest.fn(async (name: string) =>
          name ? colorIdByName[name.trim().toLowerCase()] || null : null,
        ),
        getOrCreateBrand: jest.fn(async () => 'brand-1'),
        getOrCreateItemClass: jest.fn(async () => null),
        getOrCreateCategory: jest.fn(async () => null),
        getOrCreateGender: jest.fn(async () => null),
        getOrCreateSilhouette: jest.fn(async () => null),
        getOrCreateChannelClass: jest.fn(async () => null),
        getOrCreateSeason: jest.fn(async () => null),
        getOrCreateSegment: jest.fn(async () => null),
        getOrCreateHsCode: jest.fn(async () => null),
        getOrCreateDivision: jest.fn(async () => null),
        getOrCreateItemSubclass: jest.fn(async () => null),
        getOrCreateSubCategory: jest.fn(async () => null),
      };

      const eventsService: any = { emit: jest.fn() };
      const notificationsService: any = { create: jest.fn() };
      const processor = new UploadProcessor(
        new CsvParserService(),
        new ItemValidatorService(),
        eventsService,
        notificationsService,
      );

      return { processor, prisma, masterData, upserted, updated };
    }

    it('matches existing (description, size, color) on re-upload and preserves its existing barcode', async () => {
      const dbItems = [
        {
          id: 'db-1',
          itemId: '000001',
          sku: 'IV-POLO',
          barCode: '106879',
          description: 'Classic Polo Shirt',
          sizeId: 'size-m',
          colorId: 'color-black',
        },
      ];
      const { processor, prisma, masterData, upserted, updated } = createProcessorDeps(dbItems);

      const progress = {
        totalRecords: 1,
        processedRecords: 0,
        successRecords: 0,
        failedRecords: 0,
        skippedRecords: 0,
        errors: [] as any[],
      };

      // Simulate exported/re-uploaded row where itemId was stripped by CsvParser and sheet has a new/different barcode
      const batch = [
        {
          row: 3,
          data: {
            itemId: null,
            sku: 'IV-POLO',
            description: 'classic polo shirt',
            size: 'M',
            color: 'Black',
            barCode: 'NEW-DUPLICATE-BC-999',
            unitPrice: 2500,
          },
        },
      ];

      await (processor as any).processBatch(
        batch,
        progress,
        'upload-1',
        prisma,
        masterData,
        new Set<string>(),
        new Set<string>(),
      );

      expect(upserted).toHaveLength(0);
      expect(updated).toHaveLength(1);
      expect(updated[0].id).toBe('db-1');
      expect(updated[0].data.barCode).toBe('106879'); // Preserved existing barcode!
      expect(progress.successRecords).toBe(1);
      expect(progress.failedRecords).toBe(0);
    });

    it('rejects intra-batch duplicate (description, size, color) and duplicate barcode', async () => {
      const { processor, prisma, masterData, upserted } = createProcessorDeps([]);

      const progress = {
        totalRecords: 3,
        processedRecords: 0,
        successRecords: 0,
        failedRecords: 0,
        skippedRecords: 0,
        errors: [] as any[],
      };

      const batch = [
        {
          row: 2,
          data: {
            itemId: null,
            sku: 'SKU-1',
            description: 'Summer Tee',
            size: 'M',
            color: 'Black',
            barCode: 'BC-100',
            unitPrice: 1500,
          },
        },
        {
          row: 3,
          data: {
            itemId: null,
            sku: 'SKU-1-DUP',
            description: 'summer tee',
            size: 'M',
            color: 'Black',
            barCode: 'BC-101',
            unitPrice: 1500,
          },
        },
        {
          row: 4,
          data: {
            itemId: null,
            sku: 'SKU-2',
            description: 'Winter Jacket',
            size: 'L',
            color: 'Navy',
            barCode: 'bc-100',
            unitPrice: 4500,
          },
        },
      ];

      await (processor as any).processBatch(
        batch,
        progress,
        'upload-2',
        prisma,
        masterData,
        new Set<string>(),
        new Set<string>(),
      );

      expect(upserted).toHaveLength(1);
      expect(upserted[0].barCode).toBe('BC-100');
      expect(progress.successRecords).toBe(1);
      expect(progress.failedRecords).toBe(2);
      expect(progress.errors.map((e) => e.row)).toEqual([3, 4]);
    });

    it('flags in-file duplicate BarCode and duplicate (Description, Size, Color) during validation', async () => {
      const tmpDir = path.join(process.cwd(), 'uploads', 'bulk');
      fs.mkdirSync(tmpDir, { recursive: true });
      const uploadId = `test-val-${Date.now()}`;
      const csvPath = path.join(tmpDir, `upload-${uploadId}.csv`);
      const errPath = path.join(tmpDir, `errors-${uploadId}.jsonl`);

      try {
        fs.writeFileSync(
          csvPath,
          [
            'Brand,Division,SKU,Description,Size,Color,Unit Price,BarCode',
            'IVAR,Mens,SKU-1,Linen Shirt,M,Black,2000,BC-500',
            'IVAR,Mens,SKU-2,linen shirt,M,black,2000,BC-501',
            'IVAR,Mens,SKU-3,Chino Pant,L,Navy,3000,bc-500',
          ].join('\n'),
        );

        const parser = new CsvParserService();
        const rows: any[] = [];
        await parser.parseFileFromPath(csvPath, `upload-${uploadId}.csv`, async (r) => {
          rows.push(r);
        });
        expect(rows).toHaveLength(3);

        const tracker = createInFileDuplicateTracker();
        const errors = rows.flatMap((r) => findInFileDuplicates(r, tracker));
        expect(errors.map((e) => ({ row: e.row, field: e.field }))).toEqual([
          { row: 3, field: 'Description' },
          { row: 4, field: 'BarCode' },
        ]);
      } finally {
        if (fs.existsSync(csvPath)) fs.unlinkSync(csvPath);
        if (fs.existsSync(errPath)) fs.unlinkSync(errPath);
      }
    });
  });
});
