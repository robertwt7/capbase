// Must stay the first import — see instrument.ts.
import './instrument';

import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { refreshDirectoryCounts } from '@repo/db';

import { AppModule } from './app.module';
import { IngestLock } from './ingest/ingest-lock';
import { PrismaService } from './prisma/prisma.service';
import {
  deleteCitationsSql,
  purgeFactsSql,
  purgeSkipReason,
  qidOfEntityUri,
  type PurgeFacts,
  type PurgeSkipReason,
} from './purge/wikidata-projects';
import { WikidataClient } from './sources/wikidata/wikidata.client';
import { projectItemsQuery } from './sources/wikidata/wikidata.queries';

const BATCH = 200;

/**
 * One-off CLI: `node dist/purge-wikidata-projects.js` — deletes the companies
 * the Wikidata seed created for *project* items (P31 = Q170584).
 *
 * The EIB lists itself as investor (P1951) on ~5.6k projects — a motorway, a
 * water plant — so the old `?company wdt:P1951 ?investor` seed ingested them as
 * companies. The seed now excludes projects (`wikidata.queries.ts`), so a
 * re-ingest never recreates them, and this is NOT part of `ingest-all`.
 *
 * Selection is one SPARQL query (every project with an investor statement),
 * intersected with our WIKIDATA-keyed rows. A row any human or other source
 * touched is skipped and counted by reason (`purgeSkipReason`). **Dry run by
 * default**: `CONFIRM=yes` deletes, per batch of 200 in one transaction —
 * citations (company and child rows), identifiers, merge candidates, ingest
 * bindings, then the company (its children cascade). `Source` rows are left:
 * they are shared and deduplicated by URL. Idempotent — a re-run deletes 0.
 */
async function main() {
  const logger = new Logger('PurgeWikidataProjects');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'warn', 'error'],
  });
  const confirm = app.get(ConfigService).get<string>('CONFIRM') === 'yes';
  try {
    const prisma = app.get(PrismaService);
    const wikidata = app.get(WikidataClient);

    const bindings = await wikidata.runQuery(projectItemsQuery());
    const qids = [...new Set(bindings.map((b) => (b.p?.value ? qidOfEntityUri(b.p.value) : null)))].filter(
      (q): q is string => q !== null,
    );
    if (qids.length === 0) {
      // runQuery answers [] on an unrecoverable error: never read that as "nothing to do" silently.
      logger.error('Wikidata returned no project items — query failed or the endpoint is down; nothing deleted');
      process.exitCode = 1;
      return;
    }
    logger.log(`Wikidata lists ${qids.length} project items with an investor statement`);

    const candidates: string[] = [];
    for (let i = 0; i < qids.length; i += 5000) {
      const rows = await prisma.company.findMany({
        where: { externalSource: 'WIKIDATA', externalId: { in: qids.slice(i, i + 5000) } },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      candidates.push(...rows.map((r) => r.id));
    }
    logger.log(`${candidates.length} of them are WIKIDATA company rows here${confirm ? '' : ' (dry run: CONFIRM=yes deletes)'}`);

    const skipped: Partial<Record<PurgeSkipReason, number>> = {};
    const skipSamples: string[] = [];
    let deletable = 0;
    let deleted = 0;
    let citations = 0;

    const locked = await app.get(IngestLock).runExclusive('purge-wikidata-projects', async () => {
      for (let i = 0; i < candidates.length; i += BATCH) {
        const batch = candidates.slice(i, i + BATCH);
        const facts = await prisma.$queryRaw<(PurgeFacts & { id: string })[]>(purgeFactsSql(batch));
        const ids: string[] = [];
        for (const f of facts) {
          const reason = purgeSkipReason(f);
          if (!reason) ids.push(f.id);
          else {
            skipped[reason] = (skipped[reason] ?? 0) + 1;
            if (skipSamples.length < 20) skipSamples.push(`${reason}:${f.id}`);
          }
        }
        deletable += ids.length;
        if (!confirm || ids.length === 0) continue;

        const [cit, , , , gone] = await prisma.$transaction([
          prisma.$executeRaw(deleteCitationsSql(ids)),
          prisma.entityIdentifier.deleteMany({ where: { entityType: 'company', entityId: { in: ids } } }),
          prisma.mergeCandidate.deleteMany({
            where: { entityType: 'company', OR: [{ leftId: { in: ids } }, { rightId: { in: ids } }] },
          }),
          prisma.companyIngestBinding.deleteMany({ where: { companyId: { in: ids } } }),
          prisma.company.deleteMany({ where: { id: { in: ids } } }),
        ]);
        citations += cit;
        deleted += gone.count;
        logger.log(`Progress: ${deleted} companies, ${citations} citations deleted`);
      }
    });
    if (!locked.ran) {
      logger.error('Another ingest holds the lock (the cron?) — retry when it finishes');
      process.exitCode = 75; // EX_TEMPFAIL
      return;
    }

    logger.log(
      confirm
        ? `Purge done: ${deleted} companies and ${citations} citations deleted`
        : `Dry run: ${deletable} companies would be deleted`,
    );
    logger.log(`Skipped (kept) by reason: ${JSON.stringify(skipped)}`);
    if (skipSamples.length) logger.log(`Skip samples: ${skipSamples.join(', ')}`);

    if (confirm && deleted > 0) {
      // The EIB's holdings on the deleted rows no longer count towards its /investors sort key.
      const counts = await refreshDirectoryCounts(prisma);
      logger.log(`Directory counts: ${counts.people} people, ${counts.investors} investors updated`);
    }
  } finally {
    await app.close();
  }
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (err: unknown) => {
    new Logger('PurgeWikidataProjects').error(`Purge failed: ${String(err)}`);
    process.exit(1);
  },
);
