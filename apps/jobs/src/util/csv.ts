// RFC 4180 CSV reading, shared by every source whose publisher ships a real CSV
// rather than a line-splittable table. Two entry points: `parseCsv` for a file
// small enough to hold as a string, and `createCsvParser` for one that is not.

export type CsvRow = Record<string, string>;

/**
 * Minimal RFC 4180 CSV reader.
 *
 * The SEC roster files need a real parser, not a line split: money columns
 * contain commas ("484,007,760.00") and two header cells contain embedded
 * newlines ("Total number of offices\n other than your Principal Office…"),
 * which would silently shift every subsequent column.
 */
export function parseCsv(text: string): CsvRow[] {
  const out: CsvRow[] = [];
  const parser = createCsvParser((row) => out.push(row));
  parser.write(text);
  parser.end();
  return out;
}

export interface CsvParserOptions {
  /** Field separator; one character. Default `,` (CORDIS ships `;`). */
  delimiter?: string;
  /** Materialise only these columns on each row (by header name). For a wide
   *  file (GLEIF's 338 columns) building every key of every row is most of the
   *  parse cost. Absent: every column. */
  columns?: readonly string[];
  /** Called once with the trimmed header row, before any data row. Throw to
   *  refuse a file whose layout changed — a missing column must fail loudly,
   *  not read as blank on every row. */
  onHeader?: (keys: string[]) => void;
}

export interface CsvParser {
  /** Feed a chunk. Boundaries may fall anywhere, including mid-field,
   *  mid-quote and between the CR and LF of a CRLF. */
  write(chunk: string): void;
  /** Flush the final record (a file need not end with a newline). */
  end(): void;
}

/**
 * Feed-and-emit RFC 4180 parser for files too large to hold as a string.
 *
 * The SBIR award file is ~91 MB and 55 of its records span more than one
 * physical line, so neither a line split nor a full buffer is an option — the
 * worker's memory limit is 1536m and the row objects alone would not fit.
 * Aggregating as rows arrive keeps peak memory in the low hundreds of MB.
 */
export function createCsvParser(
  onRow: (row: CsvRow) => void,
  { delimiter = ',', columns, onHeader }: CsvParserOptions = {},
): CsvParser {
  if (delimiter.length !== 1 || delimiter === '"' || delimiter === '\n' || delimiter === '\r') {
    throw new Error(`Unsupported CSV delimiter ${JSON.stringify(delimiter)}`);
  }
  let keys: string[] | null = null;
  /** [index, key] for the columns a row materialises. */
  let picked: [number, string][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  /** True when the previous chunk ended on a `"` inside a quoted field: it is
   *  either the closing quote or the first half of an escaped `""`, and only
   *  the next character says which. */
  let pendingQuote = false;
  /** True when the previous chunk ended on a CR, whose LF may open the next. */
  let pendingCr = false;
  let started = false;
  /** Nothing of the current field read yet: only here does a `"` open a
   *  quoted field. Anywhere else an unquoted `"` is a literal character — the
   *  lenient reading Python's csv module takes. Without it one under-escaped
   *  quote in free text (CORDIS's FP7 project objectives) flips the parity of
   *  every quote after it, and the rest of the file reads as one field. */
  let atFieldStart = true;

  const endField = (): void => {
    row.push(field);
    field = '';
    atFieldStart = true;
  };

  const endRow = (): void => {
    endField();
    // Ignore blank lines between records.
    if (row.length > 1 || row[0] !== '') {
      if (keys === null) {
        keys = row.map((h) => h.trim());
        onHeader?.(keys);
        const wanted = columns ? new Set(columns) : null;
        picked = [...keys.entries()].filter(([, k]) => !wanted || wanted.has(k));
      } else {
        const out: CsvRow = {};
        for (const [i, key] of picked) out[key] = (row[i] ?? '').trim();
        onRow(out);
      }
    }
    row = [];
  };

  const feed = (src: string): void => {
    for (let i = 0; i < src.length; i++) {
      const ch = src[i]!;

      if (pendingQuote) {
        pendingQuote = false;
        if (ch === '"') {
          field += '"';
          continue;
        }
        quoted = false;
        // Fall through: this character is outside the quotes.
      }

      if (pendingCr) {
        pendingCr = false;
        // A CRLF is one break; the CR already ended the row.
        if (ch === '\n') continue;
      }

      if (quoted) {
        if (ch === '"') pendingQuote = true;
        else field += ch;
        continue;
      }

      if (ch === '"' && atFieldStart) {
        quoted = true;
        atFieldStart = false;
      } else if (ch === delimiter) endField();
      else if (ch === '\n') endRow();
      else if (ch === '\r') {
        endRow();
        pendingCr = true;
      } else {
        field += ch;
        atFieldStart = false;
      }
    }
  };

  return {
    write(chunk: string): void {
      if (!chunk) return;
      // Strip a UTF-8 BOM if one slipped through, once, on the first chunk.
      feed(!started && chunk.charCodeAt(0) === 0xfeff ? chunk.slice(1) : chunk);
      started = true;
    },
    end(): void {
      // A trailing `"` closes its field; nothing follows it to disambiguate.
      pendingQuote = false;
      quoted = false;
      endRow();
    },
  };
}
