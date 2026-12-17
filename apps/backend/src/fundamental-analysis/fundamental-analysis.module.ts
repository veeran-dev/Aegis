import { Module } from '@nestjs/common';
import { DalalosClient } from './dalalos.client';
import { FundamentalAnalysisController } from './fundamental-analysis.controller';
import { FundamentalAnalysisService } from './fundamental-analysis.service';
import { FundamentalReportStore } from './fundamental-report.store';

@Module({
  controllers: [FundamentalAnalysisController],
  providers: [
    DalalosClient,
    FundamentalAnalysisService,
    FundamentalReportStore,
  ],
})
export class FundamentalAnalysisModule {}
