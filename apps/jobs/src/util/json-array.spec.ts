import { describe, expect, it } from '@jest/globals';

import { createJsonArrayParser } from './json-array';

function parseInChunks(text: string, size: number): unknown[] {
  const out: unknown[] = [];
  const p = createJsonArrayParser((v) => out.push(v));
  for (let i = 0; i < text.length; i += size) p.write(text.slice(i, i + size));
  p.end();
  return out;
}

const SAMPLE = `[ {
  "organisasjonsnummer" : "923609016",
  "navn" : "EQUINOR ASA",
  "naeringskode1" : { "kode" : "06.100" },
  "tags" : [ "a]", "b\\"[{" ],
  "nested" : [ [1, 2], [3] ]
}, {
  "organisasjonsnummer" : "810034882",
  "navn" : "ESCAPED \\\\ BACKSLASH"
} ]`;

const EXPECTED = [
  {
    organisasjonsnummer: '923609016',
    navn: 'EQUINOR ASA',
    naeringskode1: { kode: '06.100' },
    tags: ['a]', 'b"[{'],
    nested: [[1, 2], [3]],
  },
  { organisasjonsnummer: '810034882', navn: 'ESCAPED \\ BACKSLASH' },
];

describe('createJsonArrayParser', () => {
  it('emits each top-level element', () => {
    expect(parseInChunks(SAMPLE, SAMPLE.length)).toEqual(EXPECTED);
  });

  it('tolerates a chunk boundary anywhere', () => {
    for (const size of [1, 2, 3, 7, 13, 64]) {
      expect(parseInChunks(SAMPLE, size)).toEqual(EXPECTED);
    }
  });

  it('handles nested arrays and scalars as elements', () => {
    expect(parseInChunks('[[1,[2]], 3, "x]", true, null, -1.5e2]', 2)).toEqual([[1, [2]], 3, 'x]', true, null, -150]);
  });

  it('reads NDJSON too', () => {
    expect(parseInChunks('{"a":1}\n{"a":2}\n{"a":3}', 4)).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
  });

  it('handles an empty array', () => {
    expect(parseInChunks('[ ]', 1)).toEqual([]);
  });

  it('counts the elements', () => {
    const p = createJsonArrayParser(() => undefined);
    p.write('[{"a":1},{"a":2}]');
    p.end();
    expect(p.count).toBe(2);
  });

  it('throws on input that ends inside an element', () => {
    const p = createJsonArrayParser(() => undefined);
    p.write('[{"a":1},{"a":');
    expect(() => p.end()).toThrow();
  });
});
