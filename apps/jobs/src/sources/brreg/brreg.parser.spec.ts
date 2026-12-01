import { describe, expect, it } from '@jest/globals';

import { keepReason, toRecord, type BrregUnit } from './brreg.parser';

const unit = (over: Partial<BrregUnit> = {}): BrregUnit => ({
  organisasjonsnummer: '810034882',
  navn: 'SANDNES ELEKTRISKE AS',
  organisasjonsform: { kode: 'AS' },
  antallAnsatte: 25,
  harRegistrertAntallAnsatte: true,
  naeringskode1: { kode: '43.210' },
  forretningsadresse: { poststed: 'SANDNES', kommune: 'SANDNES', landkode: 'NO' },
  stiftelsesdato: '1977-06-30',
  ...over,
});

const none = new Set<string>();

describe('keepReason', () => {
  it('keeps an AS with 25 staff (the slice)', () => {
    expect(keepReason(unit(), none)).toBe('slice');
  });

  it('drops an AS below the threshold, and honours a configured one', () => {
    expect(keepReason(unit({ antallAnsatte: 19 }), none)).toBeNull();
    expect(keepReason(unit({ antallAnsatte: 12 }), none, 10)).toBe('slice');
    expect(keepReason(unit({ antallAnsatte: undefined }), none)).toBeNull();
  });

  it('drops a bankrupt or winding-up AS from the slice', () => {
    expect(keepReason(unit({ konkurs: true }), none)).toBeNull();
    expect(keepReason(unit({ underAvvikling: true }), none)).toBeNull();
    expect(keepReason(unit({ underTvangsavviklingEllerTvangsopplosning: true }), none)).toBeNull();
  });

  it('keeps an ASA in the slice', () => {
    expect(keepReason(unit({ organisasjonsform: { kode: 'ASA' } }), none)).toBe('slice');
  });

  it('keeps other forms only when known', () => {
    expect(keepReason(unit({ organisasjonsform: { kode: 'NUF' } }), none)).toBeNull();
    expect(keepReason(unit({ organisasjonsform: { kode: 'NUF' } }), new Set(['810034882']))).toBe('known');
  });

  it('a slice company it already holds stays slice (its stage never flips on a re-run)', () => {
    expect(keepReason(unit(), new Set(['810034882']))).toBe('slice');
  });

  it('keeps a known number whatever its size or state', () => {
    expect(keepReason(unit({ antallAnsatte: undefined, konkurs: true }), new Set(['810034882']))).toBe('known');
  });

  it('drops a sole proprietorship even when known: it is a person', () => {
    expect(keepReason(unit({ organisasjonsform: { kode: 'ENK' } }), new Set(['810034882']))).toBeNull();
  });

  it('drops an invalid organisation number', () => {
    expect(keepReason(unit({ organisasjonsnummer: '810034883' }), none)).toBeNull();
  });
});

describe('toRecord', () => {
  it('maps a slice AS', () => {
    expect(toRecord(unit({ hjemmeside: 'www.sandnes-elektriske.no' }), 'slice')).toEqual({
      source: 'BRREG',
      companyExternalId: '810034882',
      company: {
        name: 'Sandnes Elektriske AS',
        legalName: 'SANDNES ELEKTRISKE AS',
        hq: 'Sandnes, Norway',
        countryCode: 'NO',
        foundedYear: 1977,
        industry: [],
        primarySector: 'Industrials',
        stage: 'Late stage',
        status: 'Private',
        operatingStatus: 'Active',
        companyType: 'For profit',
        totalRaisedUsd: 0,
        headcount: 25,
        domain: 'sandnes-elektriske.no',
        websiteUrl: 'https://www.sandnes-elektriske.no',
        oneLiner: 'Norwegian private limited company founded 1977.',
        description:
          "Sandnes Elektriske AS is a Norwegian private limited company in the Brønnøysund Register Centre's " +
          'Central Coordinating Register (810034882), founded 1977-06-30, with 25 registered employees.',
        identifiers: [{ scheme: 'BRREG', value: '810034882' }],
      },
    });
  });

  it('marks an ASA public', () => {
    const r = toRecord(unit({ navn: 'EQUINOR ASA', organisasjonsnummer: '923609016', organisasjonsform: { kode: 'ASA' } }), 'slice');
    expect(r.company).toMatchObject({ name: 'Equinor ASA', stage: 'Public', status: 'Public' });
  });

  it('a known small company is Seed; a winding-up one has no operating status', () => {
    const r = toRecord(unit({ antallAnsatte: undefined, underAvvikling: true }), 'known');
    expect(r.company).toMatchObject({ stage: 'Seed', operatingStatus: null });
    expect(r.company.headcount).toBeUndefined();
  });

  it('never reads the personal contact fields', () => {
    const withContacts = { ...unit(), epostadresse: 'x@y.no', telefon: '123', mobil: '456' } as BrregUnit;
    expect(JSON.stringify(toRecord(withContacts, 'slice'))).not.toMatch(/x@y\.no|"123"|456/);
  });
});
