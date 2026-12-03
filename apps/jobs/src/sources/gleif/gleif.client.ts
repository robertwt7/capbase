import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { createCsvParser, type CsvRow } from '../../util/csv';
import { fetchTail, logRetries, parseCentralDirectory, streamZipMember } from '../../util/zip-range';
import { GLEIF_COLUMNS } from './gleif.parser';

const API = 'https://goldencopy.gleif.org/api/v2/golden-copies/publishes/lei2';

/** The tail holding the central directory (one member). */
const TAIL_BYTES = 65_536;

/** ~490 MB compressed over one connection. */
const STREAM_TIMEOUT_MS = 3_600_000;

/** The publish listing: `latest`, or one publish pinned as `YYYYMMDD-HHMM`. */
export function listingUrl(pin?: string): string {
  return `${API}/${pin || 'latest'}`;
}

export interface GleifPublish {
  publishDate: string;
  url: string;
  size: number;
  recordCount: number;
}

/** The full-file CSV entry of a publish listing, or a thrown error naming
 *  what is missing — a renamed field must fail the run, not read as empty. */
export function fullFileCsv(listing: unknown): GleifPublish {
  const data = (listing as { data?: Record<string, unknown> } | null)?.data;
  const csv = (data?.full_file as { csv?: Record<string, unknown> } | undefined)?.csv;
  const url = csv?.url;
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) {
    throw new Error('GLEIF listing has no data.full_file.csv.url');
  }
  return {
    publishDate: typeof data?.publish_date === 'string' ? data.publish_date : '',
    url,
    size: Number(csv?.size ?? 0),
    recordCount: Number(csv?.record_count ?? 0),
  };
}

/**
 * The GLEIF LEI-CDF golden copy: every LEI, one CSV in one zip (~490 MB, the
 * uncompressed size alone is Zip64, which `zip-range` does not need). Read by
 * HTTP range request and streamed; only the caller's kept rows survive.
 */
@Injectable()
export class GleifClient {
  private readonly logger = new Logger(GleifClient.name);
  private readonly userAgent: string;
  /** Pins one publish (`YYYYMMDD-HHMM`) for a reproducible run. */
  private readonly pinned?: string;

  constructor(config: ConfigService) {
    this.userAgent = config.get<string>('SEC_USER_AGENT') ?? 'capbase-ingest (contact@example.com)';
    this.pinned = config.get<string>('GLEIF_PUBLISH')?.trim() || undefined;
  }

  async streamRows(onRow: (row: CsvRow) => void): Promise<GleifPublish & { rows: number }> {
    const res = await fetch(listingUrl(this.pinned), {
      headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`GET ${listingUrl(this.pinned)} -> ${res.status}`);
    const publish = fullFileCsv(await res.json());
    this.logger.log(
      `GLEIF golden copy ${publish.publishDate}: ${publish.recordCount} LEIs, ${Math.round(publish.size / 1e6)} MB`,
    );

    const opts = {
      userAgent: this.userAgent,
      timeoutMs: STREAM_TIMEOUT_MS,
      onRetry: logRetries((m) => this.logger.warn(m), 'GLEIF'),
    };
    const tail = await fetchTail(publish.url, TAIL_BYTES, opts);
    if (!tail) throw new Error(`GLEIF: no archive at ${publish.url} (or range requests refused)`);
    const entry = parseCentralDirectory(tail).find((e) => e.name.toLowerCase().endsWith('.csv'));
    if (!entry) throw new Error(`GLEIF: ${publish.url} has no CSV member`);

    let rows = 0;
    // Recorded, not thrown: the parser runs inside the inflater's data events.
    let headerError: string | null = null;
    const parser = createCsvParser(
      (row) => {
        if (headerError) return;
        rows++;
        onRow(row);
        if (rows % 500_000 === 0) this.logger.log(`GLEIF: ${rows} rows scanned`);
      },
      {
        columns: GLEIF_COLUMNS,
        onHeader: (keys) => {
          const have = new Set(keys);
          const missing = GLEIF_COLUMNS.filter((c) => !have.has(c));
          if (missing.length) headerError = `missing column(s) ${missing.join(', ')}`;
        },
      },
    );
    const ok = await streamZipMember(publish.url, entry, opts, (text) => parser.write(text));
    if (!ok) throw new Error(`Failed to stream ${entry.name} from ${publish.url} after ${rows} rows`);
    parser.end();
    if (headerError) throw new Error(`GLEIF ${entry.name}: ${headerError}`);
    return { ...publish, rows };
  }
}
