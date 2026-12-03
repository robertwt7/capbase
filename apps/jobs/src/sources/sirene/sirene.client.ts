import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { createCsvParser, type CsvRow } from '../../util/csv';
import { fetchTail, logRetries, parseCentralDirectory, streamZipMember } from '../../util/zip-range';

/** data.gouv.fr's stable resource URLs. Each answers 302 to a monthly
 *  `static.data.gouv.fr/…/<YYYYMMDD-HHMMSS>/…zip`: resolved on every run,
 *  never stored (the old files.data.gouv.fr URLs 404 since June 2026). */
export const UNITS_URL = 'https://www.data.gouv.fr/api/1/datasets/r/825f4199-cadd-486c-ac46-a65a8ea1a047';
export const ESTABLISHMENTS_URL = 'https://www.data.gouv.fr/api/1/datasets/r/0651fb76-bcf3-4f6a-a38d-bc04fa708576';

/** A stock older than this is refused (INSEE once republished a stale month). */
export const MAX_STOCK_AGE_DAYS = 45;

const TAIL_BYTES = 65_536;
/** 0.94 GB + 2.9 GB compressed, each over one connection. */
const STREAM_TIMEOUT_MS = 4 * 3_600_000;

/** The publication date a resolved stock URL carries (`…/20261201-074150/…`), or null. */
export function stockDate(url: string): Date | null {
  const m = /\/(\d{4})(\d{2})(\d{2})-\d{6}\//.exec(url);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
}

/** Throws when a stock is undated or older than `MAX_STOCK_AGE_DAYS`. */
export function assertFresh(url: string, now: Date = new Date()): Date {
  const date = stockDate(url);
  if (!date) throw new Error(`SIRENE: cannot date the stock at ${url}`);
  const ageDays = (now.getTime() - date.getTime()) / 86_400_000;
  if (ageDays > MAX_STOCK_AGE_DAYS) {
    throw new Error(`SIRENE: the stock at ${url} is ${Math.floor(ageDays)} days old (max ${MAX_STOCK_AGE_DAYS})`);
  }
  return date;
}

/** The required columns a header lacks. */
export function missingColumns(keys: string[], required: readonly string[]): string[] {
  const have = new Set(keys);
  return required.filter((c) => !have.has(c));
}

/**
 * INSEE's Sirene stock files on data.gouv.fr: the legal units (~28M rows,
 * 0.94 GB zipped) and the establishments (~40M rows, 2.9 GB zipped). Each is
 * one CSV member, read by HTTP range request straight from
 * static.data.gouv.fr and streamed; only the uncompressed size is Zip64, which
 * `zip-range` does not need. Headers are checked by name before any row.
 */
@Injectable()
export class SireneClient {
  private readonly logger = new Logger(SireneClient.name);
  private readonly userAgent: string;

  constructor(config: ConfigService) {
    this.userAgent = config.get<string>('SEC_USER_AGENT') ?? 'capbase-ingest (contact@example.com)';
  }

  /** The stock's current file, by following the stable URL's redirect once. */
  async resolve(stableUrl: string): Promise<string> {
    const res = await fetch(stableUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': this.userAgent },
      signal: AbortSignal.timeout(60_000),
    });
    await res.body?.cancel();
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) {
      throw new Error(`SIRENE: ${stableUrl} did not redirect to a stock file (${res.status})`);
    }
    return new URL(location, stableUrl).toString();
  }

  /** Stream every row of a stock's single CSV member (selected columns only). */
  async streamStock(
    stableUrl: string,
    required: readonly string[],
    optional: readonly string[],
    onRow: (row: CsvRow) => void,
  ): Promise<{ url: string; date: string; rows: number }> {
    const url = await this.resolve(stableUrl);
    const date = assertFresh(url).toISOString().slice(0, 10);
    const opts = {
      userAgent: this.userAgent,
      timeoutMs: STREAM_TIMEOUT_MS,
      onRetry: logRetries((m) => this.logger.warn(m), 'SIRENE'),
    };
    const tail = await fetchTail(url, TAIL_BYTES, opts);
    if (!tail) throw new Error(`SIRENE: no archive at ${url} (or range requests refused)`);
    const csvs = parseCentralDirectory(tail).filter((e) => e.name.toLowerCase().endsWith('.csv'));
    if (csvs.length !== 1) throw new Error(`SIRENE: ${url} has ${csvs.length} CSV members, expected 1`);
    const entry = csvs[0]!;

    let rows = 0;
    // Recorded, not thrown: the parser runs inside the inflater's data events.
    let headerError: string | null = null;
    const name = url.split('/').pop();
    const parser = createCsvParser(
      (row) => {
        if (headerError) return;
        rows++;
        onRow(row);
        if (rows % 2_000_000 === 0) this.logger.log(`SIRENE ${name}: ${rows} rows`);
      },
      {
        columns: [...required, ...optional],
        onHeader: (keys) => {
          const missing = missingColumns(keys, required);
          if (missing.length) headerError = `missing column(s) ${missing.join(', ')}`;
        },
      },
    );
    const ok = await streamZipMember(url, entry, opts, (text) => parser.write(text));
    if (!ok) throw new Error(`Failed to stream ${entry.name} from ${url} after ${rows} rows`);
    parser.end();
    if (headerError) throw new Error(`SIRENE ${entry.name}: ${headerError}`);
    if (rows === 0) throw new Error(`SIRENE ${entry.name}: no rows`);
    this.logger.log(`SIRENE ${name} (${date}): ${rows} rows`);
    return { url, date, rows };
  }
}
