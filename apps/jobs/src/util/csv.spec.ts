import { describe, it, expect } from '@jest/globals';

import { createCsvParser, parseCsv, type CsvRow } from './csv';

/** Feed `text` to the streaming parser in chunks of exactly `size` characters,
 *  so a boundary lands wherever the caller wants one. */
function streamInChunks(text: string, size: number): CsvRow[] {
  const rows: CsvRow[] = [];
  const parser = createCsvParser((row) => rows.push(row));
  for (let i = 0; i < text.length; i += size) parser.write(text.slice(i, i + size));
  parser.end();
  return rows;
}

const SAMPLE =
  'Company,"Award Title","Award Amount"\r\n' +
  '"Verinomics, Inc.","Developing a\nsterile platform",664827.0000\r\n' +
  '"AERODYNE RESEARCH INC","He said ""no"" twice",608556.0000\r\n';

const EXPECTED: CsvRow[] = [
  {
    Company: 'Verinomics, Inc.',
    'Award Title': 'Developing a\nsterile platform',
    'Award Amount': '664827.0000',
  },
  {
    Company: 'AERODYNE RESEARCH INC',
    'Award Title': 'He said "no" twice',
    'Award Amount': '608556.0000',
  },
];

describe('createCsvParser', () => {
  it('emits the same rows whatever the chunk boundaries are', () => {
    // Every size from 1 puts a boundary mid-field, mid-quote, between an
    // escaped `""` pair, and between the CR and LF of a CRLF at some point.
    for (let size = 1; size <= SAMPLE.length; size++) {
      expect(streamInChunks(SAMPLE, size)).toEqual(EXPECTED);
    }
  });

  it('keeps a record that spans several physical lines intact', () => {
    // 55 records in the SBIR award file do this, which is why a line split is
    // wrong for that file.
    const rows = streamInChunks(SAMPLE, 7);
    expect(rows[0]!['Award Title']).toContain('\n');
    expect(rows).toHaveLength(2);
  });

  it('flushes a final record with no trailing newline', () => {
    const rows = streamInChunks('a,b\n1,2', 3);
    expect(rows).toEqual([{ a: '1', b: '2' }]);
  });

  it('closes a quoted field that runs to end of file', () => {
    const rows = streamInChunks('a,b\n1,"unterminated', 4);
    expect(rows).toEqual([{ a: '1', b: 'unterminated' }]);
  });

  it('ignores blank lines between records', () => {
    expect(streamInChunks('a,b\r\n1,2\r\n\r\n3,4\r\n', 5)).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '4' },
    ]);
  });

  it('emits nothing for a header-only file', () => {
    expect(streamInChunks('a,b\n', 2)).toEqual([]);
    expect(streamInChunks('', 2)).toEqual([]);
  });

  it('strips a UTF-8 BOM from the first chunk only', () => {
    expect(streamInChunks('﻿a,b\n1,2\n', 1)).toEqual([{ a: '1', b: '2' }]);
  });
});

describe('parseCsv', () => {
  it('is the buffered form of the same parser', () => {
    expect(parseCsv(SAMPLE)).toEqual(EXPECTED);
  });
});

describe('createCsvParser options', () => {
  it('reads a `;`-delimited file, with a quoted `;` inside a field', () => {
    const rows: CsvRow[] = [];
    const parser = createCsvParser((row) => rows.push(row), { delimiter: ';' });
    parser.write('"projectID";"name";"ecContribution"\n"101";"Acme; Sons SAS";"1000.5"\n"102";"B, C";""\n');
    parser.end();
    expect(rows).toEqual([
      { projectID: '101', name: 'Acme; Sons SAS', ecContribution: '1000.5' },
      { projectID: '102', name: 'B, C', ecContribution: '' },
    ]);
  });

  it('keeps `;` across chunk boundaries too', () => {
    const text = '"a";"b"\n"1;2";"3"\n';
    for (const size of [1, 2, 3, 5]) {
      const rows: CsvRow[] = [];
      const parser = createCsvParser((row) => rows.push(row), { delimiter: ';' });
      for (let i = 0; i < text.length; i += size) parser.write(text.slice(i, i + size));
      parser.end();
      expect(rows).toEqual([{ a: '1;2', b: '3' }]);
    }
  });

  it('materialises only the requested columns', () => {
    const rows: CsvRow[] = [];
    const parser = createCsvParser((row) => rows.push(row), { columns: ['a', 'c'] });
    parser.write('a,b,c\n1,2,3\n');
    parser.end();
    expect(rows).toEqual([{ a: '1', c: '3' }]);
  });

  it('hands the header to onHeader before any row, which may refuse the file', () => {
    const seen: string[][] = [];
    const parser = createCsvParser(() => undefined, { onHeader: (k) => seen.push(k) });
    parser.write(' a ,b\n1,2\n');
    parser.end();
    expect(seen).toEqual([['a', 'b']]);

    const refusing = createCsvParser(() => undefined, {
      onHeader: () => {
        throw new Error('missing column');
      },
    });
    expect(() => refusing.write('a,b\n')).toThrow('missing column');
  });

  it('reads an under-escaped quote as a literal, so the next field still parses', () => {
    // `"5" display"` has one stray quote too many; a parser that reopens quoting
    // on it would read every later delimiter and newline as field content.
    const rows: CsvRow[] = [];
    const parser = createCsvParser((row) => rows.push(row), { delimiter: ';' });
    parser.write('"id";"title";"start"\n"1";"A "5" display" panel";"2010-01-01"\n"2";"Plain";"2011-02-02"\n');
    parser.end();
    expect(rows).toEqual([
      // What Python's csv reads too: the closing quote ends quoting, the rest is literal.
      { id: '1', title: 'A 5" display" panel"', start: '2010-01-01' },
      { id: '2', title: 'Plain', start: '2011-02-02' },
    ]);
  });

  it('keeps a mid-field quote in an unquoted field literal', () => {
    expect(parseCsv('a,b\nsay "hi",2\n')).toEqual([{ a: 'say "hi"', b: '2' }]);
  });

  it('rejects an unusable delimiter', () => {
    expect(() => createCsvParser(() => undefined, { delimiter: '"' })).toThrow();
    expect(() => createCsvParser(() => undefined, { delimiter: ';;' })).toThrow();
  });
});
