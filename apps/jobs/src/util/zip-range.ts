// Reading one member out of a remote ZIP without downloading the archive.
//
// The Form ADV Part 1 archives are 700 MB and 429 MB, and we need four members
// totalling ~180 MB compressed. A ZIP's central directory sits at the end, so
// one range request for the tail yields every member's offset and compressed
// size; a second range request for that extent, piped through inflateRaw, is
// the member. `fflate`'s unzipSync cannot do this — it buffers the whole
// archive, and one member alone is 396 MB uncompressed, past Node's string cap.

import { createInflateRaw } from 'node:zlib';

/** One member of a ZIP, as described by its central-directory entry. */
export interface ZipEntry {
  name: string;
  /** Byte offset of the member's LOCAL file header within the archive. */
  offset: number;
  compressedSize: number;
  uncompressedSize: number;
  /** 0 = stored, 8 = deflate. Anything else we cannot inflate. */
  method: number;
}

/** Central-directory file header signature, `PK\x01\x02`. */
const CD_SIGNATURE = 0x02014b50;
/** Fixed part of a central-directory header, before the name/extra/comment. */
const CD_FIXED_LEN = 46;
/** Fixed part of a local file header, before the name and extra fields. */
const LOCAL_FIXED_LEN = 30;

/**
 * Parse every central-directory entry found in `tail`.
 *
 * `tail` is the last N bytes of the archive, so it may begin mid-record; the
 * scan simply skips anything that is not a well-formed header. Zip64 archives
 * store the real sizes in an extra field — a member whose size reads as
 * 0xFFFFFFFF is reported as-is and the caller must reject it rather than
 * range-fetch 4 GB.
 */
export function parseCentralDirectory(tail: Uint8Array): ZipEntry[] {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const out: ZipEntry[] = [];

  for (let i = 0; i + CD_FIXED_LEN <= tail.length; i++) {
    if (view.getUint32(i, true) !== CD_SIGNATURE) continue;

    const method = view.getUint16(i + 10, true);
    const compressedSize = view.getUint32(i + 20, true);
    const uncompressedSize = view.getUint32(i + 24, true);
    const nameLen = view.getUint16(i + 28, true);
    const extraLen = view.getUint16(i + 30, true);
    const commentLen = view.getUint16(i + 32, true);
    const offset = view.getUint32(i + 42, true);

    const nameStart = i + CD_FIXED_LEN;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > tail.length) continue;

    // ZIP file names are UTF-8 when bit 11 of the flags is set, CP437 otherwise;
    // the members we read are ASCII either way, and a decode error must not
    // abort the scan.
    const name = new TextDecoder('utf-8', { fatal: false }).decode(tail.subarray(nameStart, nameEnd));
    out.push({ name, offset, compressedSize, uncompressedSize, method });

    // Jump past this record; -1 because the loop increments.
    i = nameEnd + extraLen + commentLen - 1;
  }

  return out;
}

/** Sentinel the ZIP format uses for "the real value is in a Zip64 extra field". */
const ZIP64_SENTINEL = 0xffffffff;

export interface ZipRangeOptions {
  userAgent: string;
  /** Text encoding of the member. The SEC's ADV files are latin-1, not UTF-8. */
  encoding?: string;
  /** Called before each request, so a caller can apply its own rate limit. */
  throttle?: () => Promise<void>;
  /** Per request: a member download that outlives it resumes in a new one. */
  timeoutMs?: number;
  /** Retries after a request that failed having read nothing (a stall),
   *  counted in a row: a request that read something resets the count, and the
   *  download resumes from there however often it drops. */
  maxRetries?: number;
  /** Wait before a retry, multiplied by the stalls in a row. */
  retryDelayMs?: number;
  /** Told about every retry, so a caller can log a slow download. */
  onRetry?: (info: ZipRetry) => void;
}

/** One resumed member download, as reported to `ZipRangeOptions.onRetry`. */
export interface ZipRetry {
  /** Requests in a row that failed having read nothing, this one included;
   *  0 when this one read something before it failed. */
  stalls: number;
  /** Compressed bytes of the member already read. */
  read: number;
  /** The member's compressed size. */
  size: number;
  reason: string;
}

const DEFAULT_TIMEOUT_MS = 600_000; // these members are 60–95 MB compressed
const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_RETRY_DELAY_MS = 5_000;
/** Hard stop on requests per member, progress or not. */
const MAX_REQUESTS = 500;

/**
 * Stream one ZIP member, decoded to text, in chunks.
 *
 * A dropped or timed-out connection resumes with a range request from the
 * last byte read, into the same inflater, so the caller sees one continuous
 * stream. A resumed request carries `If-Range` with the first response's
 * validator: an archive republished mid-download answers 200, and bytes of
 * two different files are never spliced. With no validator to send, the
 * download is not resumed.
 *
 * Returns false when the server ignores `Range` (a 200 where a 206 was asked
 * for means the body is the whole 700 MB archive, not the member) — before
 * any data is delivered — and, after partial data, when the download could
 * not be completed. Also false, without a request, for a Zip64-sized member
 * or one that is not deflate/stored.
 */
export async function streamZipMember(
  url: string,
  entry: ZipEntry,
  opts: ZipRangeOptions,
  onChunk: (text: string) => void,
): Promise<boolean> {
  if (entry.compressedSize === ZIP64_SENTINEL || entry.offset === ZIP64_SENTINEL) {
    return false;
  }
  if (entry.method !== 0 && entry.method !== 8) return false;

  // The local header repeats the name and may carry different extra fields, so
  // its true length is only known from the bytes themselves. Over-fetch by a
  // generous margin and skip the header once it has arrived.
  const HEADER_SLACK = 4096;
  const start = entry.offset;
  const end = entry.offset + HEADER_SLACK + entry.compressedSize - 1;
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

  const decoder = new TextDecoder(opts.encoding ?? 'utf-8');
  const inflate = entry.method === 8 ? createInflateRaw() : null;
  let failed = false;

  if (inflate) {
    inflate.on('data', (buf: Buffer) => onChunk(decoder.decode(buf, { stream: true })));
    inflate.on('error', () => {
      failed = true;
    });
  }

  const finished = inflate
    ? new Promise<void>((resolve) => {
        inflate.on('end', () => resolve());
        inflate.on('close', () => resolve());
        inflate.on('error', () => resolve());
      })
    : Promise.resolve();

  // Header bytes to discard before the compressed payload begins.
  let pending: Uint8Array | null = new Uint8Array(0);
  let skip = -1;
  let written = 0;

  /** Feed compressed bytes to the inflater, honouring backpressure: these
   *  members are up to 95 MB compressed, and writing faster than zlib drains
   *  would let its internal buffer grow without bound. */
  const push = async (bytes: Uint8Array): Promise<void> => {
    if (bytes.length === 0) return;
    if (written >= entry.compressedSize) return;
    const room = entry.compressedSize - written;
    const slice = bytes.length > room ? bytes.subarray(0, room) : bytes;
    written += slice.length;
    if (!inflate) {
      onChunk(decoder.decode(slice, { stream: true }));
      return;
    }
    if (!inflate.write(Buffer.from(slice))) {
      // 'error'/'close' as well as 'drain': a stream that dies mid-write never
      // drains, and waiting on 'drain' alone would hang the read forever.
      await new Promise<void>((resolve) => {
        const done = (): void => {
          inflate.off('drain', done);
          inflate.off('error', done);
          inflate.off('close', done);
          resolve();
        };
        inflate.once('drain', done);
        inflate.once('error', done);
        inflate.once('close', done);
      });
    }
  };

  /** Raw bytes of the range, local header included. Kept across requests, so
   *  a header split by a dropped connection is completed by the next one. */
  const take = async (chunk: Uint8Array): Promise<void> => {
    if (skip >= 0) {
      await push(chunk);
      return;
    }
    // Accumulate until the local header's name/extra lengths are readable.
    const merged = concat(pending ?? new Uint8Array(0), chunk);
    if (merged.length < LOCAL_FIXED_LEN) {
      pending = merged;
      return;
    }
    const view = new DataView(merged.buffer, merged.byteOffset, merged.byteLength);
    const headerLen = LOCAL_FIXED_LEN + view.getUint16(26, true) + view.getUint16(28, true);
    if (merged.length < headerLen) {
      pending = merged;
      return;
    }
    skip = headerLen;
    pending = null;
    await push(merged.subarray(skip));
  };

  let read = 0; // bytes of the range consumed, from `start`
  let validator: string | null = null;
  let stalls = 0;
  let requests = 0;
  let complete = false;

  while (!complete && !failed && requests < MAX_REQUESTS) {
    const resuming = requests > 0;
    // Without a validator, only a download that has read nothing may retry:
    // there is nothing yet to splice onto.
    if (resuming && (stalls > maxRetries || (read > 0 && !validator))) break;
    if (resuming) await sleep(retryDelayMs * Math.max(1, stalls));
    requests++;
    const readBefore = read;
    const from = start + read;

    await opts.throttle?.();
    let res: Response;
    try {
      res = await fetch(url, {
        headers: {
          'User-Agent': opts.userAgent,
          Accept: '*/*',
          Range: `bytes=${from}-${end}`,
          ...(resuming && validator ? { 'If-Range': validator } : {}),
        },
        signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch (err) {
      stalls++;
      opts.onRetry?.({ stalls, read: written, size: entry.compressedSize, reason: reasonOf(err) });
      continue;
    }

    // 206 is the only acceptable answer: a 200 means the range was ignored and
    // the body is the entire archive — or, to an If-Range, that the archive
    // changed since the first request. Neither may be read as data.
    if (res.status !== 206 || !res.body) break;
    if (resuming && contentRangeStart(res) !== from) break;
    if (!resuming) validator = validatorOf(res);

    let reason = 'connection closed early';
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        if (failed) break;
        read += chunk.length;
        await take(chunk);
        if (written >= entry.compressedSize) break;
      }
    } catch (err) {
      reason = reasonOf(err);
    }
    if (failed) break;
    if (written >= entry.compressedSize) {
      complete = true;
      break;
    }
    stalls = read > readBefore ? 0 : stalls + 1;
    opts.onRetry?.({ stalls, read: written, size: entry.compressedSize, reason });
  }

  if (inflate) {
    inflate.end();
    await finished;
  }
  onChunk(decoder.decode());
  return complete && !failed && written > 0;
}

/** A strong validator for `If-Range`: a weak ETag may not be sent there. */
function validatorOf(res: Response): string | null {
  const etag = res.headers.get('etag');
  if (etag && !etag.startsWith('W/')) return etag;
  return res.headers.get('last-modified');
}

/** An `onRetry` that logs each resumed download, e.g. "CORDIS fp7.zip
 *  organization.csv: connection lost at 12.3 of 31.0 MB (terminated), resuming". */
export function logRetries(log: (message: string) => void, label: string): (retry: ZipRetry) => void {
  const mb = (bytes: number): string => (bytes / 1_048_576).toFixed(1);
  return ({ stalls, read, size, reason }) => {
    const tries = stalls > 0 ? `, ${stalls} stalled ${stalls === 1 ? 'try' : 'tries'} in a row` : '';
    log(`${label}: connection lost at ${mb(read)} of ${mb(size)} MB (${reason}${tries}), resuming`);
  };
}

/** The first byte of a 206 response, or null when the header is unreadable. */
function contentRangeStart(res: Response): number | null {
  const match = /^bytes (\d+)-/.exec(res.headers.get('content-range') ?? '');
  return match ? Number(match[1]) : null;
}

function reasonOf(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    return cause instanceof Error ? `${err.message} (${cause.message})` : err.message;
  }
  return String(err);
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Fetch the last `length` bytes of `url`, for the central directory. */
export async function fetchTail(
  url: string,
  length: number,
  opts: ZipRangeOptions,
): Promise<Uint8Array | null> {
  await opts.throttle?.();
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': opts.userAgent,
        Accept: '*/*',
        Range: `bytes=-${length}`,
      },
      signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    if (res.status !== 206) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}
