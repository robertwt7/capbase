import { describe, expect, it } from '@jest/globals';

import { fullFileCsv, listingUrl } from './gleif.client';

describe('GLEIF client helpers', () => {
  it('lists the latest publish, or a pinned one', () => {
    expect(listingUrl()).toBe('https://goldencopy.gleif.org/api/v2/golden-copies/publishes/lei2/latest');
    expect(listingUrl('20261201-0800')).toBe(
      'https://goldencopy.gleif.org/api/v2/golden-copies/publishes/lei2/20261201-0800',
    );
  });

  it('reads the full-file CSV entry', () => {
    expect(
      fullFileCsv({
        data: {
          publish_date: '2026-12-01 08:00:00',
          full_file: { csv: { url: 'https://goldencopy.gleif.org/x.csv.zip', size: 512766200, record_count: 3512566 } },
        },
      }),
    ).toEqual({
      publishDate: '2026-12-01 08:00:00',
      url: 'https://goldencopy.gleif.org/x.csv.zip',
      size: 512766200,
      recordCount: 3512566,
    });
  });

  it('fails loudly when the listing has no CSV url', () => {
    expect(() => fullFileCsv({ data: { full_file: {} } })).toThrow('data.full_file.csv.url');
    expect(() => fullFileCsv(null)).toThrow();
  });
});
