import {
  countryName,
  normalizeCountryCode,
  normalizeIdentifier,
  type IdentifierScheme,
  type RegisterScheme,
} from '@repo/api';

import type { CsvRow } from '../../util/csv';
import { isAllCaps, titleCasePlace } from '../../util/text';
import type { NormalizedRecord, SourceIdentifier } from '../ingestion-source';

export const GLEIF = 'GLEIF';

/** The columns read, by header name (GLEIF warns columns may be inserted, so
 *  never by position). The file has 338; materialising only these is most of
 *  the parse cost saved. */
export const GLEIF_COLUMNS = [
  'LEI',
  'Entity.LegalName',
  'Entity.LegalAddress.City',
  'Entity.LegalAddress.Country',
  'Entity.LegalJurisdiction',
  'Entity.RegistrationAuthority.RegistrationAuthorityID',
  'Entity.RegistrationAuthority.RegistrationAuthorityEntityID',
  'Entity.EntityCategory',
  'Entity.EntityCreationDate',
  'Registration.RegistrationStatus',
] as const;

/**
 * Registration Authority codes (GLEIF RA list) → the register scheme they
 * number, with the country that register belongs to. Any other RA yields no
 * register number. RA000192 (RCS) numbers companies by SIREN too.
 */
const RA_SCHEMES: Readonly<Record<string, { scheme: RegisterScheme; country: string }>> = {
  RA000585: { scheme: 'COMPANIES_HOUSE', country: 'GB' }, // England & Wales
  RA000586: { scheme: 'COMPANIES_HOUSE', country: 'GB' }, // Northern Ireland
  RA000587: { scheme: 'COMPANIES_HOUSE', country: 'GB' }, // Scotland
  RA000189: { scheme: 'SIREN', country: 'FR' }, // SIRENE
  RA000192: { scheme: 'SIREN', country: 'FR' }, // RCS
  RA000472: { scheme: 'BRREG', country: 'NO' }, // Foretaksregisteret
  RA000473: { scheme: 'BRREG', country: 'NO' }, // Enhetsregisteret
};

/** Not true statements about an entity. LAPSED / RETIRED LEIs still name one. */
const DROPPED_STATUSES = new Set(['ANNULLED', 'DUPLICATE']);
/** A branch's register number is the branch registration, funds are not
 *  companies, and a sole proprietor is a person. */
const DROPPED_CATEGORIES = new Set(['BRANCH', 'FUND', 'SOLE_PROPRIETOR']);

export interface GleifStats {
  scanned: number;
  keptByLei: number;
  keptByRegister: number;
  dropped: { status: number; category: number };
}

export function emptyGleifStats(): GleifStats {
  return { scanned: 0, keptByLei: 0, keptByRegister: 0, dropped: { status: 0, category: 0 } };
}

/** The register number a row states, normalised, or null. Only when the
 *  entity's legal jurisdiction is the register's own country: a foreign
 *  company's local registration (a Luxembourg SA on the Paris RCS) is not its
 *  number in that register's sense. */
export function registerNumberOf(row: CsvRow): { scheme: RegisterScheme; value: string } | null {
  const ra = RA_SCHEMES[(row['Entity.RegistrationAuthority.RegistrationAuthorityID'] ?? '').trim()];
  if (!ra) return null;
  if (jurisdictionCountry(row['Entity.LegalJurisdiction']) !== ra.country) return null;
  const raw = (row['Entity.RegistrationAuthority.RegistrationAuthorityEntityID'] ?? '').replace(/\s+/g, '');
  const value = normalizeIdentifier(ra.scheme, raw);
  return value ? { scheme: ra.scheme, value } : null;
}

/** `US-DE` → `US`; `FR` → `FR`; null for anything unassigned. */
export function jurisdictionCountry(raw: string | undefined): string | null {
  return normalizeCountryCode((raw ?? '').trim().slice(0, 2));
}

/**
 * Whether to keep a golden-copy row, and how it can match: its LEI is already
 * on a company we hold, or its register number is. Everything else is
 * discarded at parse time, so memory is just the kept records.
 */
export function keepGleifRow(
  row: CsvRow,
  known: ReadonlyMap<IdentifierScheme, ReadonlySet<string>>,
  stats: GleifStats,
): NormalizedRecord | null {
  stats.scanned++;
  if (DROPPED_STATUSES.has((row['Registration.RegistrationStatus'] ?? '').trim())) {
    stats.dropped.status++;
    return null;
  }
  if (DROPPED_CATEGORIES.has((row['Entity.EntityCategory'] ?? '').trim())) {
    stats.dropped.category++;
    return null;
  }
  const lei = normalizeIdentifier('LEI', row.LEI ?? '');
  if (!lei) return null;
  const register = registerNumberOf(row);
  if (known.get('LEI')?.has(lei)) stats.keptByLei++;
  else if (register && known.get(register.scheme)?.has(register.value)) stats.keptByRegister++;
  else return null;
  return toRecord(row, lei, register);
}

function toRecord(
  row: CsvRow,
  lei: string,
  register: { scheme: RegisterScheme; value: string } | null,
): NormalizedRecord {
  const legalName = (row['Entity.LegalName'] ?? '').replace(/\s+/g, ' ').trim();
  const countryCode = jurisdictionCountry(row['Entity.LegalJurisdiction']);
  const rawCity = (row['Entity.LegalAddress.City'] ?? '').trim();
  const city = rawCity && isAllCaps(rawCity) ? titleCasePlace(rawCity) : rawCity;
  const country = countryName(countryCode ?? row['Entity.LegalAddress.Country']);
  const created = /^(\d{4})-/.exec((row['Entity.EntityCreationDate'] ?? '').trim());
  const identifiers: SourceIdentifier[] = [{ scheme: 'LEI', value: lei }];
  if (register) identifiers.push(register);

  return {
    source: GLEIF,
    companyExternalId: lei,
    // A crosswalk: attaches identifiers and fills blanks on a row we hold,
    // never creates one. Stage / totals below are never applied by enrichment.
    matchOnly: true,
    company: {
      name: legalName || lei,
      legalName: legalName || null,
      hq: city && country ? `${city}, ${country}` : (country ?? city),
      countryCode,
      foundedYear: created ? Number(created[1]) : 0,
      industry: [],
      stage: 'Seed',
      totalRaisedUsd: 0,
      identifiers,
    },
  };
}
