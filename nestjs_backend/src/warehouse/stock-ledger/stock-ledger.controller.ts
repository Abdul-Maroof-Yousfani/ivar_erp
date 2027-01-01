import { Controller, Get, Post, Query, Param, Req, Res, UseGuards, Body, ForbiddenException } from '@nestjs/common';
import { StockLedgerService } from './stock-ledger.service';
import { StockActivityExportService } from './stock-activity-export.service';
import { StockValuationExportService } from './stock-valuation-export.service';
import { StockTransactionDetailExportService } from './stock-transaction-detail-export.service';
import { AvailableStockSummaryExportService } from './available-stock-summary-export.service';
import { OverallAvailableReservedStockExportService } from './overall-available-reserved-stock-export.service';
import { OutOfStockReportService } from './out-of-stock-report.service';
import { AvailableStockByLocationExportService } from './available-stock-by-location-export.service';
import { PosOverallStockMatrixService } from './pos-overall-stock-matrix.service';
import { MovementType } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  getUserAllowedLocationIds,
  resolveScopedLocations,
} from '../../common/utils/location-scope.util';

@Controller('api/stock-ledger')
export class StockLedgerController {
  constructor(
    private readonly stockLedgerService: StockLedgerService,
    private readonly stockActivityExportService: StockActivityExportService,
    private readonly stockValuationExportService: StockValuationExportService,
    private readonly stockTransactionDetailExportService: StockTransactionDetailExportService,
    private readonly availableStockSummaryExportService: AvailableStockSummaryExportService,
    private readonly overallAvailableReservedStockExportService: OverallAvailableReservedStockExportService,
    private readonly outOfStockReportService: OutOfStockReportService,
    private readonly availableStockByLocationExportService: AvailableStockByLocationExportService,
    private readonly posOverallStockMatrixService: PosOverallStockMatrixService,
  ) { }

  @Get('levels')
  @UseGuards(JwtAuthGuard)
  async getStockLevels(
    @Req() req: any,
    @Query('warehouseId') warehouseId?: string,
    @Query('locationId') locationId?: string,
  ) {
    const scope = resolveScopedLocations(req, locationId, warehouseId);
    return this.stockLedgerService.getStockLevels({
      warehouseId: scope.effectiveWarehouseId,
      locationId: scope.effectiveLocationIds?.length === 1 ? scope.effectiveLocationIds[0] : locationId,
    });
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  async findAll(
    @Req() req: any,
    @Query('warehouseId') warehouseId?: string,
    @Query('locationId') locationId?: string,
    @Query('movementType') movementType?: MovementType,
    @Query('itemId') itemId?: string,
    @Query('supplierId') supplierId?: string,
    @Query('referenceType') referenceType?: string,
    @Query('ledgerGroup') ledgerGroup?: 'ALL' | 'FABRIC' | 'ACCESSORIES' | 'B_GRADE',
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
  ) {
    const scope = resolveScopedLocations(req, locationId, warehouseId);
    return this.stockLedgerService.findAll({
      warehouseId: scope.effectiveWarehouseId,
      locationId: scope.effectiveLocationIds?.length === 1 ? scope.effectiveLocationIds[0] : locationId,
      movementType,
      itemId,
      supplierId,
      referenceType,
      ledgerGroup,
      from,
      to,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      search,
    });
  }

  @Post('export')
  @UseGuards(JwtAuthGuard)
  async queueExport(
    @Req() req: any,
    @Query('warehouseId') warehouseId?: string,
    @Query('locationId') locationId?: string,
    @Query('movementType') movementType?: MovementType,
    @Query('itemId') itemId?: string,
    @Query('referenceType') referenceType?: string,
    @Query('search') search?: string,
  ) {
    const result = await this.stockLedgerService.queueExport({
      userId: req.user?.userId || req.user?.id,
      warehouseId,
      locationId,
      movementType,
      itemId,
      referenceType,
      search,
    });

    return {
      status: true,
      message: "Export queued. You'll receive a notification when your file is ready.",
      data: result,
    };
  }

  @Get('export/:jobId/status')
  @UseGuards(JwtAuthGuard)
  async getStatus(@Param('jobId') jobId: string) {
    const result = await this.stockLedgerService.getJobStatus(jobId);
    return { status: true, data: result };
  }

  @Get('export/:jobId/download')
  async download(@Param('jobId') jobId: string, @Res() res: any) {
    try {
      await this.stockLedgerService.streamExportFile(jobId, res);
    } catch (err: any) {
      const status = err?.status ?? 404;
      res.status(status).send({ status: false, message: err?.message ?? 'Export file not found' });
    }
  }

  @Get('activity-report')
  @UseGuards(JwtAuthGuard)
  async getActivityReport(
    @Req() req: any,
    @Query('locationId') locationId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('summaryOnly') summaryOnly?: string,
    @Query('showBrand') showBrand?: string,
    @Query('showDivision') showDivision?: string,
    @Query('showCategory') showCategory?: string,
    @Query('showGender') showGender?: string,
    @Query('showSilhouette') showSilhouette?: string,
    @Query('showArticle') showArticle?: string,
    @Query('showVariant') showVariant?: string,
  ) {
    const scope = resolveScopedLocations(req, locationId, warehouseId);
    const data = await this.stockLedgerService.getStockActivityReport({
      locationId: scope.effectiveLocationId,
      warehouseId: scope.effectiveWarehouseId,
      startDate,
      endDate,
      summaryOnly: summaryOnly === 'true',
      showBrand: showBrand !== undefined ? showBrand === 'true' : undefined,
      showDivision: showDivision !== undefined ? showDivision === 'true' : undefined,
      showCategory: showCategory !== undefined ? showCategory === 'true' : undefined,
      showGender: showGender !== undefined ? showGender === 'true' : undefined,
      showSilhouette: showSilhouette !== undefined ? showSilhouette === 'true' : undefined,
      showArticle: showArticle !== undefined ? showArticle === 'true' : undefined,
      showVariant: showVariant !== undefined ? showVariant === 'true' : undefined,
    });
    return { status: true, data };
  }

  @Post('activity-report/export/queue')
  @UseGuards(JwtAuthGuard)
  async queueActivityReportExport(
    @Req() req: any,
    @Body() body: {
      locationId?: string;
      warehouseId?: string;
      startDate?: string;
      endDate?: string;
      format: 'xlsx' | 'pdf';
      summaryOnly?: boolean;
      showBrand?: boolean;
      showDivision?: boolean;
      showCategory?: boolean;
      showGender?: boolean;
      showSilhouette?: boolean;
      showArticle?: boolean;
      showVariant?: boolean;
    },
  ) {
    const scope = resolveScopedLocations(req, body.locationId, body.warehouseId);
    const userId = req.user?.id || req.user?.userId;
    const result = await this.stockActivityExportService.queueExport({
      userId,
      locationId: scope.effectiveLocationId,
      warehouseId: scope.effectiveWarehouseId,
      startDate: body.startDate,
      endDate: body.endDate,
      format: body.format,
      summaryOnly: body.summaryOnly,
      showBrand: body.showBrand,
      showDivision: body.showDivision,
      showCategory: body.showCategory,
      showGender: body.showGender,
      showSilhouette: body.showSilhouette,
      showArticle: body.showArticle,
      showVariant: body.showVariant,
    });
    return { status: true, data: result };
  }

  @Get('activity-report/export/:jobId/status')
  @UseGuards(JwtAuthGuard)
  async getActivityReportStatus(@Param('jobId') jobId: string) {
    const result = await this.stockActivityExportService.getJobStatus(jobId);
    return { status: true, data: result };
  }

  @Get('activity-report/export/:jobId/download')
  async downloadActivityReportExport(@Param('jobId') jobId: string, @Res() res: any) {
    try {
      await this.stockActivityExportService.streamExportFile(jobId, res);
    } catch (err: any) {
      const status = err?.status ?? 404;
      res.status(status).send({ status: false, message: err?.message ?? 'Export file not found' });
    }
  }

  @Get('valuation-report')
  @UseGuards(JwtAuthGuard)
  async getValuationReport(
    @Req() req: any,
    @Query('locationId') locationId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('summaryOnly') summaryOnly?: string,
    @Query('showBrand') showBrand?: string,
    @Query('showDivision') showDivision?: string,
    @Query('showCategory') showCategory?: string,
    @Query('showGender') showGender?: string,
    @Query('showSilhouette') showSilhouette?: string,
    @Query('showArticle') showArticle?: string,
    @Query('showVariant') showVariant?: string,
  ) {
    const scope = resolveScopedLocations(req, locationId);
    const data = await this.stockValuationExportService.getValuationReportData({
      locationId: scope.effectiveLocationId,
      startDate,
      endDate,
      summaryOnly: summaryOnly === 'true',
      showBrand: showBrand !== undefined ? showBrand === 'true' : undefined,
      showDivision: showDivision !== undefined ? showDivision === 'true' : undefined,
      showCategory: showCategory !== undefined ? showCategory === 'true' : undefined,
      showGender: showGender !== undefined ? showGender === 'true' : undefined,
      showSilhouette: showSilhouette !== undefined ? showSilhouette === 'true' : undefined,
      showArticle: showArticle !== undefined ? showArticle === 'true' : undefined,
      showVariant: showVariant !== undefined ? showVariant === 'true' : undefined,
    });
    return { status: true, data };
  }

  @Post('valuation-report/export/queue')
  @UseGuards(JwtAuthGuard)
  async queueValuationReportExport(
    @Req() req: any,
    @Body() body: {
      locationId?: string;
      startDate?: string;
      endDate?: string;
      format: 'xlsx' | 'pdf';
      exportType?: 'hierarchical' | 'flat';
      filterBrands?: string[];
      filterDivisions?: string[];
      filterCategories?: string[];
      filterGenders?: string[];
      filterSilhouettes?: string[];
      searchText?: string;
      summaryOnly?: boolean;
      showBrand?: boolean;
      showDivision?: boolean;
      showCategory?: boolean;
      showGender?: boolean;
      showSilhouette?: boolean;
      showArticle?: boolean;
      showVariant?: boolean;
    },
  ) {
    const scope = resolveScopedLocations(req, body.locationId);
    const userId = req.user?.id;
    const result = await this.stockValuationExportService.queueExport({
      userId,
      locationId: scope.effectiveLocationId,
      startDate: body.startDate,
      endDate: body.endDate,
      format: body.format,
      exportType: body.exportType,
      filterBrands: body.filterBrands,
      filterDivisions: body.filterDivisions,
      filterCategories: body.filterCategories,
      filterGenders: body.filterGenders,
      filterSilhouettes: body.filterSilhouettes,
      searchText: body.searchText,
      summaryOnly: body.summaryOnly,
      showBrand: body.showBrand,
      showDivision: body.showDivision,
      showCategory: body.showCategory,
      showGender: body.showGender,
      showSilhouette: body.showSilhouette,
      showArticle: body.showArticle,
      showVariant: body.showVariant,
    });
    return { status: true, data: result };
  }

  @Get('valuation-report/export/:jobId/status')
  @UseGuards(JwtAuthGuard)
  async getValuationReportStatus(@Param('jobId') jobId: string) {
    const result = await this.stockValuationExportService.getJobStatus(jobId);
    return { status: true, data: result };
  }

  @Get('valuation-report/export/:jobId/download')
  async downloadValuationReportExport(@Param('jobId') jobId: string, @Res() res: any) {
    try {
      await this.stockValuationExportService.streamExportFile(jobId, res);
    } catch (err: any) {
      const status = err?.status ?? 404;
      res.status(status).send({ status: false, message: err?.message ?? 'Export file not found' });
    }
  }

  @Get('transaction-detail-report')
  @UseGuards(JwtAuthGuard)
  async getTransactionDetailReport(
    @Req() req: any,
    @Query('locationId') locationId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('itemId') itemId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('search') search?: string,
    @Query('showBrand') showBrand?: string,
    @Query('showDivision') showDivision?: string,
    @Query('showCategory') showCategory?: string,
    @Query('showGender') showGender?: string,
    @Query('showSilhouette') showSilhouette?: string,
    @Query('showArticle') showArticle?: string,
    @Query('showVariant') showVariant?: string,
  ) {
    const scope = resolveScopedLocations(req, locationId, warehouseId);
    const result = await this.stockLedgerService.getStockTransactionDetailReport({
      locationId: scope.effectiveLocationId,
      warehouseId: scope.effectiveWarehouseId,
      itemId,
      startDate,
      endDate,
      search,
      showBrand: showBrand !== undefined ? showBrand === 'true' : undefined,
      showDivision: showDivision !== undefined ? showDivision === 'true' : undefined,
      showCategory: showCategory !== undefined ? showCategory === 'true' : undefined,
      showGender: showGender !== undefined ? showGender === 'true' : undefined,
      showSilhouette: showSilhouette !== undefined ? showSilhouette === 'true' : undefined,
      showArticle: showArticle !== undefined ? showArticle === 'true' : undefined,
      showVariant: showVariant !== undefined ? showVariant === 'true' : undefined,
    });
    return { status: true, data: result };
  }

  @Post('transaction-detail-report/export/queue')
  @UseGuards(JwtAuthGuard)
  async queueTransactionDetailReportExport(
    @Req() req: any,
    @Body() body: {
      locationId?: string;
      warehouseId?: string;
      itemId?: string;
      startDate?: string;
      endDate?: string;
      format: 'xlsx' | 'pdf';
      search?: string;
      summaryOnly?: boolean;
      showBrand?: boolean;
      showDivision?: boolean;
      showCategory?: boolean;
      showGender?: boolean;
      showSilhouette?: boolean;
      showArticle?: boolean;
      showVariant?: boolean;
    },
  ) {
    const scope = resolveScopedLocations(req, body.locationId, body.warehouseId);
    const userId = req.user?.id || req.user?.userId;
    const result = await this.stockTransactionDetailExportService.queueExport({
      userId,
      locationId: scope.effectiveLocationId,
      warehouseId: scope.effectiveWarehouseId,
      itemId: body.itemId,
      startDate: body.startDate,
      endDate: body.endDate,
      format: body.format,
      search: body.search,
      showBrand: body.showBrand,
      showDivision: body.showDivision,
      showCategory: body.showCategory,
      showGender: body.showGender,
      showSilhouette: body.showSilhouette,
      showArticle: body.showArticle,
      showVariant: body.showVariant,
    });
    return { status: true, data: result };
  }

  @Get('transaction-detail-report/export/:jobId/status')
  @UseGuards(JwtAuthGuard)
  async getTransactionDetailReportStatus(@Param('jobId') jobId: string) {
    const result = await this.stockTransactionDetailExportService.getJobStatus(jobId);
    return { status: true, data: result };
  }

  @Get('transaction-detail-report/export/:jobId/download')
  async downloadTransactionDetailReportExport(@Param('jobId') jobId: string, @Res() res: any) {
    try {
      await this.stockTransactionDetailExportService.streamExportFile(jobId, res);
    } catch (err: any) {
      const status = err?.status ?? 404;
      res.status(status).send({ status: false, message: err?.message ?? 'Export file not found' });
    }
  }

  private resolveAvailableStockAccess(req: any): { excludeWarehouses: boolean } {
    const perms: string[] = Array.isArray(req?.user?.permissions) ? req.user.permissions : [];
    const isRestricted = getUserAllowedLocationIds(req).length > 0;
    if (isRestricted) {
      return { excludeWarehouses: true };
    }

    const hasExplicitFullAccess =
      perms.includes('*') ||
      perms.includes('erp.report.available-stock-summary') ||
      perms.includes('erp.inventory.view') ||
      perms.includes('erp.inventory.warehouse.view') ||
      perms.includes('erp.dashboard.inventory.view');

    if (hasExplicitFullAccess) {
      return { excludeWarehouses: false };
    }

    const hasExplicitOutletAccess = perms.includes('erp.report.pos-available-stock-summary');
    if (perms.includes('erp.report.view') && !hasExplicitOutletAccess) {
      return { excludeWarehouses: false };
    }

    if (
      hasExplicitOutletAccess ||
      perms.includes('erp.report.view') ||
      perms.includes('pos.report.view') ||
      perms.includes('pos:*')
    ) {
      return { excludeWarehouses: true };
    }

    throw new ForbiddenException('Missing required permission to view Available Stock Summary');
  }

  @Get(['available-stock-summary', 'available-stock-summary-report'])
  @UseGuards(JwtAuthGuard)
  async getAvailableStockSummaryReport(
    @Req() req: any,
    @Query('locationId') locationId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('asOfDate') asOfDate?: string,
    @Query('date') date?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('summaryOnly') summaryOnly?: string,
    @Query('showBrand') showBrand?: string,
    @Query('showDivision') showDivision?: string,
    @Query('showCategory') showCategory?: string,
    @Query('showGender') showGender?: string,
    @Query('showSilhouette') showSilhouette?: string,
    @Query('showArticle') showArticle?: string,
    @Query('showVariant') showVariant?: string,
  ) {
    const { excludeWarehouses } = this.resolveAvailableStockAccess(req);
    const scope = resolveScopedLocations(req, locationId, warehouseId);
    const data = await this.availableStockSummaryExportService.getAvailableStockSummaryReportData({
      locationId: scope.effectiveLocationId,
      warehouseId: excludeWarehouses ? undefined : scope.effectiveWarehouseId,
      asOfDate,
      date,
      startDate,
      endDate,
      summaryOnly: summaryOnly === 'true',
      showBrand: showBrand !== undefined ? showBrand === 'true' : undefined,
      showDivision: showDivision !== undefined ? showDivision === 'true' : undefined,
      showCategory: showCategory !== undefined ? showCategory === 'true' : undefined,
      showGender: showGender !== undefined ? showGender === 'true' : undefined,
      showSilhouette: showSilhouette !== undefined ? showSilhouette === 'true' : undefined,
      showArticle: showArticle !== undefined ? showArticle === 'true' : undefined,
      showVariant: showVariant !== undefined ? showVariant === 'true' : undefined,
      excludeWarehouses,
    });
    return { status: true, data };
  }

  @Post(['available-stock-summary/export/queue', 'available-stock-summary-report/export/queue'])
  @UseGuards(JwtAuthGuard)
  async queueAvailableStockSummaryExport(
    @Req() req: any,
    @Body() body: {
      locationId?: string;
      warehouseId?: string;
      asOfDate?: string;
      date?: string;
      startDate?: string;
      endDate?: string;
      format: 'xlsx' | 'pdf';
      exportType?: 'hierarchical' | 'flat';
      summaryOnly?: boolean;
      showBrand?: boolean;
      showDivision?: boolean;
      showCategory?: boolean;
      showGender?: boolean;
      showSilhouette?: boolean;
      showArticle?: boolean;
      showVariant?: boolean;
      includeCosting?: boolean;
    },
  ) {
    const { excludeWarehouses } = this.resolveAvailableStockAccess(req);
    const scope = resolveScopedLocations(req, body.locationId, body.warehouseId);
    const userId = req.user?.id || req.user?.userId;
    const result = await this.availableStockSummaryExportService.queueExport({
      userId,
      locationId: scope.effectiveLocationId,
      warehouseId: excludeWarehouses ? undefined : scope.effectiveWarehouseId,
      asOfDate: body.asOfDate,
      date: body.date,
      startDate: body.startDate,
      endDate: body.endDate,
      format: body.format,
      exportType: body.exportType || 'flat',
      summaryOnly: body.summaryOnly,
      showBrand: body.showBrand,
      showDivision: body.showDivision,
      showCategory: body.showCategory,
      showGender: body.showGender,
      showSilhouette: body.showSilhouette,
      showArticle: body.showArticle,
      showVariant: body.showVariant,
      includeCosting: excludeWarehouses ? false : body.includeCosting,
      excludeWarehouses,
    });
    return { status: true, data: result };
  }

  @Get(['available-stock-summary/export/:jobId/status', 'available-stock-summary-report/export/:jobId/status'])
  @UseGuards(JwtAuthGuard)
  async getAvailableStockSummaryStatus(@Param('jobId') jobId: string) {
    const result = await this.availableStockSummaryExportService.getJobStatus(jobId);
    return { status: true, data: result };
  }

  @Get(['available-stock-summary/export/:jobId/download', 'available-stock-summary-report/export/:jobId/download'])
  async downloadAvailableStockSummaryExport(@Param('jobId') jobId: string, @Res() res: any) {
    try {
      await this.availableStockSummaryExportService.streamExportFile(jobId, res);
    } catch (err: any) {
      const status = err?.status ?? 404;
      res.status(status).send({ status: false, message: err?.message ?? 'Export file not found' });
    }
  }

  @Get('overall-available-reserved-stock')
  @UseGuards(JwtAuthGuard)
  async getOverallAvailableReservedStockReport(
    @Req() req: any,
    @Query('locationId') locationId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('asOfDate') asOfDate?: string,
    @Query('summaryOnly') summaryOnly?: string,
    @Query('showBrand') showBrand?: string,
    @Query('showDivision') showDivision?: string,
    @Query('showCategory') showCategory?: string,
    @Query('showGender') showGender?: string,
    @Query('showSilhouette') showSilhouette?: string,
    @Query('showArticle') showArticle?: string,
    @Query('showVariant') showVariant?: string,
    @Query('includeCosting') includeCosting?: string,
  ) {
    const scope = resolveScopedLocations(req, locationId, warehouseId);
    const data = await this.overallAvailableReservedStockExportService.getOverallAvailableReservedStockReportData({
      locationId: scope.effectiveLocationId,
      warehouseId: scope.effectiveWarehouseId,
      asOfDate,
      summaryOnly: summaryOnly === 'true',
      showBrand: showBrand !== undefined ? showBrand === 'true' : undefined,
      showDivision: showDivision !== undefined ? showDivision === 'true' : undefined,
      showCategory: showCategory !== undefined ? showCategory === 'true' : undefined,
      showGender: showGender !== undefined ? showGender === 'true' : undefined,
      showSilhouette: showSilhouette !== undefined ? showSilhouette === 'true' : undefined,
      showArticle: showArticle !== undefined ? showArticle === 'true' : undefined,
      showVariant: showVariant !== undefined ? showVariant === 'true' : undefined,
      includeCosting: scope.excludeWarehouses ? false : includeCosting === 'true',
    });
    return { status: true, data };
  }

  @Post('overall-available-reserved-stock/export/queue')
  @UseGuards(JwtAuthGuard)
  async queueOverallAvailableReservedStockExport(
    @Req() req: any,
    @Body() body: {
      locationId?: string;
      warehouseId?: string;
      asOfDate?: string;
      format: 'xlsx' | 'pdf';
      summaryOnly?: boolean;
      showBrand?: boolean;
      showDivision?: boolean;
      showCategory?: boolean;
      showGender?: boolean;
      showSilhouette?: boolean;
      showArticle?: boolean;
      showVariant?: boolean;
      includeCosting?: boolean;
    },
  ) {
    const scope = resolveScopedLocations(req, body.locationId, body.warehouseId);
    const userId = req.user?.id || req.user?.userId;
    const result = await this.overallAvailableReservedStockExportService.queueExport({
      userId,
      locationId: scope.effectiveLocationId,
      warehouseId: scope.effectiveWarehouseId,
      asOfDate: body.asOfDate,
      format: body.format,
      summaryOnly: body.summaryOnly,
      showBrand: body.showBrand,
      showDivision: body.showDivision,
      showCategory: body.showCategory,
      showGender: body.showGender,
      showSilhouette: body.showSilhouette,
      showArticle: body.showArticle,
      showVariant: body.showVariant,
      includeCosting: scope.excludeWarehouses ? false : body.includeCosting,
    });
    return { status: true, data: result };
  }

  @Get('overall-available-reserved-stock/export/:jobId/status')
  @UseGuards(JwtAuthGuard)
  async getOverallAvailableReservedStockStatus(@Param('jobId') jobId: string) {
    const result = await this.overallAvailableReservedStockExportService.getJobStatus(jobId);
    return { status: true, data: result };
  }

  @Get('overall-available-reserved-stock/export/:jobId/download')
  async downloadOverallAvailableReservedStockExport(@Param('jobId') jobId: string, @Res() res: any) {
    try {
      await this.overallAvailableReservedStockExportService.streamExportFile(jobId, res);
    } catch (err: any) {
      const status = err?.status ?? 404;
      res.status(status).send({ status: false, message: err?.message ?? 'Export file not found' });
    }
  }

  // ─── Out-of-Stock Items Report Endpoints ─────────────────────────────────────
  @Get('out-of-stock-report')
  @UseGuards(JwtAuthGuard)
  async getOutOfStockReport(
    @Req() req: any,
    @Query('locationId') locationId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('brandIds') brandIds?: string,
    @Query('categoryIds') categoryIds?: string,
    @Query('divisionIds') divisionIds?: string,
    @Query('genderIds') genderIds?: string,
    @Query('seasonIds') seasonIds?: string,
    @Query('search') search?: string,
    @Query('threshold') threshold?: 'zero' | 'negative' | 'low_stock' | 'all',
    @Query('minThreshold') minThreshold?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('sortBy') sortBy?: any,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
  ) {
    const parseArray = (val?: string) => (val ? val.split(',').map((s) => s.trim()).filter(Boolean) : []);
    const scope = resolveScopedLocations(req, locationId, warehouseId);
    const singleScopedLoc =
      scope.effectiveLocationIds?.length === 1 ? scope.effectiveLocationIds[0] : undefined;

    const data = await this.outOfStockReportService.getOutOfStockReport({
      locationId: singleScopedLoc,
      warehouseId: scope.effectiveWarehouseId,
      allowedLocationIds: scope.isRestricted ? scope.effectiveLocationIds : undefined,
      excludeWarehouses: scope.excludeWarehouses,
      brandIds: parseArray(brandIds),
      categoryIds: parseArray(categoryIds),
      divisionIds: parseArray(divisionIds),
      genderIds: parseArray(genderIds),
      seasonIds: parseArray(seasonIds),
      search: search?.trim(),
      threshold: threshold || 'zero',
      minThreshold: minThreshold ? parseInt(minThreshold, 10) : 5,
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 50,
      sortBy: sortBy || 'salesLast30Days',
      sortOrder: sortOrder || 'desc',
    });

    return { status: true, data };
  }

  @Post('out-of-stock-report/export/queue')
  @UseGuards(JwtAuthGuard)
  async queueOutOfStockReportExport(
    @Req() req: any,
    @Body()
    body: {
      locationId?: string;
      warehouseId?: string;
      brandIds?: string[];
      categoryIds?: string[];
      divisionIds?: string[];
      genderIds?: string[];
      seasonIds?: string[];
      search?: string;
      threshold?: 'zero' | 'negative' | 'low_stock' | 'all';
      minThreshold?: number;
      format?: 'xlsx' | 'pdf';
      sortBy?: any;
      sortOrder?: 'asc' | 'desc';
    },
  ) {
    const scope = resolveScopedLocations(req, body.locationId, body.warehouseId);
    const singleScopedLoc =
      scope.effectiveLocationIds?.length === 1 ? scope.effectiveLocationIds[0] : undefined;
    const userId = req.user?.id || req.user?.userId;
    const result = await this.outOfStockReportService.queueExport({
      userId,
      locationId: singleScopedLoc,
      warehouseId: scope.effectiveWarehouseId,
      allowedLocationIds: scope.isRestricted ? scope.effectiveLocationIds : undefined,
      excludeWarehouses: scope.excludeWarehouses,
      brandIds: body.brandIds,
      categoryIds: body.categoryIds,
      divisionIds: body.divisionIds,
      genderIds: body.genderIds,
      seasonIds: body.seasonIds,
      search: body.search,
      threshold: body.threshold || 'zero',
      minThreshold: body.minThreshold || 5,
      format: body.format || 'xlsx',
      sortBy: body.sortBy || 'salesLast30Days',
      sortOrder: body.sortOrder || 'desc',
    });

    return { status: true, data: result };
  }

  @Get('out-of-stock-report/export/:jobId/status')
  @UseGuards(JwtAuthGuard)
  async getOutOfStockReportStatus(@Param('jobId') jobId: string) {
    const result = await this.outOfStockReportService.getJobStatus(jobId);
    return { status: true, data: result };
  }

  @Get('out-of-stock-report/export/:jobId/download')
  async downloadOutOfStockReportExport(@Param('jobId') jobId: string, @Res() res: any) {
    try {
      await this.outOfStockReportService.streamExportFile(jobId, res);
    } catch (err: any) {
      const status = err?.status ?? 404;
      res.status(status).send({ status: false, message: err?.message ?? 'Export file not found' });
    }
  }

  // ── Available Stock — By Location Excel Export (direct stream, no queue) ──
  @Get('available-stock-summary/export-by-location')
  @UseGuards(JwtAuthGuard)
  async exportStockByLocation(
    @Req() req: any,
    @Query('locationId') locationId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('asOfDate') asOfDate?: string,
    @Res() res?: any,
  ) {
    try {
      const { excludeWarehouses } = this.resolveAvailableStockAccess(req);
      const scope = resolveScopedLocations(req, locationId, warehouseId);
      await this.availableStockByLocationExportService.streamExcelByLocation(
        {
          locationId: scope.effectiveLocationId,
          warehouseId: excludeWarehouses ? undefined : scope.effectiveWarehouseId,
          asOfDate,
          excludeWarehouses,
        },
        res,
      );
    } catch (err: any) {
      const status = err?.status ?? 500;
      res.status(status).send({ status: false, message: err?.message ?? 'Export failed' });
    }
  }

  // ── POS Overall Stock Matrix (Inter-Store Breakdown) ──
  @Get('pos-stock-matrix')
  @UseGuards(JwtAuthGuard)
  async getPosStockMatrix(
    @Req() req: any,
    @Query('search') search?: string,
    @Query('brandId') brandId?: string,
    @Query('categoryId') categoryId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('genderId') genderId?: string,
    @Query('sizeId') sizeId?: string,
    @Query('colorId') colorId?: string,
    @Query('locationId') locationId?: string,
    @Query('currentLocationId') currentLocationId?: string,
    @Query('inStockOnly') inStockOnly?: string,
    @Query('outOfStockHereOnly') outOfStockHereOnly?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('asOfDate') asOfDate?: string,
  ) {
    const scope = resolveScopedLocations(req, locationId);
    const data = await this.posOverallStockMatrixService.getMatrixData({
      search,
      brandId,
      categoryId,
      divisionId,
      genderId,
      sizeId,
      colorId,
      locationId: scope.effectiveLocationId,
      currentLocationId,
      allowedLocationIds: scope.isRestricted ? scope.effectiveLocationIds : undefined,
      excludeWarehouses: scope.excludeWarehouses,
      inStockOnly: inStockOnly === 'true',
      outOfStockHereOnly: outOfStockHereOnly === 'true',
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 50,
      asOfDate,
    });
    return { status: true, data };
  }

  // ── POS Quick Stock Lookup (Modal / Barcode Inquiry) ──
  @Get('pos-quick-stock')
  @UseGuards(JwtAuthGuard)
  async getPosQuickStock(
    @Query('search') search: string,
    @Query('currentLocationId') currentLocationId?: string,
  ) {
    return this.posOverallStockMatrixService.getQuickItemStock(search, currentLocationId);
  }

  // ── POS Overall Stock Matrix Excel Export (Direct Stream) ──
  @Get('pos-stock-matrix/export')
  @UseGuards(JwtAuthGuard)
  async exportPosStockMatrix(
    @Req() req: any,
    @Query('search') search?: string,
    @Query('brandId') brandId?: string,
    @Query('categoryId') categoryId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('genderId') genderId?: string,
    @Query('sizeId') sizeId?: string,
    @Query('colorId') colorId?: string,
    @Query('locationId') locationId?: string,
    @Query('inStockOnly') inStockOnly?: string,
    @Query('asOfDate') asOfDate?: string,
    @Res() res?: any,
  ) {
    try {
      const scope = resolveScopedLocations(req, locationId);
      await this.posOverallStockMatrixService.streamExcel(
        {
          search,
          brandId,
          categoryId,
          divisionId,
          genderId,
          sizeId,
          colorId,
          locationId: scope.effectiveLocationId,
          allowedLocationIds: scope.isRestricted ? scope.effectiveLocationIds : undefined,
          excludeWarehouses: scope.excludeWarehouses,
          inStockOnly: inStockOnly === 'true',
          asOfDate,
          format: 'xlsx',
        },
        res,
      );
    } catch (err: any) {
      const status = err?.status ?? 500;
      res.status(status).send({ status: false, message: err?.message ?? 'Export failed' });
    }
  }
}
