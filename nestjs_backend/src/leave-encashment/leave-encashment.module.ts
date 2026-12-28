import { Module } from '@nestjs/common';
import { LeaveEncashmentController } from './leave-encashment.controller';
import { LeaveEncashmentService } from './leave-encashment.service';
import { DatabaseModule } from '../database/database.module';
import { ActivityLogsModule } from '../activity-logs/activity-logs.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { LeaveApplicationModule } from '../leave-application/leave-application.module';

@Module({
  imports: [
    DatabaseModule,
    ActivityLogsModule,
    NotificationsModule,
    LeaveApplicationModule,
  ],
  controllers: [LeaveEncashmentController],
  providers: [LeaveEncashmentService],
  exports: [LeaveEncashmentService],
})
export class LeaveEncashmentModule {}
