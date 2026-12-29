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
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { LoanRequestService, type LoanRequestCtx } from './loan-request.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import {
  ApproveLoanRequestDto,
  CancelLoanRequestDto,
  CreateLoanRequestDto,
  CreateMyLoanRequestDto,
  DisburseLoanDto,
  ListMyLoanQueryDto,
  ReassignLoanStepDto,
  UpdateLoanRequestDto,
} from './dto/create-loan-request.dto';

function buildCtx(req: any): LoanRequestCtx {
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

@ApiTags('Loan Request')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('api')
export class LoanRequestController {
  constructor(private service: LoanRequestService) {}

  // -------------------------------------------------------------------------
  // Mobile / self-service (employee) -- static routes MUST stay above :id
  // -------------------------------------------------------------------------

  @Get('loan-requests/my/form-data')
  @Permissions('hr.loan-request.request', 'hr.loan-request.create')
  @ApiOperation({
    summary:
      '[Mobile] My loan eligibility, 2x salary limit, active loan check, loan types & approval chain',
  })
  async myFormData(@Req() req: any) {
    return this.service.getMyFormData(buildCtx(req).userId!);
  }

  @Get('loan-requests/my')
  @Permissions('hr.loan-request.request', 'hr.loan-request.read')
  @ApiOperation({ summary: '[Mobile] List my loan requests' })
  async listMy(@Req() req: any, @Query() query: ListMyLoanQueryDto) {
    return this.service.listMy(buildCtx(req).userId!, {
      workflowStatus: query.workflowStatus,
      page: query.page ? Number(query.page) : undefined,
      limit: query.limit ? Number(query.limit) : undefined,
    });
  }

  @Post('loan-requests/my')
  @Permissions('hr.loan-request.request', 'hr.loan-request.create')
  @ApiOperation({
    summary:
      '[Mobile] Submit my loan request (enforces probation, 2x salary, max 6 months & single active loan)',
  })
  async createMy(@Body() body: CreateMyLoanRequestDto, @Req() req: any) {
    const ctx = buildCtx(req);
    return this.service.createMy(ctx.userId!, body, ctx);
  }

  @Get('loan-requests/my/:id')
  @Permissions('hr.loan-request.request', 'hr.loan-request.read')
  @ApiOperation({
    summary: '[Mobile] My loan request detail with dynamic remarks timeline',
  })
  async getMy(@Param('id') id: string, @Req() req: any) {
    return this.service.getMy(buildCtx(req).userId!, id);
  }

  @Post('loan-requests/my/:id/cancel')
  @Permissions('hr.loan-request.request', 'hr.loan-request.create')
  @ApiOperation({
    summary:
      '[Mobile] Cancel my loan request (only allowed before first approver acts)',
  })
  async cancelMy(
    @Param('id') id: string,
    @Body() body: CancelLoanRequestDto,
    @Req() req: any,
  ) {
    const ctx = buildCtx(req);
    return this.service.cancelMy(ctx.userId!, id, body || {}, ctx);
  }

  // -------------------------------------------------------------------------
  // Approver (HOD / HR Admin / CEO / Dynamic Role)
  // -------------------------------------------------------------------------

  @Get('loan-requests/approvals/pending')
  @Permissions('hr.loan-request.request', 'hr.loan-request.approve')
  @ApiOperation({
    summary: '[Approver] Loan requests currently pending at me',
  })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async approvalsPending(
    @Req() req: any,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.listApprovalsPending(buildCtx(req).userId!, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('loan-requests/approvals/history')
  @Permissions('hr.loan-request.request', 'hr.loan-request.approve')
  @ApiOperation({
    summary: '[Approver] Loan requests I have approved or rejected',
  })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async approvalsHistory(
    @Req() req: any,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.listApprovalsHistory(buildCtx(req).userId!, {
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('loan-requests/approvals/:id')
  @Permissions('hr.loan-request.request', 'hr.loan-request.approve')
  @ApiOperation({
    summary:
      '[Approver] Loan request detail with timeline and employee salary/loan context',
  })
  async approvalDetail(@Param('id') id: string, @Req() req: any) {
    const ctx = buildCtx(req);
    return this.service.getApprovalDetail(ctx.userId!, id, Boolean(ctx.isAdmin));
  }

  // -------------------------------------------------------------------------
  // Accounts Processing (In process -> Completed)
  // -------------------------------------------------------------------------

  @Get('loan-requests/processing/pending')
  @Permissions('hr.loan-request.disburse', 'hr.loan-request.approve')
  @ApiOperation({
    summary: '[Accounts] Approved loan requests awaiting payout/disbursement',
  })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async processingPending(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.listProcessingPending({
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('loan-requests/:id/disburse')
  @Permissions('hr.loan-request.disburse', 'hr.loan-request.approve')
  @ApiOperation({
    summary:
      '[Accounts] Mark approved loan as disbursed/issued (In process -> Completed)',
  })
  async disburse(
    @Param('id') id: string,
    @Body() body: DisburseLoanDto,
    @Req() req: any,
  ) {
    return this.service.disburse(id, body, buildCtx(req));
  }

  @Post('loan-requests/:id/reassign')
  @Permissions('hr.loan-request.approve')
  @ApiOperation({
    summary: '[Admin] Reassign pending approval step to another user',
  })
  async reassign(
    @Param('id') id: string,
    @Body() body: ReassignLoanStepDto,
    @Req() req: any,
  ) {
    return this.service.reassignStep(id, body, buildCtx(req));
  }

  // -------------------------------------------------------------------------
  // Existing / Web Portal Endpoints
  // -------------------------------------------------------------------------

  @Get('loan-requests')
  @Permissions('hr.loan-request.read', 'hr.loan-request.approve')
  @ApiOperation({ summary: 'List loan requests' })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'loanTypeId', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'approvalStatus', required: false })
  @ApiQuery({ name: 'workflowStatus', required: false })
  @ApiQuery({ name: 'requestedDate', required: false })
  @ApiQuery({ name: 'repaymentStartMonthYear', required: false })
  async list(
    @Req() req: any,
    @Query('employeeId') employeeId?: string,
    @Query('loanTypeId') loanTypeId?: string,
    @Query('status') status?: string,
    @Query('approvalStatus') approvalStatus?: string,
    @Query('workflowStatus') workflowStatus?: string,
    @Query('requestedDate') requestedDate?: string,
    @Query('repaymentStartMonthYear') repaymentStartMonthYear?: string,
  ) {
    return this.service.list(
      {
        employeeId,
        loanTypeId,
        status,
        approvalStatus,
        workflowStatus,
        requestedDate,
        repaymentStartMonthYear,
      },
      req.user,
    );
  }

  @Get('loan-requests/:id')
  @Permissions('hr.loan-request.read', 'hr.loan-request.approve')
  @ApiOperation({ summary: 'Get loan request by id (with timeline)' })
  async get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Post('loan-requests')
  @Permissions('hr.loan-request.create')
  @ApiOperation({ summary: 'Create loan request (Web HR)' })
  async create(@Body() body: CreateLoanRequestDto, @Req() req: any) {
    return this.service.create(body, buildCtx(req));
  }

  @Put('loan-requests/:id')
  @Permissions('hr.loan-request.update')
  @ApiOperation({
    summary: 'Update loan request (allowed only before level 1 acts)',
  })
  async update(
    @Param('id') id: string,
    @Body() body: UpdateLoanRequestDto,
    @Req() req: any,
  ) {
    return this.service.update(id, body, buildCtx(req));
  }

  @Post('loan-requests/:id/approve')
  @Permissions('hr.loan-request.request', 'hr.loan-request.approve')
  @ApiOperation({
    summary:
      'Approve current pending loan request step (mandatory remarks + optional term adjustments)',
  })
  @ApiBody({ type: ApproveLoanRequestDto })
  async approve(
    @Param('id') id: string,
    @Body() body: ApproveLoanRequestDto,
    @Req() req: any,
  ) {
    return this.service.approve(id, body || {}, buildCtx(req));
  }

  @Post('loan-requests/:id/approve-level/:level')
  @Permissions('hr.loan-request.request', 'hr.loan-request.approve')
  @ApiOperation({ summary: 'Approve loan request by approval level' })
  async approveLevel(
    @Param('id') id: string,
    @Param('level') level: string,
    @Body() body: ApproveLoanRequestDto,
    @Req() req: any,
  ) {
    const levelNumber = Number(level);
    return this.service.approveLevel(id, levelNumber, body || {}, buildCtx(req));
  }

  @Post('loan-requests/:id/reject')
  @Permissions('hr.loan-request.request', 'hr.loan-request.approve')
  @ApiOperation({
    summary: 'Reject current pending loan request step (remarks mandatory)',
  })
  @ApiBody({ type: ApproveLoanRequestDto })
  async reject(
    @Param('id') id: string,
    @Body() body: ApproveLoanRequestDto,
    @Req() req: any,
  ) {
    return this.service.reject(id, body || {}, buildCtx(req));
  }

  @Post('loan-requests/:id/reject-level/:level')
  @Permissions('hr.loan-request.request', 'hr.loan-request.approve')
  @ApiOperation({ summary: 'Reject loan request by approval level' })
  async rejectLevel(
    @Param('id') id: string,
    @Param('level') level: string,
    @Body() body: ApproveLoanRequestDto,
    @Req() req: any,
  ) {
    const levelNumber = Number(level);
    return this.service.rejectLevel(id, levelNumber, body || {}, buildCtx(req));
  }

  @Delete('loan-requests/:id')
  @Permissions('hr.loan-request.delete')
  @ApiOperation({
    summary: 'Delete loan request (allowed only before level 1 acts)',
  })
  async remove(@Param('id') id: string, @Req() req: any) {
    return this.service.remove(id, buildCtx(req));
  }
}
