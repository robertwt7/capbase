import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { FetchOptions, IngestionSource, NormalizedRecord, SourceBatch } from '../ingestion-source';
import { BrregClient } from './brreg.client';
import { BRREG, DEFAULT_MIN_EMPLOYEES, keepReason, toRecord, type BrregUnit } from './brreg.parser';

/** Records per batch: bounded memory, one batch written before the next is read. */
const BATCH = 500;

/**
 * Brønnøysund (Norway's Enhetsregisteret) — the register's size slice: AS and
 * ASA companies with at least `BRREG_MIN_EMPLOYEES` (default 20) registered
 * employees, not bankrupt or winding up, plus every organisation number we
 * already hold whatever its size (sole proprietorships excepted: people).
 *
 * Streams: the ~1.2M-unit download is filtered as it arrives and the kept
 * companies are written 500 at a time. Registered after COMPANIES_HOUSE (and
 * so after CORDIS and GLEIF), so their numbers are in `knownIdentifiers`.
 */
@Injectable()
export class BrregSource implements IngestionSource {
  readonly name = BRREG;
  readonly usesKnownIdentifiers = true;
  private readonly logger = new Logger(BrregSource.name);
  private readonly minEmployees: number;

  constructor(
    private readonly client: BrregClient,
    config: ConfigService,
  ) {
    const raw = Number(config.get<string>('BRREG_MIN_EMPLOYEES'));
    this.minEmployees = Number.isFinite(raw) && raw >= 5 ? raw : DEFAULT_MIN_EMPLOYEES;
  }

  /** Streaming only — `run()` never calls this when `stream` exists. */
  async fetch(): Promise<NormalizedRecord[]> {
    return [];
  }

  async *stream(opts: FetchOptions): AsyncIterable<SourceBatch> {
    const known = opts.knownIdentifiers?.get('BRREG') ?? new Set<string>();
    const kept = { known: 0, slice: 0 };
    let scanned = 0;
    let batch: NormalizedRecord[] = [];
    for await (const units of this.client.units()) {
      for (const unit of units) {
        scanned++;
        if (kept.known + kept.slice >= opts.limit) continue;
        const u = unit as BrregUnit;
        const reason = keepReason(u, known, this.minEmployees);
        if (!reason) continue;
        kept[reason]++;
        batch.push(toRecord(u, reason));
      }
      if (batch.length >= BATCH) {
        yield { records: batch };
        batch = [];
      }
      if (scanned % 200_000 < units.length) this.logger.log(`Brønnøysund: ${scanned} units scanned`);
    }
    if (batch.length) yield { records: batch };
    this.logger.log(
      `Brønnøysund: ${scanned} units scanned, kept ${kept.known + kept.slice} ` +
        `(${kept.known} already-held numbers of ${known.size}, ${kept.slice} AS/ASA with ≥ ${this.minEmployees} employees)`,
    );
  }
}
