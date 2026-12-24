import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
  Sse,
  MessageEvent,
  Logger,
} from '@nestjs/common';
import { AttendanceService } from './attendance.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import type { FastifyRequest } from 'fastify';
import * as fs from 'fs';
import * as path from 'path';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import { Observable } from 'rxjs';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiBody,
  ApiQuery,
  ApiConsumes,
} from '@nestjs/swagger';
import {
  CreateAttendanceDto,
  UpdateAttendanceDto,
  CheckInDto,
  CheckOutDto,
} from './dto/create-attendance.dto';
import { AttendanceBulkUploadService } from './attendance-bulk-upload.service';
import { AttendanceUploadEventsService } from './attendance-upload-events.service';
import { AttendanceSummaryExportService } from './attendance-summary-export.service';
import { AttendanceJourneyExportService } from './attendance-journey-export.service';

@ApiTags('Attendance')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('api')
export class AttendanceController {
  private readonly logger = new Logger(AttendanceController.name);

  constructor(
    private service: AttendanceService,
    private bulkUploadService: AttendanceBulkUploadService,
    private eventsService: AttendanceUploadEventsService,
    private summaryExportService: AttendanceSummaryExportService,
    private journeyExportService: AttendanceJourneyExportService,
  ) { }

  @Get('attendances')
  @Permissions('hr.attendance.view')
  @ApiOperation({ summary: 'List attendances' })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'subDepartmentId', required: false })
  @ApiQuery({ name: 'allEmployees', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'status', required: false })
  async list(
    @Query('employeeId') employeeId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('subDepartmentId') subDepartmentId?: string,
    @Query('allEmployees') allEmployees?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('status') status?: string,
  ) {
    return this.service.list({
      employeeId,
      departmentId,
      subDepartmentId,
      allEmployees: allEmployees === 'true',
      dateFrom: dateFrom ? new Date(dateFrom) : undefined,
      dateTo: dateTo ? new Date(dateTo) : undefined,
      status,
    });
  }

  @Get('attendances/summary')
  @Permissions('hr.attendance.summary')
  @ApiOperation({ summary: 'Get attendance summary' })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'subDepartmentId', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  async getSummary(
    @Query('employeeId') employeeId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('subDepartmentId') subDepartmentId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    return this.service.getProgressSummary({
      employeeId,
      departmentId,
      subDepartmentId,
      dateFrom: dateFrom ? new Date(dateFrom) : undefined,
      dateTo: dateTo ? new Date(dateTo) : undefined,
    });
  }

  @Get('attendances/summary/export')
  @Permissions('hr.attendance.summary')
  @ApiOperation({ summary: 'Export attendance progress summary as styled Excel (.xlsx)' })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'subDepartmentId', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'columns', required: false })
  async exportSummaryExcel(
    @Query('employeeId') employeeId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('subDepartmentId') subDepartmentId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('columns') columns?: string,
    @Res() res?: any,
  ) {
    try {
      await this.summaryExportService.streamSummaryExcel(
        {
          employeeId,
          departmentId,
          subDepartmentId,
          dateFrom,
          dateTo,
          columns,
        },
        res,
      );
    } catch (error: any) {
      res.status(500).send({
        status: false,
        message: error?.message || 'Failed to export attendance summary',
      });
    }
  }

  @Get('attendances/monthly-summary')
  @Permissions('hr.attendance.summary')
  @ApiOperation({ summary: 'Get monthly attendance summary for an employee' })
  @ApiQuery({ name: 'employeeId', required: true })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({
    name: 'currentTime',
    required: false,
    description: 'Temporary testing ISO timestamp for post-midnight status',
  })
  async getMonthlySummary(
    @Query('employeeId') employeeId: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('currentTime') currentTime?: string,
  ) {
    return this.service.getMonthlySummary({
      employeeId,
      dateFrom: dateFrom ? new Date(dateFrom) : undefined,
      dateTo: dateTo ? new Date(dateTo) : undefined,
      currentTime,
    });
  }

  @Get('attendances/import-template')
  @Permissions('hr.attendance.view')
  @ApiOperation({ summary: 'Download attendance import template' })
  async downloadTemplate(@Res() res: any) {
    const buffer = await this.bulkUploadService.generateTemplate();
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.header('Content-Disposition', 'attachment; filename="attendance-import-template.xlsx"');
    res.send(buffer);
  }

  @Get('attendances/warnings/my')
  @ApiOperation({ summary: 'Get warning messages for current employee (Mobile App)' })
  @ApiQuery({ name: 'unreadOnly', required: false, description: 'true to return only unread warnings' })
  @ApiQuery({ name: 'yearMonth', required: false, description: 'Filter by YYYY-MM e.g. 2026-12' })
  async getMyWarnings(
    @Req() req: any,
    @Query('unreadOnly') unreadOnly?: string,
    @Query('yearMonth') yearMonth?: string,
  ) {
    return this.service.getMyWarnings(req.user, {
      unreadOnly: unreadOnly === 'true',
      yearMonth,
    });
  }

  @Put('attendances/warnings/:id/read')
  @ApiOperation({ summary: 'Mark warning message as read / acknowledged (Mobile App)' })
  async markWarningReadPut(@Param('id') id: string, @Req() req: any) {
    return this.service.markWarningAsRead(id, req.user);
  }

  @Post('attendances/warnings/:id/read')
  @ApiOperation({ summary: 'Mark warning message as read / acknowledged (Mobile App POST alias)' })
  async markWarningReadPost(@Param('id') id: string, @Req() req: any) {
    return this.service.markWarningAsRead(id, req.user);
  }

  @Get('attendances/warnings/report')
  @Permissions('hr.attendance.summary', 'hr.attendance.view')
  @ApiOperation({ summary: 'HR report of issued late-arrival warning letters' })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'subDepartmentId', required: false })
  @ApiQuery({ name: 'yearMonth', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'status', required: false, description: 'all | read | unread' })
  async getWarningsReport(
    @Query('employeeId') employeeId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('subDepartmentId') subDepartmentId?: string,
    @Query('yearMonth') yearMonth?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('status') status?: 'all' | 'read' | 'unread',
  ) {
    return this.service.getWarningsReport({
      employeeId,
      departmentId,
      subDepartmentId,
      yearMonth,
      dateFrom: dateFrom ? new Date(dateFrom) : undefined,
      dateTo: dateTo ? new Date(dateTo) : undefined,
      status,
    });
  }

  @Get('attendances/journey/my')
  @Permissions('hr.attendance.view')
  @ApiOperation({
    summary:
      'Get Employee Journey Report for current authenticated employee (Mobile App), with PDF download & web portal redirect URLs',
  })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'yearMonth', required: false, description: 'YYYY-MM' })
  async getMyJourneyReport(
    @Req() req: any,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('yearMonth') yearMonth?: string,
  ) {
    return this.service.getMyEmployeeJourneyReport(req.user, {
      dateFrom: dateFrom || fromDate,
      dateTo: dateTo || toDate,
      yearMonth,
    });
  }

  @Get('attendances/journey/my/pdf')
  @Permissions('hr.attendance.view')
  @ApiOperation({
    summary:
      'Download Employee Journey Report as PDF for current authenticated employee (Mobile App)',
  })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'yearMonth', required: false, description: 'YYYY-MM' })
  async downloadMyJourneyPdf(
    @Req() req: any,
    @Res() res: any,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('yearMonth') yearMonth?: string,
  ) {
    try {
      const result: any = await this.service.getMyEmployeeJourneyReport(
        req.user,
        {
          dateFrom: dateFrom || fromDate,
          dateTo: dateTo || toDate,
          yearMonth,
        },
      );

      if (!result?.status || !result?.data) {
        return res.status(400).send({
          status: false,
          message:
            result?.message || 'Failed to generate employee journey report',
        });
      }

      const pdfBuffer = await this.journeyExportService.generateJourneyPdfBuffer(
        result.data,
      );
      const filename = this.journeyExportService.buildDownloadFilename(
        result.data,
      );

      res.type('application/pdf');
      res.header('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (error: any) {
      res.status(500).send({
        status: false,
        message: error?.message || 'Failed to export employee journey PDF',
      });
    }
  }

  @Get('attendances/journey')
  @Permissions('hr.attendance.view')
  @ApiOperation({
    summary: 'Employee Journey Report / Daily Attendance Report (Web Portal & HR)',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'subDepartmentId', required: false })
  @ApiQuery({ name: 'allEmployees', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'yearMonth', required: false })
  @ApiQuery({ name: 'status', required: false })
  async getJourneyReport(
    @Query('employeeId') employeeId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('subDepartmentId') subDepartmentId?: string,
    @Query('allEmployees') allEmployees?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('yearMonth') yearMonth?: string,
    @Query('status') status?: string,
  ) {
    return this.service.getEmployeeJourneyReport({
      employeeId,
      departmentId,
      subDepartmentId,
      allEmployees: allEmployees === 'true',
      dateFrom: dateFrom || fromDate,
      dateTo: dateTo || toDate,
      yearMonth,
      status,
    });
  }

  @Get('attendances/journey/pdf')
  @Permissions('hr.attendance.view')
  @ApiOperation({
    summary:
      'Download Employee Journey Report / Daily Attendance Report as PDF (Web Portal & HR)',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'subDepartmentId', required: false })
  @ApiQuery({ name: 'allEmployees', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'yearMonth', required: false })
  @ApiQuery({ name: 'status', required: false })
  async downloadJourneyPdf(
    @Res() res: any,
    @Query('employeeId') employeeId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('subDepartmentId') subDepartmentId?: string,
    @Query('allEmployees') allEmployees?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('yearMonth') yearMonth?: string,
    @Query('status') status?: string,
  ) {
    try {
      const result: any = await this.service.getEmployeeJourneyReport({
        employeeId,
        departmentId,
        subDepartmentId,
        allEmployees: allEmployees === 'true',
        dateFrom: dateFrom || fromDate,
        dateTo: dateTo || toDate,
        yearMonth,
        status,
      });

      if (!result?.status || !result?.data) {
        return res.status(400).send({
          status: false,
          message:
            result?.message || 'Failed to generate employee journey report',
        });
      }

      const pdfBuffer = await this.journeyExportService.generateJourneyPdfBuffer(
        result.data,
      );
      const filename = this.journeyExportService.buildDownloadFilename(
        result.data,
      );

      res.type('application/pdf');
      res.header('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (error: any) {
      res.status(500).send({
        status: false,
        message: error?.message || 'Failed to export employee journey PDF',
      });
    }
  }

  @Post('attendances/journey/export')
  @Permissions('hr.attendance.view')
  @ApiOperation({
    summary:
      'Queue background Employee Journey Report export (PDF or CSV) for Web Portal with Notification Box alert',
  })
  async queueJourneyExport(@Body() body: any, @Req() req: any) {
    const userId = req.user?.userId || req.user?.id || 'system';
    const format: 'pdf' | 'csv' =
      String(body?.format || 'pdf').toLowerCase() === 'csv' ? 'csv' : 'pdf';

    const result = await this.journeyExportService.queueExport({
      userId,
      employeeId: body?.employeeId,
      departmentId: body?.departmentId,
      subDepartmentId: body?.subDepartmentId,
      allEmployees:
        body?.allEmployees === true || body?.allEmployees === 'true',
      dateFrom: body?.dateFrom || body?.fromDate,
      dateTo: body?.dateTo || body?.toDate,
      yearMonth: body?.yearMonth,
      status: body?.status,
      format,
    });

    return {
      status: true,
      message: `Employee Journey Report (${format.toUpperCase()}) export queued`,
      data: result,
    };
  }

  @Get('attendances/journey/export/:jobId/status')
  @Permissions('hr.attendance.view')
  @ApiOperation({
    summary: 'Get background Employee Journey Report export job status',
  })
  async getJourneyExportStatus(@Param('jobId') jobId: string) {
    const data = await this.journeyExportService.getJobStatus(jobId);
    return { status: true, data };
  }

  @Get('attendances/journey/export/:jobId/download')
  @Permissions('hr.attendance.view')
  @ApiOperation({
    summary: 'Download completed Employee Journey Report export file (PDF or CSV)',
  })
  async downloadJourneyExportFile(
    @Param('jobId') jobId: string,
    @Res() res: any,
  ) {
    return this.journeyExportService.streamExportFile(jobId, res);
  }

  @Get('attendances/:id')
  @Permissions('hr.attendance.view')
  @ApiOperation({ summary: 'Get attendance by id' })
  async get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Post('attendances')
  @Permissions('hr.attendance.create')
  @ApiOperation({ summary: 'Create attendance' })
  async create(@Body() body: CreateAttendanceDto, @Req() req: any) {
    return this.service.create(body, {
      userId: req.user?.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('attendances/date-range')
  @Permissions('hr.attendance.create')
  @ApiOperation({ summary: 'Create attendance for date range' })
  async createForDateRange(@Body() body: any, @Req() req: any) {
    return this.service.createForDateRange(body, {
      userId: req.user?.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('attendances/check-in')
  @Permissions('hr.attendance.create')
  @ApiOperation({ summary: 'Check in attendance' })
  async checkIn(@Body() body: CheckInDto, @Req() req: any) {
    return this.service.checkIn(body, {
      userId: req.user?.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('attendances/check-out')
  @Permissions('hr.attendance.update')
  @ApiOperation({ summary: 'Check out attendance' })
  async checkOut(@Body() body: CheckOutDto, @Req() req: any) {
    return this.service.checkOut(body, {
      userId: req.user?.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Put('attendances/:id')
  @Permissions('hr.attendance.update')
  @ApiOperation({ summary: 'Update attendance' })
  async update(
    @Param('id') id: string,
    @Body() body: UpdateAttendanceDto,
    @Req() req: any,
  ) {
    return this.service.update(id, body, {
      userId: req.user?.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Delete('attendances/:id')
  @Permissions('hr.attendance.delete')
  @ApiOperation({ summary: 'Delete attendance' })
  async delete(@Param('id') id: string, @Req() req: any) {
    return this.service.delete(id, {
      userId: req.user?.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('attendances/import-csv')
  @Permissions('hr.attendance.create')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @ApiOperation({ summary: 'Initiate bulk attendance validation' })
  async importCsv(@Req() request: FastifyRequest) {
    const data = await request.file();
    if (!data) {
      return { status: false, message: 'No file provided' };
    }
    const user = (request as any).user;
    const userId = user?.userId || user?.sub || user?.id || 'system';

    const fileBuffer = await data.toBuffer();
    const result = await this.bulkUploadService.initiateValidation(fileBuffer, data.filename, userId);
    return {
      status: true,
      ...result,
    };
  }


  @Post('attendances/apply-sandwich-rules')
  @Permissions('hr.attendance.update')
  @ApiOperation({
    summary: 'Apply sandwich rules to all Friday-Monday absent pairs',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        dateFrom: {
          type: 'string',
          format: 'date',
          description: 'Start date (optional)',
        },
        dateTo: {
          type: 'string',
          format: 'date',
          description: 'End date (optional)',
        },
        employeeId: {
          type: 'string',
          description: 'Specific employee ID (optional)',
        },
      },
    },
  })
  async applySandwichRules(
    @Body() body: { dateFrom?: string; dateTo?: string; employeeId?: string },
    @Req() req: any,
  ) {
    return this.service.applySandwichRulesToAll({
      dateFrom: body.dateFrom ? new Date(body.dateFrom) : undefined,
      dateTo: body.dateTo ? new Date(body.dateTo) : undefined,
      employeeId: body.employeeId,
      userId: req.user?.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }
  @Get('attendances/bulk-upload/:uploadId/status')
  @Permissions('hr.attendance.view')
  @ApiOperation({ summary: 'Get attendance bulk upload status' })
  async getBulkUploadStatus(@Param('uploadId') uploadId: string) {
    const status = await this.bulkUploadService.getUploadStatus(uploadId);
    return {
      status: true,
      data: status,
    };
  }

  @Post('attendances/bulk-upload/:uploadId/confirm')
  @Permissions('hr.attendance.create')
  @ApiOperation({ summary: 'Confirm and start attendance import' })
  async confirmBulkUpload(@Param('uploadId') uploadId: string, @Req() req: FastifyRequest) {
    const user = (req as any).user;
    const userId = user?.userId || user?.sub || user?.id || 'system';
    return this.bulkUploadService.confirmUpload(uploadId, userId);
  }

  @Get('attendances/bulk-upload/:uploadId/errors/stream')
  @Permissions('hr.attendance.view')
  @ApiOperation({ summary: 'Stream attendance bulk upload error report' })
  async streamBulkUploadErrors(@Param('uploadId') uploadId: string, @Res() res: any) {
    return this.bulkUploadService.streamErrorReport(uploadId, res);
  }

  @Sse('attendances/bulk-upload/:uploadId/events')
  @Permissions('hr.attendance.view')
  @ApiOperation({ summary: 'Stream attendance bulk upload real-time events (SSE)' })
  streamEvents(@Param('uploadId') uploadId: string): Observable<MessageEvent> {
    return this.eventsService.subscribe(uploadId);
  }
}

