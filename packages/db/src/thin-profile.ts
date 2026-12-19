import { Prisma, type PrismaClient } from './generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** Identifier schemes that mark a company as notable on their own: a Wikidata
 *  item, or a stock ticker. */
export const SUBSTANTIVE_SCHEMES: readonly string[] = ['WIKIDATA', 'TICKER'];

/** What to recompute. Omitted → every company. */
export interface ThinProfileScope {
  companyIds?: string[];
}

/**
 * Recompute `Company.thinProfile`: a company with no public substance beyond a
 * listing. A company is substantive (not thin) when any of these holds:
 * contributed by a person (`externalSource` null), a total raised (grants are
 * never counted in it), an APPROVED non-grant round, investor holding,
 * acquisition, exit or change proposal, or an identifier in
 * `SUBSTANTIVE_SCHEMES`. Grants alone, people alone and a
 * register entry do not count: for a signed-out visitor (and a crawler) the
 * page would be a name, a stock sentence and a sign-in prompt. Any of those
 * facts lifts the flag on the next refresh.
 *
 * Migration `company_thin_profile` only adds the column (default false, i.e.
 * indexable); the first run of this function fills it. One set-based UPDATE that writes only rows whose value changed, so a
 * re-run on unchanged data writes 0. Returns the number of rows written.
 */
export async function refreshThinProfile(db: Db, scope?: ThinProfileScope): Promise<number> {
  const ids = scope ? [...new Set((scope.companyIds ?? []).filter(Boolean))] : null;
  // An empty scope recomputes nothing — never everyone.
  if (ids && ids.length === 0) return 0;
  return db.$executeRaw(thinProfileSql(ids));
}

function thinProfileSql(ids: string[] | null): Prisma.Sql {
  const schemes = Prisma.join(SUBSTANTIVE_SCHEMES.map((s) => Prisma.sql`${s}`));
  const approved = (table: string, extra: Prisma.Sql = Prisma.empty) =>
    Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(`"${table}"`)} x
                        WHERE x."companyId" = t.id AND x."moderationStatus" = 'APPROVED' ${extra})`;
  const scoped = ids ? Prisma.sql`AND t.id = ANY(${ids}::text[])` : Prisma.empty;
  return Prisma.sql`
    UPDATE "Company" c
       SET "thinProfile" = v.flag
      FROM (
        SELECT t.id,
               NOT (
                    t."externalSource" IS NULL
                 OR t."totalRaisedUsd" > 0
                 OR ${approved('FundingRound', Prisma.sql`AND x."kind" <> 'Grant'`)}
                 OR ${approved('InvestorHolding')}
                 OR ${approved('AcquisitionDeal')}
                 OR ${approved('ExitEvent')}
                 OR ${approved('ChangeProposal')}
                 OR EXISTS (SELECT 1 FROM "EntityIdentifier" e
                             WHERE e."entityType" = 'company' AND e."entityId" = t.id
                               AND e.scheme IN (${schemes}))
               ) AS flag
          FROM "Company" t
         WHERE TRUE ${scoped}
      ) v
     WHERE c.id = v.id
       AND c."thinProfile" IS DISTINCT FROM v.flag
  `;
}
