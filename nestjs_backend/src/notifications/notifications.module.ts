import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { NotificationsGateway } from './notifications.gateway';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { FirebasePushService } from './firebase-push.service';

@Global()
@Module({
  imports: [PrismaModule],
  providers: [NotificationsGateway, NotificationsService, FirebasePushService],
  controllers: [NotificationsController],
  exports: [NotificationsGateway, NotificationsService, FirebasePushService],
})
export class NotificationsModule {}
