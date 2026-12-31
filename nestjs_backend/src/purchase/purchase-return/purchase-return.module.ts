import { Module } from '@nestjs/common';
import { PurchaseReturnService } from './purchase-return.service';
import { PurchaseReturnController } from './purchase-return.controller';
import { PrismaModule } from '../../prisma/prisma.module';
import { AccountingModule } from '../../finance/accounting/accounting.module';
import { FinanceAccountConfigModule } from '../../finance/finance-account-config/finance-account-config.module';

@Module({
  imports: [PrismaModule, AccountingModule, FinanceAccountConfigModule],
  controllers: [PurchaseReturnController],
  providers: [PurchaseReturnService],
  exports: [PurchaseReturnService],
})
export class PurchaseReturnModule {}