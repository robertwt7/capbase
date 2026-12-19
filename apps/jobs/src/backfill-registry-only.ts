// Must stay the first import — see instrument.ts.
import './instrument';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { refreshRegistryOnly, refreshThinProfile } from '@repo/db';

import { AppModule } from './app.module';
import { IngestLock } from './ingest/ingest-lock';
import { PrismaService } from './prisma/prisma.service';

// One-off CLI: `node dist/backfill-registry-only.js` — recomputes both company
// indexing flags, Company.registryOnly (a thin register-only profile) and
// Company.thinProfile (no public substance beyond a listing), each noindex and
// out of the sitemap, and re-runs the full refresh by hand. No network.
// Idempotent: only rows whose value changed are written, so a second run writes
// 0. Holds the ingest lock, because an ingest writing rounds at the same time
// would race the pass (every ingest run ends with this same refresh anyway).
async function main() {
  const logger = new Logger('BackfillRegistryOnly');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'warn', 'error'],
  });
  try {
    const prisma = app.get(PrismaService);
    const locked = await app
      .get(IngestLock)
      .runExclusive('backfill-registry-only', async () => ({
        registryOnly: await refreshRegistryOnly(prisma),
        thinProfile: await refreshThinProfile(prisma),
      }));
    if (!locked.ran) {
      logger.error('Another ingest holds the lock (the cron?) — retry when it finishes');
      process.exitCode = 75; // EX_TEMPFAIL
      return;
    }
    const [registryOnly, thin] = await Promise.all([
      prisma.company.count({ where: { registryOnly: true } }),
      prisma.company.count({ where: { thinProfile: true } }),
    ]);
    logger.log(
      `Backfill done: ${locked.result.registryOnly} registry-only and ${locked.result.thinProfile} thin-profile flags updated; ` +
        `${registryOnly} now registry-only, ${thin} thin`,
    );
  } finally {
    await app.close();
  }
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (err: unknown) => {
    new Logger('BackfillRegistryOnly').error(`Backfill failed: ${String(err)}`);
    process.exit(1);
  },
);
