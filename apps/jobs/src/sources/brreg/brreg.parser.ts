import { normalizeIdentifier, type Stage } from '@repo/api';

import { identifyingDomain } from '../../util/domain';
import { titleCaseFirm, titleCasePlace } from '../../util/text';
import type { NormalizedRecord } from '../ingestion-source';
import { sectorFromNace } from '../registers/nace-sector';

export const BRREG = 'BRREG';

/** Companies of at least this many employees form the size slice. The
 *  register leaves `antallAnsatte` blank for 0–4 staff, so 5 is the finest cut;
 *  20 keeps ≈17.4k AS + ASA (10 would keep 35.6k). */
export const DEFAULT_MIN_EMPLOYEES = 20;

/**
 * One main unit (`enhet`) as Brønnøysund publishes it — only the fields read.
 * Keys are omitted when empty. The personal contact fields (`epostadresse`,
 * `telefon`, `mobil`) are deliberately absent: they are never read.
 */
export interface BrregUnit {
  organisasjonsnummer?: string;
  navn?: string;
  organisasjonsform?: { kode?: string };
  antallAnsatte?: number;
  harRegistrertAntallAnsatte?: boolean;
  naeringskode1?: { kode?: string };
  forretningsadresse?: { poststed?: string; kommune?: string; landkode?: string };
  stiftelsesdato?: string;
  hjemmeside?: string;
  konkurs?: boolean;
  underAvvikling?: boolean;
  underTvangsavviklingEllerTvangsopplosning?: boolean;
}

export type KeepReason = 'known' | 'slice';

/** Share-capital companies: private (AS) and public (ASA) limited companies. */
const SLICE_FORMS = new Set(['AS', 'ASA']);

/** A sole proprietorship (ENK) is a person, not a company. */
const PERSON_FORMS = new Set(['ENK']);

const windingUp = (u: BrregUnit) =>
  u.konkurs === true || u.underAvvikling === true || u.underTvangsavviklingEllerTvangsopplosning === true;

/**
 * Why to keep a unit, or null to skip it.
 *
 * An organisation number we already hold (a CORDIS grantee's VAT, a Wikidata
 * P2333, a GLEIF registration) is kept whatever its size or state — except a
 * sole proprietorship, which is a person. The slice is tested first: the known
 * set includes this source's own rows, and reading those as `known` would
 * re-stage every large company as Seed on the next run.
 */
export function keepReason(
  u: BrregUnit,
  known: ReadonlySet<string>,
  minEmployees = DEFAULT_MIN_EMPLOYEES,
): KeepReason | null {
  const orgnr = normalizeIdentifier('BRREG', u.organisasjonsnummer ?? '');
  if (!orgnr) return null;
  const form = (u.organisasjonsform?.kode ?? '').trim();
  if (PERSON_FORMS.has(form)) return null;
  if (SLICE_FORMS.has(form) && (u.antallAnsatte ?? 0) >= minEmployees && !windingUp(u)) return 'slice';
  if (known.has(orgnr)) return 'known';
  return null;
}

const FORM_LABELS: Readonly<Record<string, string>> = {
  AS: 'private limited company',
  ASA: 'public limited company',
  NUF: 'Norwegian branch of a foreign company',
  SA: 'cooperative',
  ANS: 'general partnership',
  DA: 'partnership',
  STI: 'foundation',
};

/** One kept unit as a company record. No rounds and no people: the open
 *  register carries neither. */
export function toRecord(u: BrregUnit, reason: KeepReason): NormalizedRecord {
  const orgnr = normalizeIdentifier('BRREG', u.organisasjonsnummer ?? '')!;
  const legalName = (u.navn ?? '').replace(/\s+/g, ' ').trim();
  const name = titleCaseFirm(legalName) || orgnr;
  const form = (u.organisasjonsform?.kode ?? '').trim();
  const isAsa = form === 'ASA';
  const town = (u.forretningsadresse?.poststed ?? '').trim();
  const founded = /^(\d{4})-\d{2}-\d{2}$/.exec((u.stiftelsesdato ?? '').trim());
  const year = founded ? Number(founded[1]) : 0;
  const employees = u.harRegistrertAntallAnsatte !== false && (u.antallAnsatte ?? 0) > 0 ? u.antallAnsatte! : 0;
  const site = (u.hjemmeside ?? '').trim();
  const websiteUrl = site ? (/^https?:\/\//i.test(site) ? site : `https://${site}`) : null;
  const domain = identifyingDomain(websiteUrl);
  const kind = FORM_LABELS[form] ?? 'company';

  // The register says nothing about funding stage: the Companies House
  // precedent, with the one structural fact it does have. Enrichment never
  // overwrites stage, so a richer source's value survives.
  const stage: Stage = isAsa ? 'Public' : reason === 'slice' ? 'Late stage' : 'Seed';

  return {
    source: BRREG,
    companyExternalId: orgnr,
    company: {
      name,
      legalName: legalName || null,
      hq: town ? `${titleCasePlace(town)}, Norway` : 'Norway',
      // The register is Norway's own: NO by construction.
      countryCode: 'NO',
      foundedYear: year,
      // The NACE labels are Norwegian and would feed no vertical rule.
      industry: [],
      primarySector: sectorFromNace(u.naeringskode1?.kode),
      stage,
      status: isAsa ? 'Public' : 'Private',
      operatingStatus: windingUp(u) ? null : 'Active',
      companyType: 'For profit',
      totalRaisedUsd: 0,
      ...(employees ? { headcount: employees } : {}),
      ...(domain && websiteUrl ? { domain, websiteUrl } : {}),
      oneLiner: year ? `Norwegian ${kind} founded ${year}.` : `Norwegian ${kind}.`,
      description:
        `${name} is a Norwegian ${kind} in the Brønnøysund Register Centre's Central Coordinating Register (${orgnr})` +
        (founded ? `, founded ${founded[0]}` : '') +
        (employees ? `, with ${employees} registered employees` : '') +
        '.',
      identifiers: [{ scheme: 'BRREG', value: orgnr }],
    },
  };
}
