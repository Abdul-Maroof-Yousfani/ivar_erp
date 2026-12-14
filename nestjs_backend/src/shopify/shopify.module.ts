import { Module } from '@nestjs/common';
import { ShopifyService } from './shopify.service';
import { ShopifyWebhookController } from './shopify-webhook.controller';
import { ShopifyVoucherLifecycleService } from './shopify-voucher-lifecycle.service';
import { DatabaseModule } from '../database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [ShopifyWebhookController],
  providers: [ShopifyService, ShopifyVoucherLifecycleService],
  exports: [ShopifyService, ShopifyVoucherLifecycleService], // Export so VoucherService (PosConfigModule) and CourierifyModule can use them
})
export class ShopifyModule {}

