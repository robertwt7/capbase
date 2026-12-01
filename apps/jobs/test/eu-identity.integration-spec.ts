/**
 * The EU ingestion identity rules against a REAL PostgreSQL, through real
 * `IngestService` writes with in-memory sources built by the real parsers:
 *
 *  - one company, three sources: CORDIS (PIC + a VAT-derived SIREN, a EUR
 *    grant), GLEIF (LEI + RA000189 SIREN) and SIRENE (the SIREN) give ONE row;
 *  - same name, two entities: two SIRENs never combine (a name candidate at most);
 *  - conflicting identifiers: an LEI naming row A and a SIREN naming row B is
 *    held (a REVIEW_REQUIRED binding and an `identifier` merge candidate);
 *  - a re-run of all three writes nothing;
 *  - `registryOnly`: the SIRENE-only rows are flagged, the CORDIS-joined row is
 *    not, and an approved round lifts a flagged row on a scoped refresh.
 *
 * Run through `make test-eu-identity-integration`, which creates a task-owned
 * `capbase_repair_test_<pid>` database, migrates it, runs this suite and drops
 * it. The suite refuses any other database name. Synthetic records only.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { ConfigService } from '@nestjs/config';
import { refreshRegistryOnly } from '@repo/db';
import { Client } from 'pg';

import { IngestService } from '../src/ingest/ingest.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { CordisAggregator } from '../src/sources/cordis/cordis.parser';
import { emptyGleifStats, keepGleifRow } from '../src/sources/gleif/gleif.parser';
import type { IngestionSource, NormalizedRecord } from '../src/sources/ingestion-source';
import { keepUnit, toRecord as sireneRecord } from '../src/sources/sirene/sirene.parser';
import type { CsvRow } from '../src/util/csv';

const URL = process.env.REPAIR_TEST_DATABASE_URL ?? '';
const DB_NAME = URL ? new globalThis.URL(URL).pathname.slice(1) : '';
if (!/^capbase_repair_test_\w+$/.test(DB_NAME)) {
  throw new Error('REPAIR_TEST_DATABASE_URL must name a task-owned capbase_repair_test_* database (use make test-eu-identity-integration)');
}

let admin: Client;
let prisma: PrismaService;
let config: ConfigService;
const sql = async <T = Record<string, unknown>>(q: string, params: unknown[] = []) => (await admin.query(q, params)).rows as T[];

// Checksum-valid identifiers (verified in identifiers.spec.ts).
const SIREN_JOINED = '319632790'; // FR32319632790
const SIREN_A = '542051180';
const SIREN_B = '356000000';
const SIREN_CONFLICT = '552081317';
const LEI_JOINED = 'HWUPKR0MPOU8FGXBT394';
const LEI_CONFLICT = '5493001KJTIIGC8Y1R12';
const PIC = '999999999';

/** 1.10 USD per EUR. */
const fx = { usdPer: (c: string) => (c === 'EUR' ? 1.1 : null) };

function cordisRecords(): NormalizedRecord[] {
  const a = new CordisAggregator(fx);
  a.startProgramme('HORIZON');
  a.addProject({ id: '101190001', acronym: 'EUJOIN', startDate: '2024-03-01', ecSignatureDate: '', fundingScheme: 'HORIZON-EIC-ACC' });
  a.addParticipation({
    projectID: '101190001',
    organisationID: PIC,
    vatNumber: `FR32${SIREN_JOINED}`,
    name: 'JOINT TEST SAS',
    SME: 'true',
    activityType: 'PRC',
    city: 'LYON',
    country: 'FR',
    organizationURL: '',
    ecContribution: '2500000',
    netEcContribution: '2500000',
  });
  return a.records();
}

const gleifRow = (lei: string, siren: string, name: string): CsvRow => ({
  LEI: lei,
  'Entity.LegalName': name,
  'Entity.LegalAddress.City': 'LYON',
  'Entity.LegalAddress.Country': 'FR',
  'Entity.LegalJurisdiction': 'FR',
  'Entity.RegistrationAuthority.RegistrationAuthorityID': 'RA000189',
  'Entity.RegistrationAuthority.RegistrationAuthorityEntityID': siren,
  'Entity.EntityCategory': 'GENERAL',
  'Entity.EntityCreationDate': '2011-04-05T00:00:00+02:00',
  'Registration.RegistrationStatus': 'ISSUED',
});

const unitRow = (siren: string, name: string): CsvRow => ({
  siren,
  statutDiffusionUniteLegale: 'O',
  unitePurgeeUniteLegale: '',
  dateCreationUniteLegale: '2011-04-05',
  sigleUniteLegale: '',
  trancheEffectifsUniteLegale: '22',
  etatAdministratifUniteLegale: 'A',
  denominationUniteLegale: name,
  categorieJuridiqueUniteLegale: '5710',
  activitePrincipaleUniteLegale: '62.01Z',
  nomenclatureActivitePrincipaleUniteLegale: 'NAFRev2',
  nicSiegeUniteLegale: '00011',
});

/** GLEIF through its real keep rule, against the crosswalk ingest hands it. */
function gleifSource(rows: CsvRow[]): IngestionSource {
  return {
    name: 'GLEIF',
    usesKnownIdentifiers: true,
    fetch: async (opts) =>
      rows.map((r) => keepGleifRow(r, opts.knownIdentifiers ?? new Map(), emptyGleifStats())).filter((r): r is NormalizedRecord => r !== null),
  };
}

/** SIRENE through its real keep rule, streamed like the real source. */
function sireneSource(rows: CsvRow[]): IngestionSource {
  return {
    name: 'SIRENE',
    usesKnownIdentifiers: true,
    fetch: async () => [],
    stream: async function* (opts) {
      const known = opts.knownIdentifiers?.get('SIREN') ?? new Set<string>();
      const drops = { soleTrader: 0, purged: 0, noName: 0 };
      const records = rows.map((r) => keepUnit(r, known, drops)).filter((u) => u !== null).map((u) => sireneRecord(u!));
      yield { records };
    },
  };
}

/** A non-EU record holding an LEI, to set up the conflict (a Wikidata-like row). */
function leiHolder(): IngestionSource {
  return {
    name: 'WIKIDATA',
    fetch: async () => [
      {
        source: 'WIKIDATA',
        companyExternalId: 'Q999999901',
        company: {
          name: 'Conflict Holding',
          hq: 'France',
          foundedYear: 0,
          industry: [],
          stage: 'Seed',
          totalRaisedUsd: 0,
          countryCode: 'FR',
          identifiers: [
            { scheme: 'WIKIDATA', value: 'Q999999901' },
            { scheme: 'LEI', value: LEI_CONFLICT },
          ],
        },
      },
    ],
  };
}

function service(): IngestService {
  return new IngestService(
    prisma,
    [
      leiHolder(),
      { name: 'CORDIS', fetch: async () => cordisRecords() },
      gleifSource([
        gleifRow(LEI_JOINED, SIREN_JOINED, 'JOINT TEST SAS'),
        gleifRow(LEI_CONFLICT, SIREN_CONFLICT, 'CONFLICT SA'),
      ]),
      sireneSource([
        unitRow(SIREN_JOINED, 'JOINT TEST SAS'),
        unitRow(SIREN_A, 'DOUBLE NOM SAS'),
        unitRow(SIREN_B, 'DOUBLE NOM SAS'),
        unitRow(SIREN_CONFLICT, 'CONFLICT SA'),
      ]),
    ],
    config,
  );
}

const RUN = { days: 1, limit: 1000 };
/** Run order as the first rollout's tail: GLEIF's second pass after the
 *  register, so the register's own rows exist for it to join (or conflict with). */
const runAll = async (svc: IngestService) => {
  for (const source of ['WIKIDATA', 'CORDIS', 'SIRENE', 'GLEIF']) await svc.run({ ...RUN, sources: [source] });
};

const companyByIdentifier = async (scheme: string, value: string) =>
  (await sql<{ entityId: string }>(`SELECT "entityId" FROM "EntityIdentifier" WHERE scheme = $1 AND value = $2 AND "entityType" = 'company'`, [scheme, value]))[0]
    ?.entityId;

const snapshot = async () => {
  const [c] = await sql<{ companies: string; rounds: string; identifiers: string; revisions: string; candidates: string; bindings: string }>(
    `SELECT (SELECT count(*) FROM "Company") AS companies,
            (SELECT count(*) FROM "FundingRound") AS rounds,
            (SELECT count(*) FROM "EntityIdentifier") AS identifiers,
            (SELECT count(*) FROM "Revision") AS revisions,
            (SELECT count(*) FROM "MergeCandidate") AS candidates,
            (SELECT count(*) FROM "CompanyIngestBinding") AS bindings`,
  );
  return c;
};

let conflictSvc: IngestService;

beforeAll(async () => {
  admin = new Client({ connectionString: URL });
  await admin.connect();
  config = { get: (k: string) => (k === 'DATABASE_URL' ? URL : undefined), getOrThrow: () => URL } as unknown as ConfigService;
  prisma = new PrismaService(config);
  conflictSvc = service();
  await runAll(conflictSvc);
}, 180_000);

afterAll(async () => {
  await prisma?.$disconnect();
  await admin?.end();
});

describe('EU identity', () => {
  it('one company, three sources: PIC, LEI and SIREN on one row, the grant in EUR, FR', async () => {
    const byPic = await companyByIdentifier('PIC', PIC);
    expect(byPic).toBeDefined();
    expect(await companyByIdentifier('SIREN', SIREN_JOINED)).toBe(byPic);
    expect(await companyByIdentifier('LEI', LEI_JOINED)).toBe(byPic);

    const [row] = await sql<{ countryCode: string; externalSource: string; hq: string; legalName: string; founded: number }>(
      `SELECT "countryCode", "externalSource", hq, "legalName", founded FROM "Company" WHERE id = $1`,
      [byPic],
    );
    expect(row).toMatchObject({ countryCode: 'FR', externalSource: 'CORDIS', legalName: 'JOINT TEST SAS' });
    // GLEIF / SIRENE filled the blank founding year.
    expect(row!.founded).toBe(2011);

    const rounds = await sql<{ currency: string; amountLocal: string; amountUsd: string; kind: string; name: string }>(
      `SELECT currency, "amountLocal"::text AS "amountLocal", "amountUsd"::text AS "amountUsd", kind, name FROM "FundingRound" WHERE "companyId" = $1`,
      [byPic],
    );
    expect(rounds).toEqual([
      { currency: 'EUR', amountLocal: '2500000', amountUsd: '2750000', kind: 'Grant', name: 'Horizon Europe grant — EIC Accelerator' },
    ]);
    const [{ n }] = await sql<{ n: string }>(`SELECT count(*) AS n FROM "Company" WHERE "legalName" = 'JOINT TEST SAS' OR name = 'Joint Test SAS'`);
    expect(n).toBe('1');
  });

  it('same name, two entities: two SIRENs give two rows and at most a name candidate', async () => {
    const a = await companyByIdentifier('SIREN', SIREN_A);
    const b = await companyByIdentifier('SIREN', SIREN_B);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
    const pairs = await sql<{ signal: string }>(
      `SELECT signal FROM "MergeCandidate" WHERE "entityType" = 'company' AND ("leftId" IN ($1, $2) AND "rightId" IN ($1, $2))`,
      [a, b],
    );
    expect(pairs.length).toBeLessThanOrEqual(1);
    for (const p of pairs) expect(p.signal).toBe('name');
  });

  it('conflicting identifiers: held, with a REVIEW_REQUIRED binding and an identifier candidate', async () => {
    const holder = await companyByIdentifier('LEI', LEI_CONFLICT);
    const registerRow = await companyByIdentifier('SIREN', SIREN_CONFLICT);
    expect(holder).toBeDefined();
    expect(registerRow).toBeDefined();
    expect(holder).not.toBe(registerRow);

    // GLEIF wrote neither identifier across: the LEI stays on the holder only.
    const leiRows = await sql(`SELECT 1 FROM "EntityIdentifier" WHERE scheme = 'SIREN' AND "entityId" = $1`, [holder]);
    expect(leiRows).toHaveLength(0);

    const [binding] = await sql<{ status: string }>(
      `SELECT status FROM "CompanyIngestBinding" WHERE source = 'GLEIF' AND "sourceCompanyId" = $1`,
      [LEI_CONFLICT],
    );
    expect(binding?.status).toBe('REVIEW_REQUIRED');
    const [pair] = await sql<{ signal: string }>(
      `SELECT signal FROM "MergeCandidate" WHERE "entityType" = 'company' AND "leftId" IN ($1, $2) AND "rightId" IN ($1, $2)`,
      [holder, registerRow],
    );
    expect(pair?.signal).toBe('identifier');
  });

  it('a re-run of all three writes nothing', async () => {
    const before = await snapshot();
    await runAll(service());
    expect(await snapshot()).toEqual(before);
  });

  it('flags the SIRENE-only rows registry-only, not the CORDIS-joined row', async () => {
    const flags = await sql<{ id: string; registryOnly: boolean }>(`SELECT id, "registryOnly" FROM "Company"`);
    const flag = (id: string | undefined) => flags.find((f) => f.id === id)?.registryOnly;
    expect(flag(await companyByIdentifier('PIC', PIC))).toBe(false);
    expect(flag(await companyByIdentifier('SIREN', SIREN_A))).toBe(true);
    expect(flag(await companyByIdentifier('SIREN', SIREN_B))).toBe(true);
    expect(flag(await companyByIdentifier('LEI', LEI_CONFLICT))).toBe(false);
  });

  it('an approved round lifts a registry-only row on the scoped refresh; a second refresh writes 0', async () => {
    const a = (await companyByIdentifier('SIREN', SIREN_A))!;
    const b = (await companyByIdentifier('SIREN', SIREN_B))!;
    await sql(
      `INSERT INTO "FundingRound" (id, "companyId", name, date, "amountUsd", "moderationStatus", "updatedAt")
       VALUES ('eu-round-1', $1, 'Seed', DATE '2025-01-01', 1000000, 'APPROVED', now())`,
      [a],
    );
    expect(await refreshRegistryOnly(prisma, { companyIds: [a] })).toBe(1);
    const [row] = await sql<{ registryOnly: boolean }>(`SELECT "registryOnly" FROM "Company" WHERE id = $1`, [a]);
    expect(row!.registryOnly).toBe(false);
    // Scoped: the other flagged row is untouched; an empty scope writes nothing.
    const [other] = await sql<{ registryOnly: boolean }>(`SELECT "registryOnly" FROM "Company" WHERE id = $1`, [b]);
    expect(other!.registryOnly).toBe(true);
    expect(await refreshRegistryOnly(prisma, { companyIds: [] })).toBe(0);
    expect(await refreshRegistryOnly(prisma)).toBe(0);
  });
});
