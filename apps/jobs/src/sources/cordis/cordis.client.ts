import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { createCsvParser, type CsvRow } from '../../util/csv';
import {
  fetchTail,
  logRetries,
  parseCentralDirectory,
  streamZipMember,
  type ZipEntry,
  type ZipRangeOptions,
} from '../../util/zip-range';
import { CORDIS_PROGRAMMES, ORGANIZATION_HEADERS, PROJECT_HEADERS } from './cordis.parser';

/** The tail holding the central directory (nine members; a few KB would do). */
const TAIL_BYTES = 65_536;

/** ~15–27 MB compressed per member. */
const STREAM_TIMEOUT_MS = 900_000;

/** `cordis-<p>projects-csv.zip` — fixed names, refreshed monthly. */
export function programmeUrl(programme: string): string {
  return `https://cordis.europa.eu/data/cordis-${programme}projects-csv.zip`;
}

/** The programmes to read: `CORDIS_PROGRAMMES` env (comma list), else all three. */
export function programmesFrom(raw: string | undefined): string[] {
  const list = (raw ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  return list.length ? list : [...CORDIS_PROGRAMMES];
}

/** The member whose file name (any folder) is `name`, case-insensitive. */
export function memberNamed(entries: ZipEntry[], name: string): ZipEntry | undefined {
  const want = name.toLowerCase();
  return entries.find((e) => (e.name.split('/').pop() ?? '').toLowerCase() === want);
}

/** The required headers missing from a header row. */
export function missingHeaders(keys: string[], required: readonly string[]): string[] {
  const have = new Set(keys);
  return required.filter((h) => !have.has(h));
}

/**
 * CORDIS bulk data: one zip per framework programme (Horizon Europe, H2020,
 * FP7), each with `project.csv` and `organization.csv` (`;`-delimited, every
 * field quoted). Read by HTTP range request, like the Companies House product:
 * the central directory from the tail, then each member inflated as it
 * streams. Only the caller's aggregate survives.
 */
@Injectable()
export class CordisClient {
  private readonly logger = new Logger(CordisClient.name);
  private readonly userAgent: string;
  readonly programmes: string[];

  constructor(config: ConfigService) {
    this.userAgent = config.get<string>('SEC_USER_AGENT') ?? 'capbase-ingest (contact@example.com)';
    this.programmes = programmesFrom(config.get<string>('CORDIS_PROGRAMMES'));
  }

  /**
   * Stream one programme: every `project.csv` row, then every
   * `organization.csv` row. Throws when the archive, either member or a
   * required header is missing — a run that read nothing must not pass for one
   * that found nothing to keep.
   */
  async streamProgramme(
    programme: string,
    onProject: (row: CsvRow) => void,
    onOrganization: (row: CsvRow) => void,
  ): Promise<{ projects: number; organizations: number }> {
    const url = programmeUrl(programme);
    const opts: ZipRangeOptions = {
      userAgent: this.userAgent,
      timeoutMs: STREAM_TIMEOUT_MS,
      onRetry: logRetries((m) => this.logger.warn(m), `CORDIS ${url.split('/').pop()}`),
    };
    const tail = await fetchTail(url, TAIL_BYTES, opts);
    if (!tail) throw new Error(`CORDIS ${programme}: no archive at ${url} (or range requests refused)`);
    const entries = parseCentralDirectory(tail);
    const projects = memberNamed(entries, 'project.csv');
    const organizations = memberNamed(entries, 'organization.csv');
    if (!projects || !organizations) {
      throw new Error(`CORDIS ${programme}: ${url} lacks project.csv or organization.csv`);
    }

    const projectRows = await this.streamTable(url, projects, PROJECT_HEADERS, onProject, opts);
    const orgRows = await this.streamTable(url, organizations, ORGANIZATION_HEADERS, onOrganization, opts);
    return { projects: projectRows, organizations: orgRows };
  }

  private async streamTable(
    url: string,
    entry: ZipEntry,
    required: readonly string[],
    onRow: (row: CsvRow) => void,
    opts: ZipRangeOptions,
  ): Promise<number> {
    let rows = 0;
    // Recorded, not thrown: the parser runs inside the inflater's data events,
    // where a throw would escape the stream. Rows after a bad header are ignored.
    let headerError: string | null = null;
    const parser = createCsvParser(
      (row) => {
        if (headerError) return;
        rows++;
        onRow(row);
      },
      {
        delimiter: ';',
        // Only what the aggregator reads: titles and objectives (kilobytes of
        // free text per project) are never materialised.
        columns: required,
        onHeader: (keys) => {
          const missing = missingHeaders(keys, required);
          if (missing.length) headerError = `missing column(s) ${missing.join(', ')}`;
        },
      },
    );
    const ok = await streamZipMember(url, entry, opts, (text) => parser.write(text));
    if (!ok) throw new Error(`Failed to stream ${entry.name} from ${url} after ${rows} rows`);
    parser.end();
    if (headerError) throw new Error(`CORDIS ${entry.name} in ${url}: ${headerError}`);
    this.logger.log(`CORDIS ${url.split('/').pop()} ${entry.name}: ${rows} rows`);
    return rows;
  }
}
