import { describe, expect, it, jest } from '@jest/globals';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';

jest.mock('@sentry/nestjs', () => ({ captureException: jest.fn(), captureMessage: jest.fn() }));
jest.mock('./ingest/citation-backfill', () => ({ runCitationBackfill: jest.fn() }));
jest.mock(
  './enrichment/website-enrichment.service',
  () => ({ WebsiteEnrichmentService: class WebsiteEnrichmentService {} }),
  { virtual: true },
);

import { EnrichmentScheduler } from './enrichment/enrichment.scheduler';
import type { WebsiteEnrichmentService } from './enrichment/website-enrichment.service';
import type { IngestLock } from './ingest/ingest-lock';
import { IngestScheduler } from './ingest/ingest.scheduler';
import type { IngestService } from './ingest/ingest.service';
import type { PrismaService } from './prisma/prisma.service';

// Every schedule configured, so a scheduler that registered on boot would show.
const config = new ConfigService({
  CRON_SCHEDULE: '0 6 * * *',
  MONTHLY_INGEST_SOURCES: 'INNOVATE_UK',
  TECH_ENRICHMENT_ENABLED: 'true',
  TECH_ENRICHMENT_COMPANY_IDS: 'company-1',
});
const lock = {} as IngestLock;

/** The shape every one-off CLI has: AppModule's ScheduleModule and both
 *  schedulers, booted with createApplicationContext and never started. */
@Module({
  imports: [ScheduleModule.forRoot()],
  providers: [
    {
      provide: IngestScheduler,
      inject: [SchedulerRegistry],
      useFactory: (registry: SchedulerRegistry) =>
        new IngestScheduler({} as IngestService, lock, config, registry, {} as PrismaService),
    },
    {
      provide: EnrichmentScheduler,
      inject: [SchedulerRegistry],
      useFactory: (registry: SchedulerRegistry) =>
        new EnrichmentScheduler({} as WebsiteEnrichmentService, lock, config, registry),
    },
  ],
})
class CliShapedModule {}

describe('worker schedulers', () => {
  it('schedule nothing when a context boots — only start() (main.ts) registers cron jobs', async () => {
    const app = await NestFactory.createApplicationContext(CliShapedModule, { logger: false });
    const registry = app.get(SchedulerRegistry);
    try {
      expect([...registry.getCronJobs().keys()]).toEqual([]);

      app.get(IngestScheduler).start();
      app.get(EnrichmentScheduler).start();
      expect([...registry.getCronJobs().keys()].sort()).toEqual([
        'monthly-snapshots',
        'sec-form-d',
        'website-technology',
      ]);
    } finally {
      await app.close();
    }
  });
});
