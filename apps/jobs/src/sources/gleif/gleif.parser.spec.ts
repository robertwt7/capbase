import { describe, expect, it } from '@jest/globals';
import type { IdentifierScheme } from '@repo/api';

import type { CsvRow } from '../../util/csv';
import { emptyGleifStats, jurisdictionCountry, keepGleifRow, registerNumberOf } from './gleif.parser';

// Checksum-valid LEIs (Apple Inc, and one more computed for the spec).
const LEI_A = 'HWUPKR0MPOU8FGXBT394';
const LEI_B = '5493001KJTIIGC8Y1R12';

const row = (over: CsvRow = {}): CsvRow => ({
  LEI: LEI_A,
  'Entity.LegalName': 'ACME SAS',
  'Entity.LegalAddress.City': 'PARIS',
  'Entity.LegalAddress.Country': 'FR',
  'Entity.LegalJurisdiction': 'FR',
  'Entity.RegistrationAuthority.RegistrationAuthorityID': 'RA000189',
  'Entity.RegistrationAuthority.RegistrationAuthorityEntityID': '319632790',
  'Entity.EntityCategory': 'GENERAL',
  'Entity.EntityCreationDate': '2015-10-15T00:00:00.000+02:00',
  'Registration.RegistrationStatus': 'ISSUED',
  ...over,
});

const known = (entries: Partial<Record<IdentifierScheme, string[]>>) =>
  new Map(Object.entries(entries).map(([k, v]) => [k as IdentifierScheme, new Set(v)]));

describe('registerNumberOf', () => {
  it.each([
    ['RA000585', 'GB', '02308505', { scheme: 'COMPANIES_HOUSE', value: '02308505' }],
    ['RA000586', 'GB', 'NI123456', { scheme: 'COMPANIES_HOUSE', value: 'NI123456' }],
    ['RA000587', 'GB', 'SC123456', { scheme: 'COMPANIES_HOUSE', value: 'SC123456' }],
    ['RA000189', 'FR', '319632790', { scheme: 'SIREN', value: '319632790' }],
    ['RA000192', 'FR', '552 081 317', { scheme: 'SIREN', value: '552081317' }],
    ['RA000472', 'NO', '923 609 016', { scheme: 'BRREG', value: '923609016' }],
    ['RA000473', 'NO', '923609016', { scheme: 'BRREG', value: '923609016' }],
  ])('%s (%s) reads %s', (ra, jurisdiction, id, expected) => {
    expect(
      registerNumberOf(
        row({
          'Entity.RegistrationAuthority.RegistrationAuthorityID': ra,
          'Entity.RegistrationAuthority.RegistrationAuthorityEntityID': id,
          'Entity.LegalJurisdiction': jurisdiction,
        }),
      ),
    ).toEqual(expected);
  });

  it('reads nothing for another RA, an invalid number, or a foreign jurisdiction', () => {
    expect(registerNumberOf(row({ 'Entity.RegistrationAuthority.RegistrationAuthorityID': 'RA000463' }))).toBeNull();
    expect(registerNumberOf(row({ 'Entity.RegistrationAuthority.RegistrationAuthorityEntityID': '319632791' }))).toBeNull();
    // A Luxembourg SA on the Paris RCS: its SIREN is not its register number.
    expect(
      registerNumberOf(row({ 'Entity.RegistrationAuthority.RegistrationAuthorityID': 'RA000192', 'Entity.LegalJurisdiction': 'LU' })),
    ).toBeNull();
  });
});

describe('jurisdictionCountry', () => {
  it('reads the country of a subdivision code', () => {
    expect(jurisdictionCountry('US-DE')).toBe('US');
    expect(jurisdictionCountry('FR')).toBe('FR');
    expect(jurisdictionCountry('')).toBeNull();
  });
});

describe('keepGleifRow', () => {
  it('keeps a row whose LEI we hold, as a match-only record', () => {
    const stats = emptyGleifStats();
    const r = keepGleifRow(row(), known({ LEI: [LEI_A] }), stats);
    expect(r).toMatchObject({
      source: 'GLEIF',
      companyExternalId: LEI_A,
      matchOnly: true,
      company: {
        name: 'ACME SAS',
        legalName: 'ACME SAS',
        hq: 'Paris, France',
        countryCode: 'FR',
        foundedYear: 2015,
        identifiers: [
          { scheme: 'LEI', value: LEI_A },
          { scheme: 'SIREN', value: '319632790' },
        ],
      },
    });
    expect(stats).toMatchObject({ scanned: 1, keptByLei: 1, keptByRegister: 0 });
  });

  it('keeps a row whose register number we hold', () => {
    const stats = emptyGleifStats();
    expect(keepGleifRow(row({ LEI: LEI_B }), known({ SIREN: ['319632790'] }), stats)).not.toBeNull();
    expect(stats.keptByRegister).toBe(1);
  });

  it('discards a row we can match nothing for', () => {
    const stats = emptyGleifStats();
    expect(keepGleifRow(row(), known({ SIREN: ['552081317'], LEI: [LEI_B] }), stats)).toBeNull();
    expect(stats).toMatchObject({ scanned: 1, keptByLei: 0, keptByRegister: 0 });
  });

  it('drops ANNULLED / DUPLICATE registrations and branches, funds, sole proprietors', () => {
    const stats = emptyGleifStats();
    const k = known({ LEI: [LEI_A] });
    expect(keepGleifRow(row({ 'Registration.RegistrationStatus': 'ANNULLED' }), k, stats)).toBeNull();
    expect(keepGleifRow(row({ 'Registration.RegistrationStatus': 'DUPLICATE' }), k, stats)).toBeNull();
    expect(keepGleifRow(row({ 'Entity.EntityCategory': 'BRANCH' }), k, stats)).toBeNull();
    expect(keepGleifRow(row({ 'Entity.EntityCategory': 'FUND' }), k, stats)).toBeNull();
    expect(keepGleifRow(row({ 'Entity.EntityCategory': 'SOLE_PROPRIETOR' }), k, stats)).toBeNull();
    expect(stats.dropped).toEqual({ status: 2, category: 3 });
    // A lapsed LEI still names the entity.
    expect(keepGleifRow(row({ 'Registration.RegistrationStatus': 'LAPSED' }), k, stats)).not.toBeNull();
  });

  it('reads a US-DE jurisdiction as US', () => {
    const r = keepGleifRow(
      row({ 'Entity.LegalJurisdiction': 'US-DE', 'Entity.RegistrationAuthority.RegistrationAuthorityID': 'RA000602' }),
      known({ LEI: [LEI_A] }),
      emptyGleifStats(),
    );
    expect(r!.company.countryCode).toBe('US');
    expect(r!.company.identifiers).toEqual([{ scheme: 'LEI', value: LEI_A }]);
  });
});
