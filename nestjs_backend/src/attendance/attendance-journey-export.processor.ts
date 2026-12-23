import { Process, Processor } from '@nestjs/bull';
import { Logger } from '@nestjs/common';
import type { Job } from 'bull';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ExportHistoryService } from '../warehouse/export-history/export-history.service';
import { AttendanceService } from './attendance.service';
import {
  AttendanceJourneyExportService,
  type EmployeeJourneyReportData,
} from './attendance-journey-export.service';
import { runInBackground } from '../common/utils/run-in-background.util';

export interface AttendanceJourneyExportJobData {
  jobId: string;
  userId: string;
  tenantId: string;
  companyId: string;
  tenantDbUrl: string;
  employeeId?: string;
  departmentId?: string;
  subDepartmentId?: string;
  allEmployees?: boolean;
  dateFrom?: string;
  dateTo?: string;
  yearMonth?: string;
  status?: string;
  format: 'pdf' | 'csv';
}

@Processor('attendance-journey-export')
export class AttendanceJourneyExportProcessor {
  private readonly logger = new Logger(AttendanceJourneyExportProcessor.name);

  constructor(
    private readonly attendanceService: AttendanceService,
    private readonly journeyExportService: AttendanceJourneyExportService,
    private readonly exportHistoryService: ExportHistoryService,
    private readonly notificationsService: NotificationsService,
  ) {}

  @Process({ concurrency: 1 })
  async handleExport(job: Job<AttendanceJourneyExportJobData>): Promise<void> {
    const {
      jobId,
      userId,
      tenantId,
      companyId,
      tenantDbUrl,
      employeeId,
      departmentId,
      subDepartmentId,
      allEmployees,
      dateFrom,
      dateTo,
      yearMonth,
      status,
      format,
    } = job.data;

    this.logger.log(
      `[AttendanceJourneyExport ${jobId}] Starting ${format.toUpperCase()} export`,
    );

    const tenantPrisma = new PrismaService({ tenantId, tenantDbUrl } as any);
    const exportDir = path.join(process.cwd(), 'uploads', 'exports');
    fs.mkdirSync(exportDir, { recursive: true });
    const ext = format === 'csv' ? 'csv' : 'pdf';
    const filePath = path.join(exportDir, `export-${jobId}.${ext}`);

    try {
      await PrismaService.asyncLocalStorage.run(
        { tenantId, companyId: companyId || tenantId, dbUrl: tenantDbUrl },
        async () => {
          await job.progress(10);

          const reportRes: any =
            await this.attendanceService.getEmployeeJourneyReport({
              employeeId,
              departmentId,
              subDepartmentId,
              allEmployees,
              dateFrom,
              dateTo,
              yearMonth,
              status,
            });

          if (!reportRes?.status || !reportRes?.data) {
            throw new Error(
              reportRes?.message ||
                'Failed to build Employee Journey Report data',
            );
          }

          const reportData = reportRes.data as EmployeeJourneyReportData;
          await job.progress(45);

          const buffer =
            ext === 'csv'
              ? this.journeyExportService.buildJourneyCsvBuffer(reportData)
              : await this.journeyExportService.generateJourneyPdfBuffer(
                  reportData,
                );

          fs.writeFileSync(filePath, buffer);
          await job.progress(85);

          const downloadName =
            ext === 'csv'
              ? this.journeyExportService
                  .buildDownloadFilename(reportData)
                  .replace(/\.pdf$/i, '.csv')
              : this.journeyExportService.buildDownloadFilename(reportData);

          const mimeType =
            ext === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf';

          await this.exportHistoryService.completeAndUploadExport(
            tenantPrisma as any,
            jobId,
            filePath,
            downloadName,
            mimeType,
          );

          await job.progress(100);

          runInBackground(
            'Employee Journey Export Notification',
            this.notificationsService.create({
              userId,
              title: 'Employee Journey Export Ready',
              message: `Employee Journey Report (${ext.toUpperCase()}) is ready for download.`,
              category: 'export',
              priority: 'high',
              actionType: 'attendance-journey-export.ready',
              actionPayload: JSON.stringify({ jobId, format: ext }),
              entityType: 'attendance-journey-export',
              entityId: jobId,
            }),
          );
        },
      );
    } catch (err: any) {
      this.logger.error(
        `[AttendanceJourneyExport ${jobId}] Failed: ${err?.message || err}`,
        err?.stack,
      );
      await this.exportHistoryService
        .failExport(tenantPrisma as any, jobId)
        .catch(() => undefined);
      throw err;
    } finally {
      await tenantPrisma.$disconnect().catch(() => undefined);
    }
  }
}
