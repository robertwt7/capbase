import { Injectable, Logger } from '@nestjs/common';

import { loadFxTable } from '../../util/fx';
import type { FetchOptions, IngestionSource, NormalizedRecord, SourceBatch } from '../ingestion-source';
import { CordisClient } from './cordis.client';
import { CORDIS, CordisAggregator } from './cordis.parser';

/** Records per batch: one batch written before the next is built. */
const BATCH = 500;

/**
 * CORDIS — EU research and innovation grants (FP7, Horizon 2020, Horizon
 * Europe, the EIC Accelerator included). The EU analogue of SBIR / Innovate UK.
 *
 * Every private for-profit participant (`activityType = PRC`) that received EU
 * money, keyed by its Participant Identification Code (PIC), with each
 * participation as a `Grant` round in euros and its USD equivalent at the ECB
 * rate of the project's start date. A checksum-valid French or Norwegian VAT
 * number is read for the SIREN / organisation number it embeds, which is what
 * joins a grantee to its register row. CORDIS records only the grant, never
 * EIC Fund equity.
 *
 * Runs before GLEIF and the registers (registration order), so they see the
 * register numbers it wrote.
 *
 * Streams, though it cannot write until every programme is read (a PIC's
 * grants span all three): the download is aggregated first, with no index
 * loaded, then written 500 records at a time, the aggregate shrinking as it
 * goes. As a stream it also writes against the company and investor indexes
 * only — the person and fund indexes a materialising source loads put the
 * job past its heap on prod.
 */
@Injectable()
export class CordisSource implements IngestionSource {
  readonly name = CORDIS;
  private readonly logger = new Logger(CordisSource.name);

  constructor(private readonly client: CordisClient) {}

  /** Streaming only — `run()` never calls this when `stream` exists. */
  async fetch(): Promise<NormalizedRecord[]> {
    return [];
  }

  /** `days` is ignored — each programme is a full monthly snapshot. */
  async *stream(opts: FetchOptions): AsyncIterable<SourceBatch> {
    const fx = await loadFxTable();
    const aggregator = new CordisAggregator(fx);
    for (const programme of this.client.programmes) {
      aggregator.startProgramme(programme);
      const before = { ...aggregator.drops, kept: aggregator.participations, firms: aggregator.size };
      const read = await this.client.streamProgramme(
        programme,
        (row) => aggregator.addProject(row),
        (row) => aggregator.addParticipation(row),
      );
      const d = aggregator.drops;
      this.logger.log(
        `CORDIS ${programme}: ${read.projects} projects (${aggregator.projectCount} kept, ` +
          `${d.projectsMalformed - before.projectsMalformed} malformed), ${read.organizations} participations → ` +
          `${aggregator.participations - before.kept} kept, ${aggregator.size - before.firms} new firms ` +
          `(dropped: ${d.notPrivate - before.notPrivate} not private, ${d.noPic - before.noPic} no PIC, ` +
          `${d.unknownProject - before.unknownProject} unknown project, ${d.noAmount - before.noAmount} no money, ` +
          `${d.noDate - before.noDate} no date, ${d.noFx - before.noFx} no FX rate)`,
      );
    }

    this.logger.log(
      `CORDIS: ${aggregator.size} firms, ${aggregator.grantCount} grants, ` +
        `${aggregator.registerCount} with a VAT-derived register number`,
    );
    let left = opts.limit;
    for (const batch of aggregator.batches(BATCH)) {
      if (left <= 0) break;
      const records = batch.length > left ? batch.slice(0, left) : batch;
      left -= records.length;
      yield { records };
    }
  }
}
