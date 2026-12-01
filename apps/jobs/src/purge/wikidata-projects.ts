import { Prisma } from '@repo/db';

/**
 * The pure half of `purge-wikidata-projects`: what one candidate row holds,
 * and whether that makes it unsafe to delete.
 *
 * A candidate is a WIKIDATA-created company whose QID is a project item
 * (P31 = Q170584) — the EIB lists itself as investor on ~5.6k of them, so the
 * old P1951 seed ingested motorways and water plants as companies. Deleting
 * one is only safe when nothing but the Wikidata ingest ever touched it.
 */
export interface PurgeFacts {
  submittedById: string | null;
  mergedIntoId: string | null;
  /** Rows merged INTO this one (it is a survivor). */
  mergedFrom: number;
  /** Children with no `externalSource` (human contributions; diversity always). */
  humanChildren: number;
  /** Children written by a source other than Wikidata. */
  foreignChildren: number;
  proposals: number;
  saves: number;
  claims: number;
  /** MonitorEvent + MonitorSeenCompany rows. */
  monitors: number;
  /** Revisions not written by ingest (a USER or ADMIN actor). */
  humanRevisions: number;
  /** Identifiers another source wrote (it matched this row). */
  foreignIdentifiers: number;
  /** Ingest bindings of another source routed to this row. */
  foreignBindings: number;
}

export type PurgeSkipReason =
  | 'submitted'
  | 'merged'
  | 'merge-survivor'
  | 'human-child'
  | 'proposal'
  | 'saved'
  | 'claim'
  | 'monitored'
  | 'human-revision'
  | 'other-source';

/** Null when the row may be deleted; otherwise the first reason it may not. */
export function purgeSkipReason(f: PurgeFacts): PurgeSkipReason | null {
  if (f.submittedById) return 'submitted';
  if (f.mergedIntoId) return 'merged';
  if (f.mergedFrom > 0) return 'merge-survivor';
  if (f.humanChildren > 0) return 'human-child';
  if (f.proposals > 0) return 'proposal';
  if (f.saves > 0) return 'saved';
  if (f.claims > 0) return 'claim';
  if (f.monitors > 0) return 'monitored';
  if (f.humanRevisions > 0) return 'human-revision';
  if (f.foreignChildren > 0 || f.foreignIdentifiers > 0 || f.foreignBindings > 0) return 'other-source';
  return null;
}

/** Identifier `source` values that are the Wikidata ingest itself. */
export const WIKIDATA_IDENTIFIER_SOURCES = ['WIKIDATA', 'BACKFILL'] as const;

/** The QID a WIKIDATA company row is keyed on, as the SPARQL result names it. */
export function qidOfEntityUri(uri: string): string | null {
  const m = /\/entity\/(Q[1-9]\d*)$/.exec(uri);
  return m ? m[1]! : null;
}

const CHILDREN = ['FundingRound', 'PersonRole', 'InvestorHolding', 'AcquisitionDeal', 'ExitEvent'] as const;

const sumOver = (pred: string) =>
  Prisma.raw(
    CHILDREN.map((t) => `(SELECT count(*) FROM "${t}" x WHERE x."companyId" = c.id AND ${pred})`).join(' + '),
  );

/** One query: the facts for each candidate id. */
export function purgeFactsSql(ids: string[]): Prisma.Sql {
  const ownSources = Prisma.join(WIKIDATA_IDENTIFIER_SOURCES.map((s) => Prisma.sql`${s}`));
  return Prisma.sql`
    SELECT c.id,
           c."submittedById",
           c."mergedIntoId",
           (SELECT count(*) FROM "Company" m WHERE m."mergedIntoId" = c.id)::int AS "mergedFrom",
           (${sumOver('x."externalSource" IS NULL')}
             + (SELECT count(*) FROM "DiversitySignal" d WHERE d."companyId" = c.id))::int AS "humanChildren",
           (${sumOver(`x."externalSource" IS NOT NULL AND x."externalSource" <> 'WIKIDATA'`)})::int AS "foreignChildren",
           (SELECT count(*) FROM "ChangeProposal" p WHERE p."companyId" = c.id)::int AS proposals,
           (SELECT count(*) FROM "SavedCompany" s WHERE s."companyId" = c.id)::int AS saves,
           (SELECT count(*) FROM "CompanyClaim" k WHERE k."companyId" = c.id)::int AS claims,
           ((SELECT count(*) FROM "MonitorEvent" e WHERE e."companyId" = c.id)
             + (SELECT count(*) FROM "MonitorSeenCompany" e WHERE e."companyId" = c.id))::int AS monitors,
           (SELECT count(*) FROM "Revision" r WHERE r."companyId" = c.id AND r.actor <> 'INGEST')::int AS "humanRevisions",
           (SELECT count(*) FROM "EntityIdentifier" i
             WHERE i."entityType" = 'company' AND i."entityId" = c.id
               AND i.source NOT IN (${ownSources}))::int AS "foreignIdentifiers",
           (SELECT count(*) FROM "CompanyIngestBinding" b
             WHERE b."companyId" = c.id AND b.source <> 'WIKIDATA')::int AS "foreignBindings"
      FROM "Company" c
     WHERE c.id = ANY(${ids}::text[])
  `;
}

/** Every citation on the companies or any of their child rows. */
export function deleteCitationsSql(ids: string[]): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM "Citation" ct
     WHERE (ct."entityType" = 'company' AND ct."entityId" = ANY(${ids}::text[]))
        OR (ct."entityType" = 'round' AND ct."entityId" IN (SELECT id FROM "FundingRound" WHERE "companyId" = ANY(${ids}::text[])))
        OR (ct."entityType" = 'person' AND ct."entityId" IN (SELECT id FROM "PersonRole" WHERE "companyId" = ANY(${ids}::text[])))
        OR (ct."entityType" = 'investor' AND ct."entityId" IN (SELECT id FROM "InvestorHolding" WHERE "companyId" = ANY(${ids}::text[])))
        OR (ct."entityType" = 'acquisition' AND ct."entityId" IN (SELECT id FROM "AcquisitionDeal" WHERE "companyId" = ANY(${ids}::text[])))
        OR (ct."entityType" = 'exit' AND ct."entityId" IN (SELECT id FROM "ExitEvent" WHERE "companyId" = ANY(${ids}::text[])))
        OR (ct."entityType" = 'diversity' AND ct."entityId" IN (SELECT id FROM "DiversitySignal" WHERE "companyId" = ANY(${ids}::text[])))
        OR (ct."entityType" = 'companyApp' AND ct."entityId" IN (SELECT id FROM "CompanyApp" WHERE "companyId" = ANY(${ids}::text[])))
        OR (ct."entityType" = 'companyTechnology' AND ct."entityId" IN (
              SELECT t.id FROM "CompanyTechnology" t
                JOIN "CompanyWebsiteScan" s ON s.id = t."scanId"
               WHERE s."companyId" = ANY(${ids}::text[])))
  `;
}
