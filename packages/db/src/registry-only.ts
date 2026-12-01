import { REGISTER_SCHEMES } from '@repo/api';

import { Prisma, type PrismaClient } from './generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** The ingest sources that are company registers: a row they created says only
 *  that a legal entity exists. */
export const REGISTRY_SOURCES = ['COMPANIES_HOUSE', 'SIRENE', 'BRREG'] as const;

/** Identifier schemes that add nothing to a register row: the registers'
 *  own numbers, the LEI (a register crosswalk) and the domain. Any other scheme
 *  (a Wikidata QID, a CIK, a CORDIS PIC, a partner id) is a second source. */
export const REGISTRY_ONLY_SCHEMES: readonly string[] = [...REGISTER_SCHEMES, 'LEI', 'DOMAIN'];

/** What to recompute. Omitted → every company. */
export interface RegistryOnlyScope {
  companyIds?: string[];
}

/**
 * Recompute `Company.registryOnly`: created by a register (`REGISTRY_SOURCES`)
 * and holding no APPROVED round, person role, investor holding, acquisition,
 * exit, diversity signal or change proposal, and no company identifier outside
 * `REGISTRY_ONLY_SCHEMES`. Any approved fact lifts it, on the next refresh.
 *
 * One set-based UPDATE that writes only rows whose value changed, so a re-run
 * on unchanged data writes 0. A non-register row short-circuits to false in the
 * CASE (no child probe). Returns the number of rows written.
 */
export async function refreshRegistryOnly(db: Db, scope?: RegistryOnlyScope): Promise<number> {
  const ids = scope ? [...new Set((scope.companyIds ?? []).filter(Boolean))] : null;
  // An empty scope recomputes nothing — never everyone.
  if (ids && ids.length === 0) return 0;
  return db.$executeRaw(registryOnlySql(ids));
}

function registryOnlySql(ids: string[] | null): Prisma.Sql {
  const sources = Prisma.join(REGISTRY_SOURCES.map((s) => Prisma.sql`${s}`));
  const schemes = Prisma.join(REGISTRY_ONLY_SCHEMES.map((s) => Prisma.sql`${s}`));
  const approved = (table: string) =>
    Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(`"${table}"`)} x
                        WHERE x."companyId" = t.id AND x."moderationStatus" = 'APPROVED')`;
  const scoped = ids ? Prisma.sql`AND t.id = ANY(${ids}::text[])` : Prisma.empty;
  return Prisma.sql`
    UPDATE "Company" c
       SET "registryOnly" = v.flag
      FROM (
        SELECT t.id,
               CASE WHEN t."externalSource" IN (${sources}) THEN NOT (
                      ${approved('FundingRound')}
                   OR ${approved('PersonRole')}
                   OR ${approved('InvestorHolding')}
                   OR ${approved('AcquisitionDeal')}
                   OR ${approved('ExitEvent')}
                   OR ${approved('DiversitySignal')}
                   OR ${approved('ChangeProposal')}
                   OR EXISTS (SELECT 1 FROM "EntityIdentifier" e
                               WHERE e."entityType" = 'company' AND e."entityId" = t.id
                                 AND e.scheme NOT IN (${schemes}))
                    )
                    ELSE false
               END AS flag
          FROM "Company" t
         WHERE TRUE ${scoped}
      ) v
     WHERE c.id = v.id
       AND c."registryOnly" IS DISTINCT FROM v.flag
  `;
}
