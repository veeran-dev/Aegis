import { Controller, Get, Header, Param } from '@nestjs/common';
import { FundamentalAnalysisService } from './fundamental-analysis.service';

@Controller('fundamental-analysis')
export class FundamentalAnalysisController {
  constructor(private readonly analysis: FundamentalAnalysisService) {}

  @Get(':identifier')
  @Header('Cache-Control', 'no-store')
  report(@Param('identifier') identifier: string) {
    return this.analysis.report(identifier);
  }
}
