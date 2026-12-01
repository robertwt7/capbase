import { Injectable, Logger } from '@nestjs/common';

import type { FetchOptions, IngestionSource, NormalizedRecord } from '../ingestion-source';
import { GleifClient } from './gleif.client';
import { GLEIF, emptyGleifStats, keepGleifRow } from './gleif.parser';

/**
 * GLEIF — the LEI golden copy as an identifier crosswalk. Match-only: it never
 * creates a company. A row is kept when its LEI, or the register number its
 * Registration Authority states (Companies House, SIRENE/RCS, Brønnøysund), is
 * already on a company we hold; the record then attaches the missing
 * identifier and fills blanks (legal name, country, founding year). An LEI on
 * one row and a register number on another is a conflict: held, and an
 * `identifier` merge candidate recorded for review.
 *
 * Runs after CORDIS (it sees the VAT-derived numbers) and before the registers
 * (they see the numbers it attaches). The registers' own new rows reach it on
 * its next run.
 */
@Injectable()
export class GleifSource implements IngestionSource {
  readonly name = GLEIF;
  readonly usesKnownIdentifiers = true;
  private readonly logger = new Logger(GleifSource.name);

  constructor(private readonly client: GleifClient) {}

  /** `days` is ignored — a full golden copy, published three times a day. */
  async fetch(opts: FetchOptions): Promise<NormalizedRecord[]> {
    const known = opts.knownIdentifiers ?? new Map();
    const stats = emptyGleifStats();
    const out: NormalizedRecord[] = [];
    const publish = await this.client.streamRows((row) => {
      if (out.length >= opts.limit) return;
      const record = keepGleifRow(row, known, stats);
      if (record) out.push(record);
    });
    this.logger.log(
      `GLEIF ${publish.publishDate}: ${JSON.stringify({
        scanned: stats.scanned,
        kept: { byLei: stats.keptByLei, byRegister: stats.keptByRegister },
        dropped: stats.dropped,
      })}`,
    );
    return out;
  }
}
