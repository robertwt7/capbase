import {
  countryName,
  normalizeCountryCode,
  normalizeIdentifier,
  registerNumberFromVat,
  type Stage,
} from '@repo/api';

import type { CsvRow } from '../../util/csv';
import { identifyingDomain } from '../../util/domain';
import { isAllCaps, titleCaseFirm, titleCasePlace } from '../../util/text';
import type { NormalizedRecord, NormalizedRound, SourceIdentifier } from '../ingestion-source';

export const CORDIS = 'CORDIS';

/** The programme zips, by their file-name token (`cordis-<p>projects-csv.zip`). */
export const CORDIS_PROGRAMMES = ['HORIZON', 'h2020', 'fp7'] as const;

/** Columns each table must carry. A refresh that renames one must fail the run
 *  loudly rather than ingest a corpus of blanks. */
export const PROJECT_HEADERS = ['id', 'acronym', 'startDate', 'ecSignatureDate', 'fundingScheme'] as const;
export const ORGANIZATION_HEADERS = [
  'projectID',
  'organisationID',
  'vatNumber',
  'name',
  'SME',
  'activityType',
  'city',
  'country',
  'organizationURL',
  'ecContribution',
  'netEcContribution',
] as const;

/** USD per unit of a currency on a date, or null when no rate is published. */
export interface UsdRates {
  usdPer(currency: string, isoDate: string): number | null;
}

/** Why rows were dropped — logged, so a format change shows up as a count. */
export interface CordisDrops {
  /** project.csv rows whose id or start date is malformed: an under-escaped
   *  quote in free text that shifted the columns. */
  projectsMalformed: number;
  /** HES / REC / PUB / OTH / blank: universities, research bodies, public bodies. */
  notPrivate: number;
  noPic: number;
  unknownProject: number;
  /** ≤ 0 or unparseable: associated partners and third parties take no EU money. */
  noAmount: number;
  noDate: number;
  noFx: number;
}

interface ProjectInfo {
  /** ISO start date, else signature date; '' when neither. */
  date: string;
  fundingScheme: string;
}

interface FirmAccumulator {
  pic: string;
  /** From the latest participation (by date). */
  name: string;
  city: string;
  country: string;
  url: string;
  latestDate: string;
  firstYear: number;
  smeTrue: boolean;
  smeFalse: boolean;
  /** The register number a checksum-valid VAT embeds (first one wins). */
  register: SourceIdentifier | null;
  /** keyed by round externalId, so a repeated (project, PIC) row sums. */
  rounds: Map<string, NormalizedRound>;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

/** The money a participation received: `netEcContribution` when published,
 *  else `ecContribution` (H2020 often has ec = 0 with the real figure in net;
 *  FP7 leaves net empty). NaN when neither parses. */
export function participationAmount(row: CsvRow): number {
  const net = (row.netEcContribution ?? '').trim();
  const raw = net !== '' ? net : (row.ecContribution ?? '').trim();
  if (!/^-?\d+(\.\d+)?$/.test(raw)) return NaN;
  return Number(raw);
}

/** Human label for a programme token. */
function programmeLabel(programme: string): string {
  switch (programme.toUpperCase()) {
    case 'HORIZON':
      return 'Horizon Europe';
    case 'H2020':
      return 'H2020';
    case 'FP7':
      return 'FP7';
    default:
      return programme;
  }
}

/** `Horizon Europe grant — EIC Accelerator`, `H2020 grant — SME Instrument
 *  phase 2`, else `<programme> grant`. */
const ROUND_NAMES = new Map<string, string>();

/** `roundName`, one string per distinct name (~125k rounds share a handful). */
function internedRoundName(programme: string, fundingScheme: string): string {
  const key = `${programme}\u0000${fundingScheme}`;
  let name = ROUND_NAMES.get(key);
  if (name === undefined) {
    name = roundName(programme, fundingScheme);
    ROUND_NAMES.set(key, name);
  }
  return name;
}

export function roundName(programme: string, fundingScheme: string): string {
  const base = `${programmeLabel(programme)} grant`;
  const scheme = fundingScheme.trim().toUpperCase();
  if (scheme.startsWith('HORIZON-EIC-ACC')) return `${base} — EIC Accelerator`;
  if (scheme === 'SME-2' || scheme === 'SME-2B') return `${base} — SME Instrument phase 2`;
  if (scheme === 'SME-1') return `${base} — SME Instrument phase 1`;
  return base;
}

/**
 * Aggregate CORDIS participations into one record per business PIC.
 *
 * Fed one programme at a time: `startProgramme`, then every `project.csv` row
 * (`addProject`), then every `organization.csv` row (`addParticipation`). The
 * project table is held only for the programme being read (~25–35k small
 * entries); the firms accumulate across programmes.
 */
export class CordisAggregator {
  private readonly firms = new Map<string, FirmAccumulator>();
  private projects = new Map<string, ProjectInfo>();
  private programme = '';
  readonly drops: CordisDrops = {
    projectsMalformed: 0,
    notPrivate: 0,
    noPic: 0,
    unknownProject: 0,
    noAmount: 0,
    noDate: 0,
    noFx: 0,
  };
  /** Participations kept (before summing repeats). */
  participations = 0;

  constructor(private readonly fx: UsdRates) {}

  startProgramme(programme: string): void {
    this.programme = programme;
    this.projects = new Map();
  }

  get projectCount(): number {
    return this.projects.size;
  }

  addProject(row: CsvRow): void {
    const id = (row.id ?? '').trim();
    const start = (row.startDate ?? '').trim();
    const signed = (row.ecSignatureDate ?? '').trim();
    // A shifted row (an under-escaped quote in the title or objective) puts
    // prose where the id and dates belong; count it rather than read it.
    if (!/^\d+$/.test(id) || (start !== '' && !ISO_DATE.test(start)) || (signed !== '' && !ISO_DATE.test(signed))) {
      this.drops.projectsMalformed++;
      return;
    }
    const date = start ? start.slice(0, 10) : signed ? signed.slice(0, 10) : '';
    this.projects.set(id, { date, fundingScheme: (row.fundingScheme ?? '').trim() });
  }

  addParticipation(row: CsvRow): void {
    if ((row.activityType ?? '').trim() !== 'PRC') {
      this.drops.notPrivate++;
      return;
    }
    const pic = normalizeIdentifier('PIC', row.organisationID ?? '');
    if (!pic) {
      this.drops.noPic++;
      return;
    }
    const projectId = (row.projectID ?? '').trim();
    const project = this.projects.get(projectId);
    if (!project) {
      this.drops.unknownProject++;
      return;
    }
    const amount = participationAmount(row);
    if (!Number.isFinite(amount) || amount <= 0) {
      this.drops.noAmount++;
      return;
    }
    if (!project.date) {
      this.drops.noDate++;
      return;
    }
    const date = project.date;
    const rate = this.fx.usdPer('EUR', date);
    if (rate === null) {
      this.drops.noFx++;
      return;
    }
    // `endOfParticipation` does not drop: the amount is what was paid.
    this.participations++;

    const rawCountry = (row.country ?? '').split(';')[0]!.trim().toUpperCase();
    const firm = this.firms.get(pic) ?? {
      pic,
      name: '',
      city: '',
      country: '',
      url: '',
      latestDate: '',
      firstYear: Number(date.slice(0, 4)),
      smeTrue: false,
      smeFalse: false,
      register: null,
      rounds: new Map<string, NormalizedRound>(),
    };
    this.firms.set(pic, firm);
    if (date >= firm.latestDate) {
      firm.latestDate = date;
      firm.name = (row.name ?? '').replace(/\s+/g, ' ').trim();
      firm.city = (row.city ?? '').trim();
      firm.country = rawCountry;
      firm.url = (row.organizationURL ?? '').trim();
    }
    firm.firstYear = Math.min(firm.firstYear, Number(date.slice(0, 4)));
    const sme = (row.SME ?? '').trim().toLowerCase();
    if (sme === 'true') firm.smeTrue = true;
    else if (sme === 'false') firm.smeFalse = true;
    if (!firm.register) {
      const register = registerNumberFromVat(rawCountry, row.vatNumber ?? '');
      if (register) firm.register = register;
    }

    const externalId = `${projectId}:${pic}`;
    const existing = firm.rounds.get(externalId);
    if (existing) {
      existing.amountLocal = (existing.amountLocal ?? 0) + amount;
      existing.amountUsd += amount * rate;
      return;
    }
    firm.rounds.set(externalId, {
      externalId,
      name: internedRoundName(this.programme, project.fundingScheme),
      date,
      kind: 'Grant',
      currency: 'EUR',
      amountLocal: amount,
      amountUsd: amount * rate,
    });
  }

  /** One record per PIC, most grants first (stable for `limit`). */
  records(): NormalizedRecord[] {
    return [...this.batches(Number.POSITIVE_INFINITY)].flat();
  }

  /**
   * The records of `records()`, in the same order, `size` at a time. Drains
   * the aggregator as it goes — a firm is released as its record is built and
   * the project map at once — so the heap never holds the aggregate and every
   * record together, and a consumer that writes each batch before asking for
   * the next holds one batch of records at most.
   */
  *batches(size: number): Generator<NormalizedRecord[]> {
    this.projects = new Map();
    const order = [...this.firms.values()]
      .map((firm) => ({ pic: firm.pic, grants: firm.rounds.size }))
      .sort((a, b) => b.grants - a.grants || a.pic.localeCompare(b.pic));
    let batch: NormalizedRecord[] = [];
    for (const { pic } of order) {
      const firm = this.firms.get(pic)!;
      this.firms.delete(pic);
      batch.push(toRecord(firm));
      if (batch.length >= size) {
        yield batch;
        batch = [];
      }
    }
    if (batch.length) yield batch;
  }

  /** Grants held (after summing repeats), for the run log. */
  get grantCount(): number {
    let n = 0;
    for (const firm of this.firms.values()) n += firm.rounds.size;
    return n;
  }

  /** Firms with a VAT-derived register number, for the run log. */
  get registerCount(): number {
    let n = 0;
    for (const firm of this.firms.values()) if (firm.register) n++;
    return n;
  }

  get size(): number {
    return this.firms.size;
  }
}

function toRecord(firm: FirmAccumulator): NormalizedRecord {
  const legalName = firm.name;
  const name = (isAllCaps(legalName) ? titleCaseFirm(legalName) : legalName) || firm.pic;
  const countryCode = normalizeCountryCode(firm.country);
  const country = countryName(countryCode);
  const city = firm.city ? (isAllCaps(firm.city) ? titleCasePlace(firm.city) : firm.city) : '';
  const hq = city && country ? `${city}, ${country}` : country ?? (city || '');
  const rounds = [...firm.rounds.values()].sort((a, b) => b.date.localeCompare(a.date));
  const n = rounds.length;
  const domain = identifyingDomain(firm.url);
  // The SBIR / Companies House precedent: the dataset's one structural size
  // signal. Enrichment never overwrites stage, so a richer source's value wins.
  const stage: Stage = firm.smeTrue ? 'Seed' : firm.smeFalse ? 'Late stage' : 'Seed';

  const identifiers: SourceIdentifier[] = [{ scheme: 'PIC', value: firm.pic }];
  if (firm.register) identifiers.push(firm.register);

  return {
    source: CORDIS,
    companyExternalId: firm.pic,
    company: {
      name,
      legalName: legalName || null,
      hq,
      countryCode,
      // Not in the dataset; 0 lets a register fill it.
      foundedYear: 0,
      industry: [],
      stage,
      status: 'Private',
      companyType: 'For profit',
      // Grants are not raised capital (the SBIR rule): the market tape skips them.
      totalRaisedUsd: 0,
      ...(domain ? { domain, websiteUrl: firm.url.match(/^https?:\/\//i) ? firm.url : `https://${firm.url}` } : {}),
      oneLiner: 'Company funded by EU research and innovation programmes (CORDIS).',
      description:
        `${name} took part in ${n} EU-funded project${n === 1 ? '' : 's'} since ${firm.firstYear}, ` +
        `published in the European Commission's CORDIS dataset.`,
      identifiers,
    },
    rounds,
  };
}
