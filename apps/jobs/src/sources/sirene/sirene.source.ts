import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { FetchOptions, IngestionSource, NormalizedRecord, SourceBatch } from '../ingestion-source';
import { ESTABLISHMENTS_URL, SireneClient, UNITS_URL } from './sirene.client';
import {
  DEFAULT_MIN_TRANCHE,
  ESTABLISHMENT_COLUMNS,
  NAF25_COLUMN,
  SIRENE,
  UNIT_COLUMNS,
  headOfficeCommune,
  keepUnit,
  toRecord,
  type SireneDrops,
  type SireneUnit,
} from './sirene.parser';

/** Records per batch: bounded memory, one batch written before the next. */
const BATCH = 500;

/**
 * SIRENE — France's register of legal units (INSEE), as a size slice: active
 * sociétés commerciales with at least `SIRENE_MIN_TRANCHE` staff (default `21`,
 * 50+) and an open diffusion status, plus every SIREN we already hold
 * whatever its state. Sole traders are people and are never read.
 *
 * Two passes over two files: the legal units (kept in a compact map), then the
 * establishments, to read each kept unit's head-office town; then the records
 * are written 500 at a time. Each monthly run is a full re-read, as the
 * Licence Ouverte asks (reusers must honour the latest diffusion status).
 */
@Injectable()
export class SireneSource implements IngestionSource {
  readonly name = SIRENE;
  readonly usesKnownIdentifiers = true;
  private readonly logger = new Logger(SireneSource.name);
  private readonly minTranche: string;

  constructor(
    private readonly client: SireneClient,
    config: ConfigService,
  ) {
    const raw = (config.get<string>('SIRENE_MIN_TRANCHE') ?? '').trim();
    this.minTranche = /^\d{2}$/.test(raw) ? raw : DEFAULT_MIN_TRANCHE;
  }

  /** Streaming only — `run()` never calls this when `stream` exists. */
  async fetch(): Promise<NormalizedRecord[]> {
    return [];
  }

  async *stream(opts: FetchOptions): AsyncIterable<SourceBatch> {
    const known = opts.knownIdentifiers?.get('SIREN') ?? new Set<string>();
    const drops: SireneDrops = { soleTrader: 0, purged: 0, noName: 0 };
    const kept = new Map<string, SireneUnit>();
    const bySiret = new Map<string, SireneUnit>();
    const reasons = { known: 0, slice: 0 };

    const units = await this.client.streamStock(UNITS_URL, UNIT_COLUMNS, [NAF25_COLUMN], (row) => {
      if (kept.size >= opts.limit) return;
      const unit = keepUnit(row, known, drops, this.minTranche);
      if (!unit) return;
      kept.set(unit.siren, unit);
      if (unit.siret) bySiret.set(unit.siret, unit);
      reasons[unit.reason]++;
    });
    this.logger.log(
      `SIRENE units ${units.date}: ${units.rows} scanned, kept ${kept.size} ` +
        `(${reasons.known} already-held SIRENs of ${known.size}, ${reasons.slice} by size ≥ tranche ${this.minTranche}; ` +
        `dropped ${drops.soleTrader} sole traders, ${drops.purged} purged, ${drops.noName} unnamed)`,
    );

    let communes = 0;
    const establishments = await this.client.streamStock(ESTABLISHMENTS_URL, ESTABLISHMENT_COLUMNS, [], (row) => {
      if ((row.etablissementSiege ?? '') !== 'true') return;
      const unit = bySiret.get((row.siret ?? '').trim());
      if (!unit) return;
      const commune = headOfficeCommune(row, unit);
      if (commune) {
        unit.commune = commune;
        communes++;
      }
    });
    bySiret.clear();
    this.logger.log(
      `SIRENE establishments ${establishments.date}: ${establishments.rows} scanned, ${communes} head-office towns read`,
    );

    let batch: NormalizedRecord[] = [];
    for (const [siren, unit] of kept) {
      batch.push(toRecord(unit));
      kept.delete(siren);
      if (batch.length >= BATCH) {
        yield { records: batch };
        batch = [];
      }
    }
    if (batch.length) yield { records: batch };
  }
}
