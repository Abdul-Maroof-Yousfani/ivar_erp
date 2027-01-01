import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { StockLedgerModule } from '../warehouse/stock-ledger/stock-ledger.module';
import { PurchaseInvoiceModule } from '../purchase/purchase-invoice/purchase-invoice.module';
import { AccountingModule } from '../finance/accounting/accounting.module';
import { FinanceAccountConfigModule } from '../finance/finance-account-config/finance-account-config.module';
import { ProductionController } from './production.controller';
import { ProductionService } from './production.service';

@Module({
  imports: [
    PrismaModule,
    StockLedgerModule,
    PurchaseInvoiceModule,
    AccountingModule,
    FinanceAccountConfigModule,
  ],
  controllers: [ProductionController],
  providers: [ProductionService],
  exports: [ProductionService],
})
export class ProductionModule {}

