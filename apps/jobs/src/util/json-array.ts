/**
 * Streaming reader for a huge top-level JSON array (or NDJSON): fed text chunks,
 * emits each complete element through `JSON.parse`. Brønnøysund's full
 * register is one pretty-printed array of ~1.2M units (~1.5 GB of text), far
 * past Node's string cap, so it can never be parsed whole.
 *
 * A depth counter over `{`/`[` with string and escape state, so brackets and
 * quotes inside strings never count; an element's text is sliced out of the
 * chunks (never built a character at a time). Chunk boundaries may fall
 * anywhere. No dependency.
 */
export interface JsonArrayParser {
  write(chunk: string): void;
  /** Flush a trailing element (NDJSON need not end with a newline). */
  end(): void;
  /** Elements emitted so far. */
  readonly count: number;
}

const WS = new Set([' ', '\t', '\n', '\r']);

export function createJsonArrayParser(onElement: (value: unknown) => void): JsonArrayParser {
  /** `start`: before the first token; `array`: inside a top-level array;
   *  `ndjson`: newline-separated values; `end`: past the array's `]`. */
  let mode: 'start' | 'array' | 'ndjson' | 'end' = 'start';
  let collecting = false;
  /** Bracket depth inside the current element (0 for a scalar). */
  let depth = 0;
  let inString = false;
  let escape = false;
  let parts: string[] = [];
  let count = 0;

  const emit = (text: string): void => {
    parts.push(text);
    const json = parts.join('');
    parts = [];
    collecting = false;
    count++;
    onElement(JSON.parse(json));
  };

  const feed = (src: string): void => {
    let start = collecting ? 0 : -1;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i]!;
      if (collecting) {
        if (inString) {
          if (escape) escape = false;
          else if (ch === '\\') escape = true;
          else if (ch === '"') {
            inString = false;
            // A scalar string element ends at its closing quote.
            if (depth === 0) emit(src.slice(start, i + 1));
          }
          continue;
        }
        if (ch === '"') {
          inString = true;
        } else if (ch === '{' || ch === '[') {
          depth++;
        } else if (ch === '}' || ch === ']') {
          if (depth === 0) {
            // A scalar ended by the array's closing bracket.
            emit(src.slice(start, i));
            mode = 'end';
            continue;
          }
          depth--;
          if (depth === 0) emit(src.slice(start, i + 1));
        } else if (depth === 0 && (ch === ',' || WS.has(ch))) {
          // A number / true / false / null ends at a separator.
          emit(src.slice(start, i));
        }
        continue;
      }

      if (WS.has(ch) || ch === ',') continue;
      if (mode === 'end') continue;
      if (mode === 'start') {
        if (ch === '[') {
          mode = 'array';
          continue;
        }
        mode = 'ndjson';
      }
      if (mode === 'array' && ch === ']') {
        mode = 'end';
        continue;
      }
      // An element opens here.
      collecting = true;
      start = i;
      depth = ch === '{' || ch === '[' ? 1 : 0;
      inString = ch === '"';
      escape = false;
    }
    if (collecting) parts.push(src.slice(start));
  };

  return {
    write(chunk: string): void {
      if (chunk) feed(chunk);
    },
    end(): void {
      if (collecting && depth === 0 && !inString && parts.length) emit('');
      else if (collecting) throw new Error('JSON input ended inside an element');
    },
    get count() {
      return count;
    },
  };
}
