import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CreditsModule } from '../credits/credits.module';
import { CommerceService } from './commerce.service';
import { CommerceController } from './commerce.controller';

@Module({
  imports: [AuthModule, CreditsModule],
  providers: [CommerceService],
  controllers: [CommerceController],
  exports: [CommerceService],
})
export class CommerceModule {}
