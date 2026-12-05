import { Module } from '@nestjs/common';

import { GoogleSheetsClient } from './google-sheets.client';
import { NpsController } from './nps.controller';
import { NpsService } from './nps.service';
import { NpsSyncService } from './nps-sync.service';

@Module({
  controllers: [NpsController],
  providers: [NpsService, NpsSyncService, GoogleSheetsClient],
  // NpsSyncService is exported for the scheduler, which runs every tenant's
  // sheet on a timer rather than waiting for somebody to open the screen.
  exports: [NpsService, NpsSyncService],
})
export class NpsModule {}
