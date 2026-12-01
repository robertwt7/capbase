// Provenance shapes: where a published fact came from (Source/Citation) and how
// it changed over time (Revision). Both are read-only on the public surface —
// citations are minted by contribution and backfill, revisions by moderation.

import type { ViewerAccess } from './contributions';
import type { ReviewableType } from './moderation';

export type SourceType =
  | 'SEC filing'
  | 'Wikidata'
  /** A government bulk dataset — SBIR.gov award data, and future federal files. */
  | 'Government dataset'
  /** A national company register — UK Companies House. */
  | 'Company registry'
  | 'Company website'
  | 'Press'
  | 'Other';

export const SOURCE_TYPES: readonly SourceType[] = [
  'SEC filing',
  'Wikidata',
  'Government dataset',
  'Company registry',
  'Company website',
  'Press',
  'Other',
];

/** Everything reviewable is citable, except a proposal of either kind (which is itself a
 *  change) — plus `fund`, which is citable without being reviewable: funds are
 *  ingest-only, so they never enter the moderation queue. */
export type CitableType = Exclude<ReviewableType, 'proposal' | 'investorProposal'> | 'fund' | 'companyTechnology' | 'companyApp';

export const CITABLE_TYPES: readonly CitableType[] = [
  'company',
  'round',
  'person',
  'investor',
  'acquisition',
  'exit',
  'diversity',
  'fund',
  'companyTechnology',
  'companyApp',
];

export interface SourceRef {
  url: string;
  sourceType: SourceType;
  title: string | null;
  publisher: string | null;
  reference: string | null;
  retrievedAt: string; // ISO
}

export interface Citation {
  id: string;
  entityType: CitableType;
  entityId: string;
  /** '' means the whole row is attested by this source. */
  field: string;
  note: string | null;
  source: SourceRef;
}

/** MERGE/UNMERGE carry no field diff — they record that a whole row was folded
 *  into another, or split back out. The timeline renders them separately. */
/** RETRACT: an admin rejected a row that was already approved — `field: ''` takes the whole row
 *  off the profile, a named field is a proposal's value being restored to what it replaced. */
/** REPAIR: an ownership correction — records ingest had wrongly combined were
 *  separated (or a separation reversed). `field: ''`; `before`/`after` carry only
 *  a safe summary (`RepairSummary`), never row ids or private evidence. */
export type RevisionAction = 'CREATE' | 'UPDATE' | 'MERGE' | 'UNMERGE' | 'RETRACT' | 'REPAIR';

/** The displayed payload of a REPAIR revision. */
export interface RepairSummary {
  /** `split-out`: records moved from this profile to `other`. `split-from`:
   *  this profile was created from records moved off `other`. `reversed`: an
   *  earlier separation was undone. */
  kind: 'split-out' | 'split-from' | 'reversed';
  other: { name: string; slug: string };
  rounds: number;
  holdings: number;
}

export type RevisionActor = 'USER' | 'ADMIN' | 'INGEST';

export interface Revision {
  id: string;
  entityType: CitableType;
  entityId: string;
  /** Human-readable subject, e.g. "Series B round" — resolved server-side. */
  entityLabel: string;
  field: string;
  before: unknown;
  after: unknown;
  action: RevisionAction;
  actor: RevisionActor;
  /** Contributor/admin display name, or the ingest source name. Never an email. */
  actorName: string | null;
  /** An approved submission from the company's verified representative (its claim was active
   *  when the moderator approved it). Never who the representative is. */
  representative: boolean;
  createdAt: string;
}

export interface CompanyHistoryResponse {
  /** Entries this viewer may see (what the pages cover). */
  total: number;
  page: number;
  pageSize: number;
  items: Revision[];
  /** Compatibility field: always 0 for permitted contributor/admin callers. */
  hiddenCount: number;
  access: ViewerAccess;
}

/**
 * Internal ingest tag → what the public timeline may say. An explicit table on
 * purpose: a new internal tag (a partner, a test source) can never
 * leak by default — anything unlisted reads `automated`.
 */
const PUBLIC_INGEST_LABELS: Record<string, string> = {
  SEC_EDGAR: 'SEC Form D',
  SEC_ADV: 'SEC Form ADV',
  SEC_ADV_FUNDS: 'SEC Form ADV',
  SEC_FORM_C: 'SEC Form C',
  SEC_S1: 'SEC Form S-1',
  WIKIDATA: 'Wikidata',
  SBIR: 'SBIR.gov',
  INNOVATE_UK: 'Innovate UK',
  COMPANIES_HOUSE: 'Companies House',
  CORDIS: 'CORDIS',
  GLEIF: 'GLEIF',
  BRREG: 'Brønnøysund Register Centre',
  SIRENE: 'INSEE Sirene',
  PARTNER: 'partner',
  WEBSITE_TECH: 'Company website',
};

export function publicIngestLabel(source: string | null | undefined): string {
  return (source && PUBLIC_INGEST_LABELS[source]) || 'automated';
}
