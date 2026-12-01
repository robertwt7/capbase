// External identifiers — the crosswalk that lets a Capbase row be joined to the
// rest of the world, and the strongest signal that two of our rows are the same
// entity. Same convention as the other controlled vocabularies here: a
// string-literal union plus a `readonly` const array, stored as a plain String
// column and validated in DTOs with @IsIn([...]). Runtime-dependency-free.

export type IdentifierScheme =
  /** GLEIF Legal Entity Identifier (ISO 17442). */
  | 'LEI'
  /** SEC Central Index Key — one filer. */
  | 'CIK'
  /** FINRA/IAPD Central Registration Depository number. */
  | 'CRD'
  /** Wikidata QID. */
  | 'WIKIDATA'
  /** OpenCorporates "<jurisdiction>/<number>", e.g. us_de/1234567. */
  | 'OPENCORPORATES'
  /** Exchange-qualified stock ticker, e.g. NASDAQ:ABNB. */
  | 'TICKER'
  /** SAM.gov Unique Entity ID. */
  | 'UEI'
  /** Dun & Bradstreet number. */
  | 'DUNS'
  /** UK Companies House company number (CRN), e.g. 05002194 or SC123456. */
  | 'COMPANIES_HOUSE'
  /** EU Participant Identification Code (CORDIS / Funding & Tenders), 9 digits.
   *  Not one-per-company (an entity can be registered twice), so it never carries
   *  the one-number-per-register guard. */
  | 'PIC'
  /** French SIREN (INSEE Sirene), 9 digits, Luhn-valid. */
  | 'SIREN'
  /** Norwegian organisation number (Brønnøysundregistrene), 9 digits, mod-11. */
  | 'BRREG'
  /** Identifying web host (see apps/jobs/src/util/domain.ts for what counts). */
  | 'DOMAIN'
  /** A licensed data partner's own record id. Internal only: never rendered,
   *  never linked (the API's HIDDEN_SCHEMES drops it from every response). */
  | 'PARTNER';

export const IDENTIFIER_SCHEMES: readonly IdentifierScheme[] = [
  'LEI',
  'CIK',
  'CRD',
  'WIKIDATA',
  'OPENCORPORATES',
  'TICKER',
  'UEI',
  'DUNS',
  'COMPANIES_HOUSE',
  'PIC',
  'SIREN',
  'BRREG',
  'DOMAIN',
  'PARTNER',
];

/**
 * The national company registers: a legal entity holds exactly one number in
 * each. Two different numbers in one of these schemes are two different
 * entities — the guard that stops ingest combining two companies that share a
 * domain or an LEI typo. (PIC is deliberately absent: one entity can hold two.)
 */
export const REGISTER_SCHEMES = ['COMPANIES_HOUSE', 'SIREN', 'BRREG'] as const;
export type RegisterScheme = (typeof REGISTER_SCHEMES)[number];

/**
 * What an identifier can point at.
 *
 * Funds are excluded on purpose: they are ingest-only, have no page, and their
 * names collide degenerately. People are admitted because Wikidata publishes a
 * QID for a human exactly as it does for a company — and that QID is the only
 * scheme any source publishes for one, so no other scheme is ever minted here.
 *
 * `'person'` points at the deduplicated `Person` row, NOT at the `PersonRole`
 * edge. That is the opposite of `CitableType`'s `'person'`, which means the
 * role — the same overloading `'investor'` already carries, where a citation
 * means `InvestorHolding` and an identifier means `Investor`.
 */
export type IdentifiableType = 'company' | 'investor' | 'person';

export const IDENTIFIABLE_TYPES: readonly IdentifiableType[] = [
  'company',
  'investor',
  'person',
];

/** An identifier as it reaches a reader: canonical value plus the issuer's
 *  public page for it, when the issuer publishes one. */
export interface EntityIdentifierRef {
  scheme: IdentifierScheme;
  value: string;
  /** Derived, never stored — `identifierUrl(scheme, value)`. */
  url: string | null;
}

/** ISO 7064 MOD 97-10, as ISO 17442 specifies for an LEI: map A–Z to 10–35,
 *  read the 20 characters as one integer, and require `n mod 97 === 1`. Folded
 *  incrementally so no BigInt is needed.
 *
 *  `value` has already passed the shape check, so every character here is a
 *  digit (one place) or an uppercase letter (two places). */
function isValidLei(value: string): boolean {
  let remainder = 0;
  for (const char of value) {
    const code = char.charCodeAt(0);
    remainder =
      code <= 57 ? (remainder * 10 + (code - 48)) % 97 : (remainder * 100 + (code - 55)) % 97;
  }
  return remainder === 1;
}

/** Luhn over a digit string (the SIREN's check). */
function isLuhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Brønnøysund's mod-11 check on a 9-digit organisation number: weights
 *  3,2,7,6,5,4,3,2 over the first eight digits, check = 11 − (sum mod 11), with
 *  11 → 0 and 10 → invalid (the register never issues such a number). */
function isValidOrgNumber(digits: string): boolean {
  const weights = [3, 2, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += (digits.charCodeAt(i) - 48) * (weights[i] ?? 0);
  const rest = sum % 11;
  const check = rest === 0 ? 0 : 11 - rest;
  if (check === 10) return false;
  return check === digits.charCodeAt(8) - 48;
}

/**
 * Canonical form of a raw identifier, or null when it does not match the
 * scheme's shape.
 *
 * Null is load-bearing. A malformed identifier that entered the crosswalk would
 * join two unrelated entities — worse than having no identifier at all — so a
 * value we cannot validate is dropped rather than stored.
 */
export function normalizeIdentifier(scheme: IdentifierScheme, raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;

  switch (scheme) {
    case 'CIK': {
      // EDGAR writes a CIK with and without leading zeros depending on the
      // endpoint; 10 digits is the canonical width.
      if (!/^\d{1,10}$/.test(trimmed)) return null;
      const padded = trimmed.padStart(10, '0');
      return padded === '0000000000' ? null : padded;
    }
    case 'CRD': {
      if (!/^\d+$/.test(trimmed)) return null;
      const stripped = trimmed.replace(/^0+/, '');
      return stripped === '' ? null : stripped;
    }
    case 'LEI': {
      const upper = trimmed.toUpperCase();
      // 18 alphanumerics + 2 check digits. The checksum is verified because
      // LEIs reach us through Wikidata, where anyone can type one.
      if (!/^[0-9A-Z]{18}[0-9]{2}$/.test(upper)) return null;
      return isValidLei(upper) ? upper : null;
    }
    case 'WIKIDATA': {
      const upper = trimmed.toUpperCase();
      // Items only: a P… property or an L… lexeme is not an entity we hold.
      return /^Q[1-9]\d*$/.test(upper) ? upper : null;
    }
    case 'OPENCORPORATES': {
      const lower = trimmed.toLowerCase().replace(/^\/+|\/+$/g, '');
      return /^[a-z]{2}(_[a-z0-9]+)?\/[a-z0-9_-]+$/.test(lower) ? lower : null;
    }
    case 'TICKER': {
      const upper = trimmed.toUpperCase();
      // Exchange-qualified only: AAPL on two exchanges is two instruments, so a
      // bare symbol identifies nothing.
      const match = /^([A-Z][A-Z0-9.]*):([A-Z0-9][A-Z0-9.-]*)$/.exec(upper);
      return match ? `${match[1]}:${match[2]}` : null;
    }
    case 'UEI': {
      const upper = trimmed.toUpperCase();
      // SAM's alphabet excludes I and O so they cannot be confused with 1 and 0.
      return /^[A-HJ-NP-Z0-9]{12}$/.test(upper) ? upper : null;
    }
    case 'DUNS': {
      if (!/^\d{1,9}$/.test(trimmed)) return null;
      const padded = trimmed.padStart(9, '0');
      return padded === '000000000' ? null : padded;
    }
    case 'COMPANIES_HOUSE': {
      // Publishers drop leading zeros (Innovate UK writes 5002194) and some
      // pad with spaces ("SC 123456"); the register's own form is 8 characters.
      const upper = trimmed.toUpperCase().replace(/\s+/g, '');
      const value = /^\d{1,8}$/.test(upper) ? upper.padStart(8, '0') : upper;
      if (value === '00000000') return null;
      // 8 digits (England & Wales), a two-letter register prefix + 6 digits
      // (SC, NI, OC, SO, NC, FC, …), or the old Northern Ireland R + 7 digits.
      return /^(\d{8}|[A-Z]{2}\d{6}|R\d{7})$/.test(value) ? value : null;
    }
    case 'PIC': {
      const digits = trimmed.replace(/\s+/g, '');
      return /^\d{9}$/.test(digits) && digits !== '000000000' ? digits : null;
    }
    case 'SIREN': {
      const digits = trimmed.replace(/\s+/g, '');
      if (!/^\d{9}$/.test(digits) || digits === '000000000') return null;
      return isLuhnValid(digits) ? digits : null;
    }
    case 'BRREG': {
      const digits = trimmed.replace(/\s+/g, '');
      if (!/^\d{9}$/.test(digits) || digits === '000000000') return null;
      return isValidOrgNumber(digits) ? digits : null;
    }
    case 'DOMAIN': {
      const lower = trimmed
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .replace(/^www\./, '');
      return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(lower)
        ? lower
        : null;
    }
    case 'PARTNER':
      // Opaque, but bounded: some ids carry a prefix (`fm-overdrive-12`).
      return /^[A-Za-z0-9-]{1,64}$/.test(trimmed) ? trimmed : null;
    default:
      // Unreachable for a well-typed caller, but `scheme` is a plain String
      // column: a row written by an older or buggier writer must normalize to
      // null rather than crash the read.
      return null;
  }
}

/**
 * The register number a VAT number embeds, or null.
 *
 * A VAT number is never stored itself: several countries issue one VAT number
 * to a whole VAT group (the German Organschaft), so it does not name one legal
 * entity. France and Norway build theirs from the register number, so there the
 * VAT *is* a structural route to the SIREN / organisation number:
 * - FR: `FR` + 2-digit key + SIREN, key = (12 + 3 × (SIREN mod 97)) mod 97;
 * - NO: `NO` + organisation number + optional `MVA`.
 * Everything else is null. `country` is the publisher's country (EU codes are
 * fine); the VAT's own prefix must agree with it.
 */
export function registerNumberFromVat(
  country: string,
  vat: string,
): { scheme: RegisterScheme; value: string } | null {
  const cc = country.trim().toUpperCase();
  const v = vat.toUpperCase().replace(/[\s.-]+/g, '');
  if (cc === 'FR') {
    const m = /^FR(\d{2})(\d{9})$/.exec(v);
    if (!m) return null;
    const siren = normalizeIdentifier('SIREN', m[2] ?? '');
    if (!siren) return null;
    const key = (12 + 3 * (Number(siren) % 97)) % 97;
    return Number(m[1]) === key ? { scheme: 'SIREN', value: siren } : null;
  }
  if (cc === 'NO') {
    const m = /^NO(\d{9})(MVA)?$/.exec(v);
    if (!m) return null;
    const orgnr = normalizeIdentifier('BRREG', m[1] ?? '');
    return orgnr ? { scheme: 'BRREG', value: orgnr } : null;
  }
  return null;
}

/** The schemes whose issuer publishes a public page for every value. The ones
 *  that don't: DUNS sits behind D&B's paywall, a ticker has no neutral
 *  canonical page (an exchange's own listing page is not one), a partner id
 *  is never shown at all, and CORDIS publishes no page per participant (PIC). */
export type LinkedScheme = Exclude<IdentifierScheme, 'TICKER' | 'DUNS' | 'PARTNER' | 'PIC'>;

const LINKED_URLS: Record<LinkedScheme, (value: string) => string> = {
  LEI: (v) => `https://search.gleif.org/#/record/${v}`,
  CIK: (v) => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${v}`,
  CRD: (v) => `https://adviserinfo.sec.gov/firm/summary/${v}`,
  WIKIDATA: (v) => `https://www.wikidata.org/wiki/${v}`,
  OPENCORPORATES: (v) => `https://opencorporates.com/companies/${v}`,
  UEI: (v) => `https://sam.gov/entity/${v}`,
  COMPANIES_HOUSE: (v) => `https://find-and-update.company-information.service.gov.uk/company/${v}`,
  SIREN: (v) => `https://annuaire-entreprises.data.gouv.fr/entreprise/${v}`,
  BRREG: (v) => `https://virksomhet.brreg.no/nb/oppslag/enheter/${v}`,
  DOMAIN: (v) => `https://${v}`,
};

/** The issuer's page for a scheme that always has one. Callers that already
 *  know the scheme statically (the EDGAR and Wikidata URL helpers) use this so
 *  they get a `string` back and those URLs keep exactly one definition. */
export function linkedIdentifierUrl(scheme: LinkedScheme, value: string): string {
  return LINKED_URLS[scheme](value);
}

/**
 * The issuer's public page for an identifier, or null when there isn't one.
 *
 * Null renders as plain text rather than a dead link.
 */
export function identifierUrl(scheme: IdentifierScheme, value: string): string | null {
  const template = (LINKED_URLS as Partial<Record<IdentifierScheme, (value: string) => string>>)[
    scheme
  ];
  return template ? template(value) : null;
}
