import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Req,
} from '@nestjs/common';
import { FabricVendorTrackerService } from './fabric-vendor-tracker.service';
import { CreateFabricIssueDto, AddTrackerAccessoriesDto } from './dto/create-fabric-issue.dto';
import { UpdateConsumptionDto } from './dto/update-consumption.dto';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { FabricStatus } from '@prisma/client';

@ApiTags('Fabric Vendor Tracker')
@Controller('api/fabric-vendor-tracker')
export class FabricVendorTrackerController {
  constructor(private readonly service: FabricVendorTrackerService) {}

  @Post()
  @ApiOperation({ summary: 'Issue fabric to a vendor' })
  create(@Body() dto: CreateFabricIssueDto, @Req() req: any) {
    return this.service.create(dto, {
      userId: req.user?.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post(':id/accessories')
  @ApiOperation({ summary: 'Issue additional packaging/accessories on an existing tracker' })
  addAccessories(
    @Param('id') id: string,
    @Body() dto: AddTrackerAccessoriesDto,
    @Req() req: any,
  ) {
    return this.service.addAccessories(id, dto, {
      userId: req.user?.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Patch(':id/consumption')
  @ApiOperation({ summary: 'Log consumption and returned fabric from a vendor' })
  updateConsumption(
    @Param('id') id: string,
    @Body() dto: UpdateConsumptionDto,
    @Req() req: any,
  ) {
    return this.service.updateConsumption(id, dto, {
      userId: req.user?.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Get('vendor-summary')
  @ApiOperation({ summary: 'Get vendor-wise Fabric & Accessories issue summary (quantity & PKR amount)' })
  getVendorIssueSummary(
    @Query('supplierId') supplierId?: string,
    @Query('type') type?: 'ALL' | 'FABRIC' | 'ACCESSORY',
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('search') search?: string,
  ) {
    return this.service.getVendorIssueSummary({ supplierId, type, from, to, search });
  }

  @Get('ledger')
  @ApiOperation({ summary: 'Get dedicated chronological Fabric & Accessories stock & value ledger' })
  getLedger(
    @Query('type') type?: 'FABRIC' | 'ACCESSORY' | 'ALL',
    @Query('itemId') itemId?: string,
    @Query('supplierId') supplierId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('search') search?: string,
  ) {
    return this.service.getFabricAndAccessoriesLedger({
      type,
      itemId,
      supplierId,
      warehouseId,
      from,
      to,
      search,
    });
  }

  @Get()
  @ApiOperation({ summary: 'Get all fabric vendor tracking records' })
  findAll(
    @Query('supplierId') supplierId?: string,
    @Query('itemId') itemId?: string,
    @Query('status') status?: FabricStatus,
    @Query('search') search?: string,
  ) {
    return this.service.findAll({ supplierId, itemId, status, search });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get details of a specific fabric tracker record' })
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a fabric tracker record and revert stock movements' })
  remove(@Param('id') id: string, @Req() req: any) {
    return this.service.remove(id, {
      userId: req.user?.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }
}
