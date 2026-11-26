import { Module } from '@nestjs/common';
import { CreditsService } from './credits.service';
import { CreditRulesService } from './credit-rules.service';

@Module({
  providers: [CreditsService, CreditRulesService],
  exports: [CreditsService, CreditRulesService],
})
export class CreditsModule {}
