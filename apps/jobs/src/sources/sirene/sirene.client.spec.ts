import { describe, expect, it } from '@jest/globals';

import { assertFresh, missingColumns, stockDate } from './sirene.client';

const URL_OF = (stamp: string) =>
  `https://static.data.gouv.fr/resources/base-sirene-des-entreprises-et-de-leurs-etablissements-siren-siret/${stamp}/stock-stockunitelegale-csv.zip`;

describe('SIRENE client helpers', () => {
  it('dates a resolved stock URL', () => {
    expect(stockDate(URL_OF('20261201-074150'))?.toISOString().slice(0, 10)).toBe('2026-12-01');
    expect(stockDate('https://example.org/stock.zip')).toBeNull();
  });

  it('refuses a stock older than 45 days, and an undated one', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    expect(assertFresh(URL_OF('20261101-074150'), now).toISOString().slice(0, 10)).toBe('2026-11-01');
    expect(() => assertFresh(URL_OF('20261001-074150'), now)).toThrow(/days old/);
    expect(() => assertFresh('https://example.org/stock.zip', now)).toThrow(/cannot date/);
  });

  it('names the required columns a header lacks', () => {
    expect(missingColumns(['siren', 'siret'], ['siren', 'nicSiegeUniteLegale'])).toEqual(['nicSiegeUniteLegale']);
  });
});
