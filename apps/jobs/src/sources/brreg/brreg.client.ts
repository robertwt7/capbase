import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { createJsonArrayParser } from '../../util/json-array';

export const BRREG_DOWNLOAD_URL = 'https://data.brreg.no/enhetsregisteret/api/enheter/lastned';
/** The v2 full-register download, gzip-compressed JSON (~211 MB, built nightly). */
const ACCEPT = 'application/vnd.brreg.enhetsregisteret.enhet.v2+gzip;charset=UTF-8';
/** ~211 MB over one connection, inflated to ~1.5 GB of JSON as it streams. */
const STREAM_TIMEOUT_MS = 3_600_000;

/**
 * Brønnøysund's Enhetsregisteret: every main unit in Norway as one gzipped,
 * pretty-printed JSON array (~1.2M units). Streamed through gunzip into the
 * array splitter — the text is never held — and handed to the caller one unit
 * at a time, chunk by chunk, so a consumer that awaits between chunks
 * (writing a batch to the database) applies backpressure to the download.
 */
@Injectable()
export class BrregClient {
  private readonly logger = new Logger(BrregClient.name);
  private readonly userAgent: string;

  constructor(config: ConfigService) {
    this.userAgent = config.get<string>('SEC_USER_AGENT') ?? 'capbase-ingest (contact@example.com)';
  }

  /** Every unit, in register order, a decoded chunk's worth at a time. Throws
   *  on a failed download or an empty register: a run that read nothing must
   *  not pass for one that found nothing to keep. */
  async *units(): AsyncGenerator<unknown[]> {
    const res = await fetch(BRREG_DOWNLOAD_URL, {
      headers: { Accept: ACCEPT, 'User-Agent': this.userAgent },
      signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
    });
    if (!res.ok || !res.body) throw new Error(`GET ${BRREG_DOWNLOAD_URL} -> ${res.status}`);
    this.logger.log(`Brønnøysund register built ${res.headers.get('last-modified') ?? '(no last-modified)'}`);

    let pending: unknown[] = [];
    const parser = createJsonArrayParser((v) => pending.push(v));
    const decoder = new TextDecoder('utf-8');
    for await (const chunk of res.body.pipeThrough(new DecompressionStream('gzip')) as unknown as AsyncIterable<Uint8Array>) {
      parser.write(decoder.decode(chunk, { stream: true }));
      if (pending.length) {
        const out = pending;
        pending = [];
        yield out;
      }
    }
    parser.write(decoder.decode());
    parser.end();
    if (pending.length) yield pending;
    if (parser.count === 0) throw new Error(`${BRREG_DOWNLOAD_URL}: the register had no units`);
    this.logger.log(`Brønnøysund: ${parser.count} units read`);
  }
}
