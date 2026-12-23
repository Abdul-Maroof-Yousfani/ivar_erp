import { Module } from '@nestjs/common';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';
import { PrismaModule } from '../prisma/prisma.module';
import { ActivityLogsModule } from '../activity-logs/activity-logs.module';
import { BullModule } from '@nestjs/bull';
import { CsvParserService } from '../common/services/csv-parser.service';
import { AttendanceBulkUploadService } from './attendance-bulk-upload.service';
import { AttendanceValidatorService } from '../common/services/attendance-validator.service';
import { AttendanceUploadEventsService } from './attendance-upload-events.service';
import { AttendanceUploadProcessor } from '../queue/processors/attendance-upload.processor';
import { AttendanceSummaryExportService } from './attendance-summary-export.service';
import { AttendanceJourneyExportService } from './attendance-journey-export.service';
import { AttendanceJourneyExportProcessor } from './attendance-journey-export.processor';
import { ExportHistoryModule } from '../warehouse/export-history/export-history.module';
import { UploadModule } from '../upload/upload.module';

@Module({
  imports: [
    PrismaModule,
    ActivityLogsModule,
    ExportHistoryModule,
    UploadModule,
    BullModule.registerQueue(
      { name: 'attendance-upload' },
      { name: 'attendance-journey-export' },
    ),
  ],
  controllers: [AttendanceController],
  providers: [
    AttendanceService,
    CsvParserService,
    AttendanceBulkUploadService,
    AttendanceValidatorService,
    AttendanceUploadEventsService,
    AttendanceUploadProcessor,
    AttendanceSummaryExportService,
    AttendanceJourneyExportService,
    AttendanceJourneyExportProcessor,
  ],
  exports: [
    AttendanceService,
    AttendanceBulkUploadService,
    AttendanceSummaryExportService,
    AttendanceJourneyExportService,
  ],
})
export class AttendanceModule { }
