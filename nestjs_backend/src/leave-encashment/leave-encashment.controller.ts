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
  UseGuards,
} from '@nestjs/common';
import { LeaveEncashmentService } from './leave-encashment.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import {
  CreateLeaveEncashmentDto,
  UpdateLeaveEncashmentDto,
  ApproveLeaveEncashmentDto,
  CreateMyLeaveEncashmentDto,
  CancelLeaveEncashmentDto,
  ListMyLeaveEncashmentQueryDto,
} from './dto/leave-encashment.dto';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiBody,
  ApiQuery,
} from '@nestjs/swagger';

/** Builds the request context (user + client info) from the HTTP request. */
function buildCtx(req: any) {
  const user = req.user as any;
  const userId = user?.userId || user?.sub || user?.id || null;
  const roleName = (user?.roleName || '').toLowerCase();
  const isAdmin =
    ['admin', 'super admin', 'super_admin'].includes(roleName) ||
    (Array.isArray(user?.permissions) && user.permissions.includes('*'));
  return {
    userId: userId as string,
    isAdmin,
    ipAddress: req.ip as string,
    userAgent: req.headers['user-agent'] as string,
  };
}

@ApiTags('Leave Encashment')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('api')
export class LeaveEncashmentController {
  constructor(private service: LeaveEncashmentService) {}

  // ---------------------------------------------------------------------
  // Mobile / self-service (employee)  -- static routes MUST stay above :id
  // ---------------------------------------------------------------------

  @Get('leave-encashments/my/eligibility')
  @Permissions('hr.leave-encashment.request', 'hr.leave-encashment.create')
  @ApiOperation({
    summary:
      '[Mobile] My leave balances available for encashment + per day amount',
  })
  async myEligibility(@Req() req: any) {
    return this.service.getMyEligibility(buildCtx(req).userId);
  }

  @Get('leave-encashments/my')
  @Permissions(
    'hr.leave-encashment.request',
    'hr.leave-encashment.read',
    'hr.leave-encashment.create',
  )
  @ApiOperation({ summary: '[Mobile] List my leave encashment requests' })
  async listMy(@Req() req: any, @Query() query: ListMyLeaveEncashmentQueryDto) {
    return this.service.listMy(buildCtx(req).userId, {
      workflowStatus: query.workflowStatus,
      page: query.page ? Number(query.page) : undefined,
      limit: query.limit ? Number(query.limit) : undefined,
    });
  }

  @Post('leave-encashments/my')
  @Permissions('hr.leave-encashment.request', 'hr.leave-encashment.create')
  @ApiOperation({
    summary:
      '[Mobile] Submit my leave encashment request (amount is calculated on server)',
  })
  async createMy(@Body() body: CreateMyLeaveEncashmentDto, @Req() req: any) {
    const ctx = buildCtx(req);
    return this.service.createMy(ctx.userId, body, ctx);
  }

  @Get('leave-encashments/my/:id')
  @Permissions(
    'hr.leave-encashment.request',
    'hr.leave-encashment.read',
    'hr.leave-encashment.create',
  )
  @ApiOperation({
    summary: '[Mobile] My request detail with remarks timeline',
  })
  async getMy(@Param('id') id: string, @Req() req: any) {
    return this.service.getMy(buildCtx(req).userId, id);
  }

  @Post('leave-encashments/my/:id/cancel')
  @Permissions('hr.leave-encashment.request', 'hr.leave-encashment.create')
  @ApiOperation({
    summary: '[Mobile] Cancel my request (only before the approver decides)',
  })
  async cancelMy(
    @Param('id') id: string,
    @Body() body: CancelLeaveEncashmentDto,
    @Req() req: any,
  ) {
    const ctx = buildCtx(req);
    return this.service.cancelMy(ctx.userId, id, body || {}, ctx);
  }

  // ---------------------------------------------------------------------
  // Approver (HR Admin / CEO)
  // ---------------------------------------------------------------------

  @Get('leave-encashments/approvals/pending')
  @Permissions('hr.leave-encashment.approve')
  @ApiOperation({
    summary: '[Approver] Requests pending at me (with employee balance)',
  })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async approvalsPending(
    @Req() req: any,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.listApprovalsPending(buildCtx(req).userId, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('leave-encashments/approvals/history')
  @Permissions('hr.leave-encashment.approve')
  @ApiOperation({ summary: '[Approver] Requests I have approved / rejected' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async approvalsHistory(
    @Req() req: any,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.listApprovalsHistory(buildCtx(req).userId, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('leave-encashments/:id/start-review')
  @Permissions('hr.leave-encashment.approve')
  @ApiOperation({
    summary:
      '[HR Admin] Start review: Submitted -> Pending at HR Admin (optional step)',
  })
  async startReview(@Param('id') id: string, @Req() req: any) {
    return this.service.startReview(id, buildCtx(req));
  }

  // ---------------------------------------------------------------------
  // Existing (web portal) endpoints
  // ---------------------------------------------------------------------

  @Get('leave-encashments')
  @Permissions('hr.leave-encashment.read', 'hr.leave-encashment.approve')
  @ApiOperation({ summary: 'List leave encashments' })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'paymentMonth', required: false })
  @ApiQuery({ name: 'paymentYear', required: false })
  @ApiQuery({ name: 'paymentMonthYear', required: false })
  @ApiQuery({ name: 'approvalStatus', required: false })
  @ApiQuery({ name: 'status', required: false })
  async list(
    @Req() req: any,
    @Query('employeeId') employeeId?: string,
    @Query('paymentMonth') paymentMonth?: string,
    @Query('paymentYear') paymentYear?: string,
    @Query('paymentMonthYear') paymentMonthYear?: string,
    @Query('approvalStatus') approvalStatus?: string,
    @Query('status') status?: string,
  ) {
    return this.service.list(
      {
        employeeId,
        paymentMonth,
        paymentYear,
        paymentMonthYear,
        approvalStatus,
        status,
      },
      req.user,
    );
  }

  @Get('leave-encashments/:id')
  @Permissions('hr.leave-encashment.read', 'hr.leave-encashment.approve')
  @ApiOperation({ summary: 'Get leave encashment by id (with timeline)' })
  async get(@Param('id') id: string, @Req() req: any) {
    return this.service.get(id, req.user);
  }

  @Post('leave-encashments')
  @Permissions('hr.leave-encashment.create')
  @ApiOperation({
    summary:
      'Create leave encashment request (HR on behalf of employees). Send leaveTypeId to get server side validation/pricing',
  })
  async create(@Body() body: CreateLeaveEncashmentDto, @Req() req: any) {
    return this.service.create(body, buildCtx(req));
  }

  @Put('leave-encashments/:id')
  @Permissions('hr.leave-encashment.update')
  @ApiOperation({ summary: 'Update leave encashment request' })
  async update(
    @Param('id') id: string,
    @Body() body: UpdateLeaveEncashmentDto,
    @Req() req: any,
  ) {
    return this.service.update(id, body, buildCtx(req));
  }

  @Post('leave-encashments/:id/approve')
  @Permissions('hr.leave-encashment.approve')
  @ApiOperation({
    summary:
      'Approve leave encashment request (optional remarks / days / amount / payment month)',
  })
  async approve(
    @Param('id') id: string,
    @Body() body: ApproveLeaveEncashmentDto,
    @Req() req: any,
  ) {
    return this.service.approve(id, body || {}, buildCtx(req));
  }

  @Post('leave-encashments/:id/approve-level/:level')
  @Permissions('hr.leave-encashment.approve')
  @ApiOperation({
    summary: 'Approve leave encashment request by approval level',
  })
  async approveLevel(
    @Param('id') id: string,
    @Param('level') level: string,
    @Body() body: ApproveLeaveEncashmentDto,
    @Req() req: any,
  ) {
    return this.service.approveLevel(
      id,
      Number(level) as 1 | 2,
      body || {},
      buildCtx(req),
    );
  }

  @Post('leave-encashments/:id/reject')
  @Permissions('hr.leave-encashment.approve')
  @ApiOperation({
    summary: 'Reject leave encashment request (reason required)',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        remarks: { type: 'string' },
        rejectionReason: { type: 'string' },
      },
    },
  })
  async reject(
    @Param('id') id: string,
    @Body() body: ApproveLeaveEncashmentDto,
    @Req() req: any,
  ) {
    return this.service.reject(id, body || {}, buildCtx(req));
  }

  @Post('leave-encashments/:id/reject-level/:level')
  @Permissions('hr.leave-encashment.approve')
  @ApiOperation({
    summary: 'Reject leave encashment request by approval level',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        remarks: { type: 'string' },
        rejectionReason: { type: 'string' },
      },
    },
  })
  async rejectLevel(
    @Param('id') id: string,
    @Param('level') level: string,
    @Body() body: ApproveLeaveEncashmentDto,
    @Req() req: any,
  ) {
    return this.service.rejectLevel(
      id,
      Number(level) as 1 | 2,
      body || {},
      buildCtx(req),
    );
  }

  @Delete('leave-encashments/:id')
  @Permissions('hr.leave-encashment.delete')
  @ApiOperation({ summary: 'Delete leave encashment request' })
  async remove(@Param('id') id: string, @Req() req: any) {
    return this.service.remove(id, buildCtx(req));
  }
}
