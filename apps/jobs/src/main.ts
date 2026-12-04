// Must stay the first import — see instrument.ts.
import './instrument';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module';
import { EnrichmentScheduler } from './enrichment/enrichment.scheduler';
import { IngestScheduler } from './ingest/ingest.scheduler';

// Long-running worker: an HTTP server (health endpoint for Docker) plus the
// cron jobs. This is the only entry point that starts the schedulers — the
// one-off CLIs boot the same AppModule and must never run a scheduled ingest.
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const port = Number(process.env.PORT ?? 3002);
  await app.listen(port);
  app.get(IngestScheduler).start();
  app.get(EnrichmentScheduler).start();
  new Logger('Jobs').log(`Worker listening on :${port}`);
}

void bootstrap();
