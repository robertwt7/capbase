import { Injectable, Logger } from '@nestjs/common';

import { loadFxTable } from '../../util/fx';
import type { FetchOptions, IngestionSource, NormalizedRecord } from '../ingestion-source';
import { CordisClient } from './cordis.client';
import { CORDIS, CordisAggregator } from './cordis.parser';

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
 */
@Injectable()
export class CordisSource implements IngestionSource {
  readonly name = CORDIS;
  private readonly logger = new Logger(CordisSource.name);

  constructor(private readonly client: CordisClient) {}

  /** `days` is ignored — each programme is a full monthly snapshot. */
  async fetch(opts: FetchOptions): Promise<NormalizedRecord[]> {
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

    const records = aggregator.records();
    const grants = records.reduce((sum, r) => sum + (r.rounds?.length ?? 0), 0);
    const registers = records.filter((r) => (r.company.identifiers?.length ?? 0) > 1).length;
    this.logger.log(
      `CORDIS: ${records.length} firms, ${grants} grants, ${registers} with a VAT-derived register number`,
    );
    return records.slice(0, opts.limit);
  }
}
