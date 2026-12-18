import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CLAIM_CONFIRM_INTERVAL_HOURS,
  DEFAULT_FEATURED_LIMIT,
  DEFAULT_PAGE_SIZE,
  SITEMAP_PAGE_SIZE,
  STAGES,
  VERTICAL_PAGE_MIN_COMPANIES,
  VERTICAL_STAGE_PREVIEW,
  fieldGate,
  gateLimit,
  gateView,
  canViewCompanyHistory,
  normalizeDomain,
  partnerVisible,
  publicIngestLabel,
  sectionPartnerRows,
  type CitableType,
  type Citation,
  type Company,
  type CompanyAccess,
  type CompanyDetailResponse,
  type CompanyEditFields,
  type CompanyHistoryResponse,
  type CompanyDirectoryPage,
  type CompanyListQuery,
  type CompanyScreenContext,
  type CompanySlugEntry,
  type CountryFacet,
  type EntityIdentifierRef,
  type FeaturedCompaniesResponse,
  type GatePolicy,
  type GatedSection,
  type InvestorScope,
  type MatchedRound,
  type Revision,
  type RevisionAction,
  type RevisionActor,
  type Role,
  type RoundKind,
  type Stage,
  type Vertical,
  type VerticalMarketResponse,
  type VerticalSource,
  type VerticalStageGroup,
  type VerticalStat,
  type ViewerAccess,
  resolveRoundWindow,
  screenApplied,
  sectionFiltersNeedLookup,
  validateCompanyScreen,
} from '@repo/api';
import { explainVerticals } from '@repo/api/domain/vertical-map';
import type { Company as DbCompany, Prisma } from '@repo/db';
import {
  COMPANY_BLANKS,
  ROUND_BLANKS,
  directoryFilters,
  gateFields,
  gateRowFields,
  listAccessFor,
  maskFields,
  publicRowsWhere,
  stubFor,
  takeFor,
  visibleRoundInvestors,
} from '../gate/gate';
import { GatePolicyService } from '../gate/gate-policy.service';
import { activeClaimId, activeClaimsOn } from '../claims/active-claim';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { toFacets } from '../prisma/country-facets';
import { MAX_MERGE_HOPS, PUBLIC_COMPANY } from '../prisma/public-filters';
import { resolveInvestorSurvivor, type InvestorSurvivor } from '../prisma/merge-chain';
import { toCitation } from '../provenance/citation.mapper';
import { toEntityIdentifiers } from '../provenance/identifier.mapper';
import { loadCompanyTechnology } from './company-technology.reader';
import { INVESTOR_LINK_CAP, companyScreenWhere, investorLinkReads, roundCriteriaWhere } from './company-screen';
import { toCompany, toCompanyEditFields } from './company.mapper';
import { CreateCompanyDto } from './dto/create-company.dto';
import {
  CreateAcquisitionDto,
  CreateDiversityDto,
  CreateExitDto,
  CreateFundingRoundDto,
  CreateInvestorDto,
  CreatePersonDto,
} from './dto/contributions.dto';
import { CreateChangeProposalDto } from './dto/create-proposal.dto';

/**
 * The child sections one viewer may receive, as a Prisma include: each section
 * filtered to rows this viewer may see (the partner's rows only when the
 * section's partner audience is met) and capped at its gate limit in the query
 * itself, so a gated row is never even loaded.
 */
function approvedChildren(access: ViewerAccess, policy: GatePolicy) {
  const visible = (section: Parameters<typeof publicRowsWhere>[2]) => ({
    moderationStatus: 'APPROVED' as const,
    ...publicRowsWhere(access, policy, section),
  });
  const take = (section: Parameters<typeof gateLimit>[0]) => takeFor(gateLimit(section, access, policy));
  return {
    rounds: {
      where: visible('companyRounds'),
      include: { investors: { where: visibleRoundInvestors(access, policy) } },
      orderBy: { date: 'asc' as const },
      take: take('companyRounds'),
    },
    people: {
      where: visible('companyPeople'),
      // The deduplicated human, so each card can link to their profile. The
      // tombstone and suppression columns come too: `toPerson` links only a live,
      // unsuppressed person, and a suppressed one keeps the name the filing
      // published — that is what the citation attests — without a link.
      include: {
        person: { select: { slug: true, mergedIntoId: true, suppressedAt: true } },
      },
      take: take('companyPeople'),
    },
    investors: {
      where: visible('companyInvestors'),
      // The linked firm's slug turns each card into a link to its profile, and
      // its name is what the card shows (the name that profile carries).
      include: { investor: { select: { slug: true, name: true, moderationStatus: true } } },
      // Most rounds recorded first, so a capped preview shows the most active
      // backers rather than an arbitrary two. A company's holdings are few and
      // already narrowed by the (companyId) index, so the sort is trivial.
      orderBy: [{ rounds: 'desc' as const }, { name: 'asc' as const }, { id: 'asc' as const }],
      take: take('companyInvestors'),
    },
    acquisitions: {
      where: visible('companyAcquisitions'),
      orderBy: { date: 'asc' as const },
      take: take('companyAcquisitions'),
    },
    exits: {
      where: visible('companyExits'),
      orderBy: { date: 'asc' as const },
      take: take('companyExits'),
    },
    // Contribution-only (no ingest source writes it), so no provenance filter.
    diversity: {
      where: { moderationStatus: 'APPROVED' as const },
      take: take('companyDiversity'),
    },
  } satisfies Prisma.CompanyInclude;
}

/** Every Company field a partner-only stub withholds: all of them but the
 *  identity, the prose (which follows its field policy — public by default)
 *  and — unless the partner wrote it — the logo domain. */
const STUB_HIDDEN = [
  'websiteUrl',
  'linkedinUrl',
  'twitterUrl',
  'legalName',
  'operatingStatus',
  'companyType',
  'primarySector',
  'countryCode',
  'hq',
  'founded',
  'headcount',
  'industry',
  'verticals',
  'status',
  'stage',
  'totalRaisedUsd',
  'lastValuationUsd',
];

/** What a signed-out viewer gets for a company only the partner knows: its
 *  identity, the prose its field policy allows and (via `access.totals`)
 *  counts — no other facts, rows or citations. */
function companyStub(row: DbCompany, access: ViewerAccess, policy: GatePolicy): Company {
  const hidden = row.partnerFields.includes('domain') ? [...STUB_HIDDEN, 'domain'] : STUB_HIDDEN;
  const gated = gateFields('company', toCompany(row), row.partnerFields, access, policy, COMPANY_BLANKS);
  const company = maskFields(gated, hidden, COMPANY_BLANKS);
  delete company.financials;
  return {
    ...company,
    partnerOnly: true,
    rounds: [],
    people: [],
    investors: [],
    acquisitions: [],
    exits: [],
    diversity: [],
  };
}

const dateOnly = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * Where each of the gated company's verticals came from. In memory over the row's own labels
 * (≤ 4), no query. Gating ran first, so a masked `verticals` yields `[]`; and a source label is
 * withheld whenever `industry` is masked, so the tooltip never discloses a label the viewer may
 * not read.
 */
function verticalSourcesOf(company: Company, row: DbCompany): VerticalSource[] {
  const sources = explainVerticals(company.verticals, row.industry, row.partnerFields.includes('industry'));
  if (!company.masked?.includes('industry')) return sources;
  return sources.map(({ vertical, scheme }) => ({ vertical, scheme }));
}

/** The sections the screening filters match on. */
const SCREEN_SECTIONS: readonly GatedSection[] = ['companyRounds', 'companyInvestors'];

const money = (v: number | null | undefined): bigint | null =>
  v === null || v === undefined ? null : BigInt(v);

// Field-level equality for proposal diffs (arrays = element-wise, i.e. `industry`).
const sameValue = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((v, i) => v === b[i])
    : a === b;

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((v) => b.includes(v));

/** How many top-scored companies the landing page samples from. Large enough that
    consecutive visits see different faces, small enough that every face is notable. */
const FEATURED_POOL = 120;
/** The pool is a full-table aggregate; recompute it at most this often. */
const FEATURED_POOL_TTL_MS = 15 * 60_000;

/** The country facet is a full-table GROUP BY that only moves when an ingest
 *  runs; recompute it at most this often, like the featured pool. */
const COUNTRY_FACET_TTL_MS = 15 * 60_000;

/** Fisher–Yates; returns a new array. */
const shuffled = <T>(items: readonly T[], random = Math.random): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};

/** Non-empty stored prose, matching the sitemap's SQL (ingest already trims it). */
const hasProse = (row: { oneLiner: string; description: string }): boolean =>
  row.oneLiner !== '' || row.description !== '';

/** Some funding on record: an approved round or investor holding (partner rows
 *  included — counts are public), or a total raised. A profile with none is a
 *  name and a blurb to a search engine; hundreds of thousands of those read as
 *  a thin, auto-generated site, so they stay live but `noindex, follow`. */
const HAS_FUNDING = {
  OR: [
    { totalRaisedUsd: { gt: 0 } },
    { rounds: { some: { moderationStatus: 'APPROVED' } } },
    { investors: { some: { moderationStatus: 'APPROVED' } } },
  ],
} satisfies Prisma.CompanyWhereInput;

/** `HAS_FUNDING` over a loaded row and its section totals (every approved row,
 *  whatever the viewer), so `indexable` never depends on the policy. */
const hasFunding = (row: { totalRaisedUsd: bigint }, totals: { rounds: number; investors: number }): boolean =>
  row.totalRaisedUsd > 0n || totals.rounds > 0 || totals.investors > 0;

/** Every public-record company, plus partner-only companies with public prose —
 *  minus thin register-only profiles (`registryOnly`: a Companies House /
 *  SIRENE / Brønnøysund row holding nothing else) and any profile with no
 *  funding on record (`HAS_FUNDING`). The detail response's `indexable`
 *  applies the same rule. */
const SITEMAP_COMPANY = {
  ...PUBLIC_COMPANY,
  registryOnly: false,
  AND: [
    { OR: [{ partnerOnly: false }, { oneLiner: { not: '' } }, { description: { not: '' } }] },
    HAS_FUNDING,
  ],
} satisfies Prisma.CompanyWhereInput;

@Injectable()
export class CompaniesService {
  private featuredPool: { ids: string[]; partnerOnly: Set<string>; expiresAt: number } | null = null;
  private countryFacet: { items: CountryFacet[]; expiresAt: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly gatePolicy: GatePolicyService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /**
   * A random sample of popular, well-documented companies for the landing page.
   *
   * There is no page-view tracking, so "popular" is read from what the data
   * already says about a company: people saving it (the one direct interest
   * signal), named investors (notable companies are the ones whose cap tables
   * are public — Wikidata P1951, S-1 tables), recent priced rounds, and a known
   * valuation. The top `FEATURED_POOL` by that score are cached, then each call
   * draws a fresh shuffle, so the window rotates without ever showing an
   * obscure shell filer. A domain is required so every row carries a logo.
   *
   * The viewer's gate state rides along (as on the detail read) so the landing
   * page can decide how much to blur without a second request. The rows
   * themselves are never truncated — directory rows are public — but a
   * signed-out viewer draws only from the pool's public-record companies, with
   * partner-written values masked.
   */
  async findFeatured(
    limit = DEFAULT_FEATURED_LIMIT,
    viewer?: { id: string; role: Role },
  ): Promise<FeaturedCompaniesResponse> {
    const policy = this.gatePolicy.current();
    const [pool, access] = await Promise.all([
      this.loadFeaturedPool(),
      this.users.accessFor(viewer),
    ]);
    const ids = partnerVisible(access) ? pool.ids : pool.ids.filter((id) => !pool.partnerOnly.has(id));
    const pick = shuffled(ids).slice(0, limit);
    if (pick.length === 0) return { items: [], access };
    const rows = await this.prisma.company.findMany({
      where: { id: { in: pick }, ...PUBLIC_COMPANY },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items = pick.flatMap((id) => {
      const row = byId.get(id);
      return row ? [gateFields('company', toCompany(row), row.partnerFields, access, policy, COMPANY_BLANKS)] : [];
    });
    return { items, access };
  }

  private async loadFeaturedPool(): Promise<{ ids: string[]; partnerOnly: Set<string> }> {
    if (this.featuredPool && this.featuredPool.expiresAt > Date.now()) {
      return this.featuredPool;
    }
    // Each signal is capped so one firehose company (hundreds of Form D
    // amendments, a 40-firm cap table) can't drown the rest of the score.
    const rows = await this.prisma.$queryRaw<{ id: string; partnerOnly: boolean }[]>`
      WITH saves AS (
        SELECT "companyId", COUNT(*)::int AS n FROM "SavedCompany" GROUP BY "companyId"
      ),
      holders AS (
        SELECT "companyId", COUNT(*)::int AS n FROM "InvestorHolding"
        WHERE "moderationStatus" = 'APPROVED' GROUP BY "companyId"
      ),
      rounds AS (
        SELECT "companyId", COUNT(*)::int AS n, MAX(date) AS latest FROM "FundingRound"
        WHERE "moderationStatus" = 'APPROVED' AND "kind" <> 'Grant' GROUP BY "companyId"
      )
      SELECT c.id, c."partnerOnly"
      FROM "Company" c
      LEFT JOIN saves s   ON s."companyId" = c.id
      LEFT JOIN holders h ON h."companyId" = c.id
      LEFT JOIN rounds r  ON r."companyId" = c.id
      WHERE c."moderationStatus" = 'APPROVED' AND c."mergedIntoId" IS NULL
        AND c.domain <> ''
      ORDER BY
        LEAST(COALESCE(s.n, 0), 20) * 5
          + LEAST(COALESCE(h.n, 0), 10) * 3
          + LEAST(COALESCE(r.n, 0), 5)
          + CASE WHEN r.latest >= NOW() - INTERVAL '18 months' THEN 4 ELSE 0 END
          + CASE WHEN c."lastValuationUsd" IS NOT NULL THEN 3 ELSE 0 END
          DESC,
        c."totalRaisedUsd" DESC,
        c.id
      LIMIT ${FEATURED_POOL}
    `;
    const pool = {
      ids: rows.map((r) => r.id),
      partnerOnly: new Set(rows.filter((r) => r.partnerOnly).map((r) => r.id)),
      expiresAt: Date.now() + FEATURED_POOL_TTL_MS,
    };
    this.featuredPool = pool;
    return pool;
  }

  /**
   * One page of approved companies, filtered/sorted server-side. A signed-out
   * viewer never sees a partner-only company. A value the field policy
   * withholds is masked, a filter on it is ignored (or, for a partner-gated
   * one, never matches a partner-written value) and a sort on it falls back to
   * name — each reported in `locked`. Sorting on a partner-gated value stays
   * over stored values: the rank is an accepted trade, never the value.
   */
  async findAllApproved(
    query: CompanyListQuery = {},
    viewer?: { id: string; role: Role },
  ): Promise<CompanyDirectoryPage> {
    // Cross-field rules (inverted ranges, mixed windows, unreal dates) the DTO
    // decorators can't express. Here, not in a controller, so the website and
    // `/v1` share it. The message names params only.
    const invalid = validateCompanyScreen(query);
    if (invalid) throw new BadRequestException(invalid);

    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const policy = this.gatePolicy.current();
    const applied = screenApplied(query);
    // A section-backed filter needs FULL section access, which for a USER
    // depends on their contribution — looked up only when one is applied and
    // the policy makes it matter, so a plain directory stays one query.
    const force =
      (applied.round || applied.investor) && sectionFiltersNeedLookup(policy, SCREEN_SECTIONS);
    const access = await listAccessFor(viewer, policy, 'company', (v) => this.users.accessFor(v), force);
    const { where, locked, dir, investorScope, investor, window, roundWhere } = await this.directoryWhere(query, access, policy);

    const sort = dir.sortLocked(query.sort) ? undefined : query.sort;
    const orderBy: Prisma.CompanyOrderByWithRelationInput =
      sort === 'raised'
        ? { totalRaisedUsd: 'desc' }
        : sort === 'valuation'
          ? { lastValuationUsd: { sort: 'desc', nulls: 'last' } }
          : { name: 'asc' };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.company.count({ where }),
      this.prisma.company.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const screenApplies =
      investorScope !== null || window !== null || roundWhere !== null ||
      (['raised', 'valuation', 'founded', 'headcount'] as const).some((k) => applied[k] && dir.use(k));
    const screen: CompanyScreenContext | null = screenApplies
      ? {
          investor: investor && investorScope ? { slug: investor.slug, name: investor.name, scope: investorScope } : null,
          investorNotFound: investorScope !== null && !investor,
          window: window ? { from: window.from ? dateOnly(window.from) : null, to: query.roundTo ?? null } : null,
          matches: roundWhere && rows.length ? await this.matchedRounds(rows, roundWhere, access, policy) : {},
        }
      : null;

    return {
      items: rows.map((row) => gateFields('company', toCompany(row), row.partnerFields, access, policy, COMPANY_BLANKS)),
      total,
      page,
      pageSize,
      locked,
      screen,
    };
  }

  /** One membership predicate for directory pages and monitored searches. */
  private async directoryWhere(query: CompanyListQuery, access: ViewerAccess, policy: GatePolicy, now = new Date()) {
    const applied = screenApplied(query);
    const signedOut = !partnerVisible(access);
    const dir = directoryFilters(policy, 'company', access, {
      sector: Boolean(query.sector),
      vertical: Boolean(query.vertical),
      stage: Boolean(query.stage),
      status: Boolean(query.status),
      country: Boolean(query.country),
      domain: query.domain !== undefined,
      ...applied,
    });
    const use = (param: string, value: unknown) => Boolean(value) && dir.use(param);
    const locked = { ...dir.locked, filters: [...dir.locked.filters], unlockBy: { ...dir.locked.unlockBy } };

    // The investor filter's relationship scope. "On the matching financing"
    // needs the round filter too: locked → the investor filter is locked with
    // the stricter unlock; switched off → it is ignored, like the round filter.
    let investorScope: InvestorScope | null = null;
    if (applied.investor && dir.use('investor')) {
      if (query.investorOn === 'round') {
        if (dir.use('round')) {
          investorScope = 'round';
        } else if (!locked.disabled.includes('round')) {
          locked.filters.push('investor');
          locked.unlockBy.investor = locked.unlockBy.round ?? 'contribute';
        }
      } else {
        investorScope = dir.use('round') ? 'holdingsAndRounds' : 'holdings';
      }
    }
    const investor =
      investorScope && query.investor ? await this.screenInvestor(query.investor, signedOut) : null;
    const window = applied.round && dir.use('round') ? resolveRoundWindow(query, now) : null;
    const investorIds = investorScope ? (investor ? [investor.id] : []) : null;
    const inputs = {
      query,
      dir,
      window,
      investorIds,
      investorScope,
      investorCompanyIds:
        investorScope === 'holdingsAndRounds' && investorIds?.length
          ? await this.investorCompanies(dir, investorIds)
          : null,
    };
    const roundWhere = roundCriteriaWhere(inputs);

    const where: Prisma.CompanyWhereInput = {
      ...PUBLIC_COMPANY,
      ...(signedOut && { partnerOnly: false }),
      ...(query.slugs && { slug: { in: query.slugs.split(',').filter(Boolean) } }),
      ...(query.q && {
        OR: [
          { name: { contains: query.q, mode: 'insensitive' as const } },
          {
            oneLiner: { contains: query.q, mode: 'insensitive' as const },
          },
        ],
      }),
      ...(use('sector', query.sector) && { primarySector: query.sector }),
      // `has` compiles to `"verticals" @> ARRAY[$1]`, which the GIN index serves.
      ...(use('vertical', query.vertical) && { verticals: { has: query.vertical } }),
      ...(use('stage', query.stage) && { stage: query.stage }),
      ...(use('status', query.status) && { status: query.status }),
      ...(use('country', query.country) && { countryCode: query.country }),
      // Public API only (V1ListCompaniesDto). Stored domains are normalised on write; the
      // `www.` variant catches rows written before that. An input with no host matches nothing.
      ...(query.domain !== undefined &&
        dir.use('domain') && {
          domain: { in: domainVariants(query.domain) },
        }),
      // Screening criteria append to the same AND, so an unfiltered query keeps its shape.
      AND: [...dir.and, ...companyScreenWhere(inputs)],
    };

    return { where, locked, dir, investorScope, investor, window, roundWhere };
  }

  /**
   * A saved search's membership predicate, as every full-access viewer sees it (the audience
   * ceiling is `contributors`, so an unlocked non-admin sees every field and partner value).
   * Built once per evaluation: it resolves the investor and its linked companies.
   * `available: false` when the policy now ignores a param the query sets — run broader never.
   */
  async monitorSelection(query: CompanyListQuery, policy: GatePolicy, now: Date) {
    const access: ViewerAccess = { unlocked: true, signedIn: true, admin: false, unlockedUntil: null, windowDays: policy.contributionWindowDays };
    const selection = await this.directoryWhere(query, access, policy, now);
    const applied = { sector: Boolean(query.sector), vertical: Boolean(query.vertical), stage: Boolean(query.stage), status: Boolean(query.status), country: Boolean(query.country), ...screenApplied(query) };
    const unavailable = [...selection.locked.filters, ...selection.locked.disabled].some(k => applied[k as keyof typeof applied]);
    return unavailable ? ({ available: false } as const) : ({ available: true, where: selection.where } as const);
  }

  /**
   * One vertical's market page for this viewer: the members the directory's `?vertical=` shows
   * them (the same `directoryWhere`, so the two can never disagree), grouped by stage, with
   * totals summed over exactly the values the viewer is shown. `stat` is the public membership
   * (`MarketService`), which decides the 404 and indexability.
   */
  async verticalMarket(
    vertical: Vertical,
    stat: VerticalStat,
    viewer?: { id: string; role: Role },
  ): Promise<VerticalMarketResponse> {
    const policy = this.gatePolicy.current();
    const access = await listAccessFor(viewer, policy, 'company', (v) => this.users.accessFor(v));
    const indexable = stat.publicCompanyCount >= VERTICAL_PAGE_MIN_COMPANIES;
    const { where, locked } = await this.directoryWhere({ vertical }, access, policy);
    if (locked.filters.includes('vertical') || locked.disabled.includes('vertical')) {
      return {
        stat,
        indexable,
        access,
        visible: { companyCount: 0, totalRaisedUsd: null, dealCount: 0, stages: [] },
        unlockBy: locked.unlockBy.vertical ?? 'signIn',
      };
    }

    // The raised sum covers exactly the totals the viewer is shown: none when the field is
    // hidden, only the non-partner ones below its partner audience.
    const raised = fieldGate(policy, 'company', 'totalRaisedUsd', access);
    const sumWhere: Prisma.CompanyWhereInput | null =
      raised === 'hide'
        ? null
        : raised === 'hidePartner'
          ? { AND: [where, { NOT: { partnerFields: { has: 'totalRaisedUsd' } } }] }
          : where;
    const [counts, sums, dealCount] = await Promise.all([
      this.prisma.company.groupBy({ by: ['stage'], where, _count: { _all: true } }),
      sumWhere
        ? this.prisma.company
            .groupBy({ by: ['stage'], where: sumWhere, _sum: { totalRaisedUsd: true } })
            .then((rows) => rows.map((r): [string, number] => [r.stage, Number(r._sum.totalRaisedUsd ?? 0)]))
        : Promise.resolve([] as [string, number][]),
      this.prisma.fundingRound.count({
        where: { moderationStatus: 'APPROVED', kind: { not: 'Grant' }, company: where },
      }),
    ]);
    const sumOf = new Map(sums);
    const order = (stage: string) => {
      const i = STAGES.indexOf(stage as Stage);
      return i === -1 ? STAGES.length : i;
    };
    const present = counts
      .filter((r) => r._count._all > 0)
      .sort((a, b) => order(a.stage) - order(b.stage) || a.stage.localeCompare(b.stage));

    const orderBy: Prisma.CompanyOrderByWithRelationInput[] =
      raised === 'hide' ? [{ name: 'asc' }] : [{ totalRaisedUsd: 'desc' }, { name: 'asc' }];
    const previews = await Promise.all(
      present.map((r) =>
        this.prisma.company.findMany({
          where: { AND: [where, { stage: r.stage }] },
          orderBy,
          take: VERTICAL_STAGE_PREVIEW,
        }),
      ),
    );
    const stages: VerticalStageGroup[] = present.map((r, i) => ({
      stage: r.stage as Stage,
      companyCount: r._count._all,
      totalRaisedUsd: sumWhere ? (sumOf.get(r.stage) ?? 0) : null,
      companies: previews[i]!.map((row) =>
        gateFields('company', toCompany(row), row.partnerFields, access, policy, COMPANY_BLANKS),
      ),
    }));

    return {
      stat,
      indexable,
      access,
      visible: {
        companyCount: stages.reduce((n, g) => n + g.companyCount, 0),
        totalRaisedUsd: sumWhere ? stages.reduce((n, g) => n + (g.totalRaisedUsd ?? 0), 0) : null,
        dealCount,
        stages,
      },
      unlockBy: null,
    };
  }

  /** One keyset page of ids matching a `monitorSelection` predicate. */
  async companyIdsPage(where: Prisma.CompanyWhereInput, afterId: string | undefined, take: number): Promise<string[]> {
    const rows = await this.prisma.company.findMany({ where: { ...where, ...(afterId ? { id: { gt: afterId } } : {}) }, select: { id: true }, orderBy: { id: 'asc' }, take });
    return rows.map(r => r.id);
  }


  /** The companies a firm is linked to (holdings ∪ rounds it is named on),
   *  or null when either branch passes `INVESTOR_LINK_CAP` (the caller then
   *  falls back to the EXISTS form). Two indexed reads instead of an OR of two
   *  EXISTS, which no index serves (a full `Company` scan). */
  private async investorCompanies(
    dir: Parameters<typeof investorLinkReads>[0],
    investorIds: string[],
  ): Promise<string[] | null> {
    const reads = investorLinkReads(dir, investorIds);
    const [holdings, rounds] = await Promise.all([
      this.prisma.investorHolding.findMany(reads.holdings) as Promise<{ companyId: string }[]>,
      this.prisma.fundingRound.findMany(reads.rounds) as Promise<{ companyId: string }[]>,
    ]);
    if (holdings.length > INVESTOR_LINK_CAP || rounds.length > INVESTOR_LINK_CAP) return null;
    return [...new Set([...holdings, ...rounds].map((r) => r.companyId))];
  }

  /** The firm an `investor` param names, merges followed — or null when no
   *  visible firm has that slug. Signed out, a partner-only firm answers exactly
   *  like an unknown slug (its existence is partner data). */
  private async screenInvestor(slug: string, signedOut: boolean): Promise<InvestorSurvivor | null> {
    const firm = await resolveInvestorSurvivor(this.prisma, slug);
    return firm && !(signedOut && firm.partnerOnly) ? firm : null;
  }

  /**
   * The latest round per row that satisfies the round predicate — the exact
   * predicate the filter used, so the context always agrees with membership.
   * ≤ pageSize indexed `LIMIT 1` reads on `(companyId)`, then one bounded
   * citation query. Gated like the profile's funding section.
   */
  private async matchedRounds(
    rows: { id: string; slug: string }[],
    roundWhere: Prisma.FundingRoundWhereInput,
    access: ViewerAccess,
    policy: GatePolicy,
  ): Promise<Record<string, MatchedRound>> {
    const found = await this.prisma.$transaction(
      rows.map((c) =>
        this.prisma.fundingRound.findFirst({
          where: { companyId: c.id, ...roundWhere },
          orderBy: [{ date: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            name: true,
            date: true,
            kind: true,
            amountUsd: true,
            currency: true,
            amountLocal: true,
            partnerFields: true,
          },
        }),
      ),
    );
    const ids = found.flatMap((r) => (r ? [r.id] : []));
    const citations = ids.length
      ? await this.prisma.citation.findMany({
          where: { entityType: 'round', entityId: { in: ids } },
          include: { source: true },
          // A whole-row attestation ('') before a field-level one.
          orderBy: [{ field: 'asc' }, { createdAt: 'asc' }],
        })
      : [];
    const citationOf = new Map<string, Citation>();
    for (const c of citations) if (!citationOf.has(c.entityId)) citationOf.set(c.entityId, toCitation(c));

    const out: Record<string, MatchedRound> = {};
    rows.forEach((company, i) => {
      const r = found[i];
      if (!r) return;
      const round: MatchedRound = {
        id: r.id,
        name: r.name,
        date: dateOnly(r.date),
        kind: r.kind as RoundKind,
        amountUsd: Number(r.amountUsd),
        currency: r.currency,
        amountLocal: r.amountLocal === null ? null : Number(r.amountLocal),
        citation: citationOf.get(r.id) ?? null,
      };
      out[company.slug] = gateRowFields(round, r.partnerFields, access, policy, 'companyRounds', ROUND_BLANKS);
    });
    return out;
  }

  /**
   * How many public companies each country holds, most first — the directory's
   * country filter. Countries with no public company are absent, and so are
   * rows with no stated country.
   */
  async countries(): Promise<CountryFacet[]> {
    if (this.countryFacet && this.countryFacet.expiresAt > Date.now()) return this.countryFacet.items;
    const rows = await this.prisma.company.groupBy({
      by: ['countryCode'],
      where: { ...PUBLIC_COMPANY, countryCode: { not: null } },
      _count: { _all: true },
    });
    const items = toFacets(rows);
    this.countryFacet = { items, expiresAt: Date.now() + COUNTRY_FACET_TTL_MS };
    return items;
  }

  /** Every approved company's slug + last update, for the web sitemap. */
  /** One `SITEMAP_PAGE_SIZE` page of the sitemap feed, by slug (unique, so
   *  pages never overlap). Never the whole family — see `SITEMAP_PAGE_SIZE`. */
  async listSlugs(page = 0): Promise<CompanySlugEntry[]> {
    const rows = await this.prisma.company.findMany({
      where: SITEMAP_COMPANY,
      select: { slug: true, updatedAt: true },
      orderBy: { slug: 'asc' },
      skip: page * SITEMAP_PAGE_SIZE,
      take: SITEMAP_PAGE_SIZE,
    });
    return rows.map((r) => ({ slug: r.slug, updatedAt: r.updatedAt.toISOString() }));
  }

  /** How many rows `listSlugs` pages over — sizes the sitemap index. */
  countSlugs(): Promise<number> {
    return this.prisma.company.count({ where: SITEMAP_COMPANY });
  }

  /**
   * Full company profile, gated by the policy (see `src/gate/`). Each section
   * holds the rows `gateLimit` allows this viewer, with the partner's rows only
   * when its partner audience is met; every fact follows its field policy; a
   * partner-only company is a stub signed out. `access.totals` counts every
   * approved row whatever the viewer — counts are public. `gate` says how each
   * section looks to this viewer; a section switched off for everyone also
   * nulls what derives from it (`latestRound`).
   */
  async getCompanyDetail(
    slug: string,
    viewer?: { id: string; role: Role },
  ): Promise<CompanyDetailResponse> {
    const policy = this.gatePolicy.current();
    const access = await this.users.accessFor(viewer);
    const row = await this.prisma.company.findFirst({
      where: { slug, ...PUBLIC_COMPANY },
      include: approvedChildren(access, policy),
    });
    // Returns `never` — either a 301 to the survivor, or a 404.
    if (!row) return this.redirectOrNotFound(slug);

    const gate = gateView(policy, 'company', access);
    const counted: CompanyAccess = {
      ...access,
      totals: await this.sectionTotals(row.id),
    };
    if (stubFor(row.partnerOnly, access)) {
      return {
        company: companyStub(row, access, policy),
        access: counted,
        gate,
        latestRound: null,
        citations: [],
        indexable: hasProse(row) && !row.registryOnly && hasFunding(row, counted.totals),
        representation: null,
        viewerClaim: null,
        verticalSources: [],
      };
    }

    const company = gateFields('company', toCompany(row), row.partnerFields, access, policy, COMPANY_BLANKS);
    // Evidence and citations must not disclose a parent target hidden by the gate.
    const targetField = row.websiteUrl?.trim() ? 'websiteUrl' : 'domain';
    if (this.config?.get<string>('TECH_DETAILS_ENABLED') === 'true' && !company.masked?.includes(targetField)) {
      const details = await loadCompanyTechnology(this.prisma, row, access, policy);
      company.companyTechnologies = details.companyTechnologies;
      company.companyApps = details.companyApps;
      Object.assign(counted.totals, details.totals);
    }
    // A public round the partner corrected shows the corrected columns masked.
    if (company.rounds) {
      company.rounds = company.rounds.map((r, i) =>
        gateRowFields(r, row.rounds[i]?.partnerFields, access, policy, 'companyRounds', ROUND_BLANKS),
      );
    }

    // Only for rows already in the response (each section was capped in the
    // query), so a locked viewer never receives a citation for a row they
    // can't see.
    const [citations, identifiers, latestRound, claims] = await Promise.all([
      this.loadCitations(row.id, company),
      this.loadIdentifiers(row.id),
      gate.sections.companyRounds?.disabled ? Promise.resolve(null) : this.latestRound(row.id, access, policy),
      activeClaimsOn(this.prisma, row.id),
    ]);
    company.identifiers = identifiers;

    return {
      company,
      access: counted,
      gate,
      latestRound,
      citations,
      indexable: (!row.partnerOnly || hasProse(row)) && !row.registryOnly && hasFunding(row, counted.totals),
      ...representationOf(claims, viewer?.id),
      verticalSources: verticalSourcesOf(company, row),
    };
  }

  /** Every approved row per section, partner rows included — six indexed
   *  counts, independent of what this viewer receives. */
  private async sectionTotals(companyId: string): Promise<CompanyAccess['totals']> {
    const where = { companyId, moderationStatus: 'APPROVED' as const };
    const [rounds, people, investors, acquisitions, exits, diversity] = await Promise.all([
      this.prisma.fundingRound.count({ where }),
      this.prisma.personRole.count({ where }),
      this.prisma.investorHolding.count({ where }),
      this.prisma.acquisitionDeal.count({ where }),
      this.prisma.exitEvent.count({ where }),
      this.prisma.diversitySignal.count({ where }),
    ]);
    return { rounds, people, investors, acquisitions, exits, diversity };
  }

  /** The funding summary line: the latest round whose stage and date this
   *  viewer may read — below the rounds' partner audience, one the partner
   *  neither created nor renamed/re-dated. */
  private async latestRound(
    companyId: string,
    access: ViewerAccess,
    policy: GatePolicy,
  ): Promise<CompanyDetailResponse['latestRound']> {
    const round = await this.prisma.fundingRound.findFirst({
      where: {
        companyId,
        moderationStatus: 'APPROVED',
        ...(sectionPartnerRows(policy, 'companyRounds', access)
          ? {}
          : {
              ...publicRowsWhere(access, policy, 'companyRounds'),
              NOT: [{ partnerFields: { has: 'name' } }, { partnerFields: { has: 'date' } }],
            }),
      },
      orderBy: { date: 'desc' },
      select: { name: true, date: true },
    });
    return round ? { stage: round.name, date: dateOnly(round.date) } : null;
  }

  /**
   * A slug that no live company answers to: either a tombstone, or nothing.
   *
   * Always throws. A merged-away row keeps its slug, so following `mergedIntoId`
   * turns the old address into a permanent redirect instead of a 404 — which is
   * the point of tombstoning rather than deleting.
   *
   * The response is **301 with the survivor's slug in the body and deliberately
   * no `Location` header**. With one, the web app's server-side `fetch` would
   * follow the redirect itself and quietly render the survivor's profile under
   * the old URL — the opposite of what a permanent redirect is for. The browser
   * has to see the move, so the web layer re-issues it.
   */
  private async redirectOrNotFound(slug: string): Promise<never> {
    const survivor = await this.resolveMerged(slug);
    if (survivor) {
      throw new HttpException(
        { message: `Company "${slug}" was merged`, redirectTo: survivor, statusCode: 301 },
        HttpStatus.MOVED_PERMANENTLY,
      );
    }
    throw new NotFoundException(`Company "${slug}" not found`);
  }

  /** Follow a chain of merges to the live row at the end of it, or null.
   *  Capped: a survivor can itself be merged later, and a cycle must not hang
   *  the request. */
  private async resolveMerged(slug: string): Promise<string | null> {
    let row = await this.prisma.company.findUnique({
      where: { slug },
      select: { slug: true, mergedIntoId: true, moderationStatus: true },
    });
    if (!row?.mergedIntoId) return null;

    let next: string | null = row.mergedIntoId;
    for (let hop = 0; hop < MAX_MERGE_HOPS && next; hop++) {
      row = await this.prisma.company.findUnique({
        where: { id: next },
        select: { slug: true, mergedIntoId: true, moderationStatus: true },
      });
      if (!row) return null;
      if (!row.mergedIntoId) {
        return row.moderationStatus === 'APPROVED' ? row.slug : null;
      }
      next = row.mergedIntoId;
    }
    return null;
  }

  /** The company's external identifiers, for the crosswalk block on the
   *  profile. One indexed query on (entityType, entityId); detail reads only,
   *  so no page-sized fan-out on the directory. */
  private async loadIdentifiers(companyId: string): Promise<EntityIdentifierRef[]> {
    const rows = await this.prisma.entityIdentifier.findMany({
      where: { entityType: 'company', entityId: companyId },
    });
    return toEntityIdentifiers(rows);
  }

  /** Every citation attaching to the company row or any child row in the
   *  response, in one query over a bounded id list (indexed by entityId). */
  private async loadCitations(companyId: string, company: Company): Promise<Citation[]> {
    const ids = [
      companyId,
      ...(company.rounds ?? []).map((r) => r.id),
      ...(company.people ?? []).map((p) => p.id),
      ...(company.investors ?? []).map((i) => i.id),
      ...(company.acquisitions ?? []).map((a) => a.id),
      ...(company.exits ?? []).map((e) => e.id),
      ...(company.diversity ?? []).map((d) => d.id),
      ...(company.companyTechnologies ?? []).map((t) => t.id),
      ...(company.companyApps ?? []).map((app) => app.id),
    ];

    const rows = await this.prisma.citation.findMany({
      where: { entityId: { in: ids } },
      include: { source: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toCitation);
  }

  /**
   * Attach a contributor's source URL to the row they just submitted.
   *
   * Created at submission, against a still-PENDING row — which is what avoids
   * adding a `sourceUrl` column to seven tables. The read path only ever loads
   * citations for rows it is already returning (all APPROVED), so a citation
   * left behind on a rejected row is inert.
   *
   * `field: ''` because a contributed row is attested as a whole; per-field
   * citations come from edit proposals, which change named columns.
   */
  private async attachCitation(
    entityType: CitableType,
    entityId: string,
    sourceUrl: string | null | undefined,
    userId: string,
  ): Promise<void> {
    if (!sourceUrl) return;

    const source = await this.prisma.source.upsert({
      where: { url: sourceUrl },
      // A contributor's link is unclassified: we have not fetched it, so
      // `retrievedAt` is the submission time and the type is 'Other'.
      create: { url: sourceUrl, sourceType: 'Other', retrievedAt: new Date() },
      update: {},
      select: { id: true },
    });

    await this.prisma.citation.upsert({
      where: {
        sourceId_entityType_entityId_field: {
          sourceId: source.id,
          entityType,
          entityId,
          field: '',
        },
      },
      create: { sourceId: source.id, entityType, entityId, field: '', submittedById: userId },
      update: {},
    });
  }

  /** Complete history for contributor/admin roles. Display names only; no private contacts. */
  async getCompanyHistory(
    slug: string,
    page = 1,
    pageSize = DEFAULT_PAGE_SIZE,
    viewer?: { id: string; role: Role },
  ): Promise<CompanyHistoryResponse> {
    if (!viewer) throw new UnauthorizedException();
    if (!canViewCompanyHistory(viewer.role)) throw new ForbiddenException('Insufficient role');
    const [company, access] = await Promise.all([
      this.prisma.company.findFirst({
        where: { slug, ...PUBLIC_COMPANY },
        select: { id: true },
      }),
      this.users.accessFor(viewer),
    ]);
    if (!company) return this.redirectOrNotFound(slug);

    const where = { companyId: company.id };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.revision.count({ where }),
      this.prisma.revision.findMany({
        where,
        include: { actorUser: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const labels = await this.resolveEntityLabels(rows);
    const items: Revision[] = rows.map((row) => ({
      id: row.id,
      entityType: row.entityType as CitableType,
      entityId: row.entityId,
      entityLabel: labels.get(row.entityId) ?? row.entityType,
      field: row.field,
      before: row.before,
      after: row.after,
      action: row.action as RevisionAction,
      actor: row.actor as RevisionActor,
      // Never the email or private contact details. Never the raw ingest tag
      // either: an internal source name maps through an explicit public label.
      actorName:
        row.actor === 'INGEST' ? publicIngestLabel(row.actorSource) : (row.actorUser?.name ?? null),
      representative: Boolean(row.claimId),
      createdAt: row.createdAt.toISOString(),
    }));

    return { total, page, pageSize, items, hiddenCount: 0, access };
  }

  /** Human-readable subject per revision, so the timeline says "Series B round"
   *  rather than a cuid. One batched query per entity type on the page. */
  private async resolveEntityLabels(
    rows: { entityType: string; entityId: string }[],
  ): Promise<Map<string, string>> {
    const idsByType = new Map<string, string[]>();
    for (const row of rows) {
      const ids = idsByType.get(row.entityType) ?? [];
      ids.push(row.entityId);
      idsByType.set(row.entityType, ids);
    }

    const labels = new Map<string, string>();
    await Promise.all(
      [...idsByType].map(async ([type, ids]) => {
        for (const [id, label] of await this.labelsForType(type, ids)) labels.set(id, label);
      }),
    );
    return labels;
  }

  private async labelsForType(type: string, ids: string[]): Promise<[string, string][]> {
    const where = { id: { in: ids } };
    switch (type) {
      case 'company': {
        const rows = await this.prisma.company.findMany({ where, select: { id: true, name: true } });
        return rows.map((r) => [r.id, r.name]);
      }
      case 'round': {
        const rows = await this.prisma.fundingRound.findMany({
          where,
          select: { id: true, name: true },
        });
        return rows.map((r) => [r.id, `${r.name} round`]);
      }
      case 'person': {
        const rows = await this.prisma.personRole.findMany({ where, select: { id: true, name: true } });
        return rows.map((r) => [r.id, r.name]);
      }
      case 'investor': {
        const rows = await this.prisma.investorHolding.findMany({
          where,
          select: { id: true, name: true },
        });
        return rows.map((r) => [r.id, r.name]);
      }
      case 'acquisition': {
        const rows = await this.prisma.acquisitionDeal.findMany({
          where,
          select: { id: true, target: true },
        });
        return rows.map((r) => [r.id, `Acquired ${r.target}`]);
      }
      case 'exit': {
        const rows = await this.prisma.exitEvent.findMany({
          where,
          select: { id: true, type: true },
        });
        return rows.map((r) => [r.id, `${r.type} exit`]);
      }
      case 'companyTechnology': {
        const rows = await this.prisma.companyTechnology.findMany({
          where, include: { technology: { select: { name: true } } },
        });
        return rows.map((r) => [r.id, `${r.technology.name} website technology`]);
      }
      case 'companyApp': {
        const rows = await this.prisma.companyApp.findMany({ where, include: { resource: true } });
        return rows.map((r) => [r.id, `${r.resource.store === 'APPLE' ? 'App Store' : 'Google Play'} app ${r.resource.appId}`]);
      }
      case 'diversity': {
        const rows = await this.prisma.diversitySignal.findMany({
          where,
          select: { id: true, label: true },
        });
        return rows.map((r) => [r.id, r.label]);
      }
      default:
        return [];
    }
  }

  async createCompany(dto: CreateCompanyDto, userId: string) {
    const slug = await this.uniqueSlug(dto.name);
    const created = await this.prisma.company.create({
      data: {
        slug,
        name: dto.name,
        // A domain is a match key (de-duplication, `?domain=`, logos): store the bare host.
        domain: normalizeDomain(dto.domain) || dto.domain.trim(),
        oneLiner: dto.oneLiner,
        description: dto.description,
        hq: dto.hq,
        founded: dto.founded,
        headcount: dto.headcount,
        industry: dto.industry,
        status: dto.status,
        stage: dto.stage,
        totalRaisedUsd: BigInt(dto.totalRaisedUsd),
        lastValuationUsd: money(dto.lastValuationUsd),
        revenueUsd: money(dto.financials?.revenueUsd),
        revenueGrowthPct: dto.financials?.revenueGrowthPct ?? null,
        grossMarginPct: dto.financials?.grossMarginPct ?? null,
        burnMonths: dto.financials?.burnMonths ?? null,
        websiteUrl: dto.websiteUrl ?? null,
        linkedinUrl: dto.linkedinUrl ?? null,
        twitterUrl: dto.twitterUrl ?? null,
        legalName: dto.legalName ?? null,
        operatingStatus: dto.operatingStatus ?? null,
        companyType: dto.companyType ?? null,
        primarySector: dto.primarySector ?? null,
        moderationStatus: 'PENDING',
        submittedById: userId,
      },
    });
    await this.attachCitation('company', created.id, dto.sourceUrl, userId);
    return { id: created.id, slug: created.slug, moderationStatus: created.moderationStatus };
  }

  async addRound(slug: string, dto: CreateFundingRoundDto, userId: string) {
    const company = await this.requireCompany(slug);
    const created = await this.prisma.fundingRound.create({
      data: {
        companyId: company.id,
        name: dto.name,
        date: new Date(dto.date),
        amountUsd: BigInt(dto.amountUsd),
        postMoneyUsd: money(dto.postMoneyUsd),
        lead: dto.lead ?? null,
        moderationStatus: 'PENDING',
        submittedById: userId,
        // A verified representative's submission is labelled in the queue (re-checked live).
        claimId: await activeClaimId(this.prisma, userId, company.id),
        investors: { create: dto.investors.map((i) => ({ name: i.name, lead: i.lead })) },
      },
    });
    await this.attachCitation('round', created.id, dto.sourceUrl, userId);
    return { id: created.id, moderationStatus: created.moderationStatus };
  }

  async addPerson(slug: string, dto: CreatePersonDto, userId: string) {
    const company = await this.requireCompany(slug);
    const created = await this.prisma.personRole.create({
      data: {
        companyId: company.id,
        name: dto.name,
        role: dto.role,
        since: dto.since,
        prior: dto.prior ?? null,
        linkedinUrl: dto.linkedinUrl ?? null,
        title: dto.title ?? null,
        moderationStatus: 'PENDING',
        submittedById: userId,
        // A verified representative's submission is labelled in the queue (re-checked live).
        claimId: await activeClaimId(this.prisma, userId, company.id),
      },
    });
    await this.attachCitation('person', created.id, dto.sourceUrl, userId);
    return { id: created.id, moderationStatus: created.moderationStatus };
  }

  async addInvestor(slug: string, dto: CreateInvestorDto, userId: string) {
    const company = await this.requireCompany(slug);
    const investorId = await this.resolveInvestor(dto, userId);
    const created = await this.prisma.investorHolding.create({
      data: {
        companyId: company.id,
        investorId,
        name: dto.name,
        type: dto.type,
        firstRound: dto.firstRound,
        rounds: dto.rounds,
        websiteUrl: dto.websiteUrl ?? null,
        linkedinUrl: dto.linkedinUrl ?? null,
        moderationStatus: 'PENDING',
        submittedById: userId,
        // A verified representative's submission is labelled in the queue (re-checked live).
        claimId: await activeClaimId(this.prisma, userId, company.id),
      },
    });
    await this.attachCitation('investor', created.id, dto.sourceUrl, userId);
    return { id: created.id, moderationStatus: created.moderationStatus };
  }

  /**
   * Find the contributed investor by name, or mint a PENDING firm for it, so
   * every holding links to a first-class Investor. Matching is case-insensitive
   * on the exact name — deliberately narrower than the ingest jobs' normalizer,
   * since a contributor's typo should not silently attach to another firm.
   */
  private async resolveInvestor(dto: CreateInvestorDto, userId: string): Promise<string> {
    const existing = await this.prisma.investor.findFirst({
      where: { name: { equals: dto.name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existing) return existing.id;

    const slug = await this.uniqueInvestorSlug(dto.name);
    const created = await this.prisma.investor.create({
      data: {
        slug,
        name: dto.name,
        type: dto.type,
        websiteUrl: dto.websiteUrl ?? null,
        linkedinUrl: dto.linkedinUrl ?? null,
        moderationStatus: 'PENDING',
        submittedById: userId,
      },
      select: { id: true },
    });
    return created.id;
  }

  async addAcquisition(slug: string, dto: CreateAcquisitionDto, userId: string) {
    const company = await this.requireCompany(slug);
    const created = await this.prisma.acquisitionDeal.create({
      data: {
        companyId: company.id,
        target: dto.target,
        date: new Date(dto.date),
        amountUsd: money(dto.amountUsd),
        rationale: dto.rationale,
        moderationStatus: 'PENDING',
        submittedById: userId,
        // A verified representative's submission is labelled in the queue (re-checked live).
        claimId: await activeClaimId(this.prisma, userId, company.id),
      },
    });
    await this.attachCitation('acquisition', created.id, dto.sourceUrl, userId);
    return { id: created.id, moderationStatus: created.moderationStatus };
  }

  async addExit(slug: string, dto: CreateExitDto, userId: string) {
    const company = await this.requireCompany(slug);
    const created = await this.prisma.exitEvent.create({
      data: {
        companyId: company.id,
        type: dto.type,
        date: new Date(dto.date),
        valueUsd: money(dto.valueUsd),
        detail: dto.detail,
        moderationStatus: 'PENDING',
        submittedById: userId,
        // A verified representative's submission is labelled in the queue (re-checked live).
        claimId: await activeClaimId(this.prisma, userId, company.id),
      },
    });
    await this.attachCitation('exit', created.id, dto.sourceUrl, userId);
    return { id: created.id, moderationStatus: created.moderationStatus };
  }

  async addDiversity(slug: string, dto: CreateDiversityDto, userId: string) {
    const company = await this.requireCompany(slug);
    const created = await this.prisma.diversitySignal.create({
      data: {
        companyId: company.id,
        label: dto.label,
        value: dto.value,
        note: dto.note,
        moderationStatus: 'PENDING',
        submittedById: userId,
        // A verified representative's submission is labelled in the queue (re-checked live).
        claimId: await activeClaimId(this.prisma, userId, company.id),
      },
    });
    await this.attachCitation('diversity', created.id, dto.sourceUrl, userId);
    return { id: created.id, moderationStatus: created.moderationStatus };
  }

  /** Store a field-level edit proposal (PENDING). Keys equal to the company's
      current values are stripped server-side; an empty diff is rejected. */
  async proposeChange(slug: string, dto: CreateChangeProposalDto, userId: string) {
    const company = await this.requireCompany(slug);
    const current = toCompanyEditFields(company);

    const cleaned: CompanyEditFields = {};
    const changes: CompanyEditFields = {
      ...dto.changes,
      ...(dto.changes.domain !== undefined && {
        domain: normalizeDomain(dto.changes.domain) || dto.changes.domain.trim(),
      }),
    };
    for (const key of Object.keys(changes) as (keyof CompanyEditFields)[]) {
      const value = changes[key];
      if (value === undefined) continue;
      // Verticals are a set: a reordering is no change.
      if (key === 'verticals' ? sameSet(value as string[], current.verticals) : sameValue(value, current[key])) continue;
      (cleaned as Record<string, unknown>)[key] = value;
    }
    if (Object.keys(cleaned).length === 0) {
      throw new BadRequestException('No changes proposed');
    }

    const created = await this.prisma.changeProposal.create({
      data: {
        companyId: company.id,
        changes: cleaned as Prisma.InputJsonValue,
        note: dto.note ?? null,
        // Held on the proposal, not minted yet: applyProposal turns it into one
        // citation per changed field once the edit is actually published.
        sourceUrl: dto.sourceUrl ?? null,
        moderationStatus: 'PENDING',
        submittedById: userId,
        // A verified representative's submission is labelled in the queue (re-checked live).
        claimId: await activeClaimId(this.prisma, userId, company.id),
      },
    });
    return { id: created.id, moderationStatus: created.moderationStatus };
  }

  private async requireCompany(slug: string) {
    const company = await this.prisma.company.findUnique({ where: { slug } });
    if (!company) throw new NotFoundException(`Company "${slug}" not found`);
    return company;
  }

  private async uniqueSlug(name: string): Promise<string> {
    const base = slugBase(name, 'company');
    let slug = base;
    let n = 1;
    while (await this.prisma.company.findUnique({ where: { slug } })) {
      slug = `${base}-${++n}`;
    }
    return slug;
  }

  private async uniqueInvestorSlug(name: string): Promise<string> {
    const base = slugBase(name, 'investor');
    let slug = base;
    let n = 1;
    while (await this.prisma.investor.findUnique({ where: { slug } })) {
      slug = `${base}-${++n}`;
    }
    return slug;
  }
}

/** The stored spellings `?domain=` matches: the bare host, and its legacy `www.` form. */
function domainVariants(raw: string): string[] {
  const host = normalizeDomain(raw);
  return host ? [host, `www.${host}`] : [];
}

function slugBase(name: string, fallback: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || fallback
  );
}

/** The profile mark and the viewer's own claim, from the company's ACTIVE claims only (a
 *  pending request, a revoked, banned or suspended claim never shows). No identity leaves. */
function representationOf(
  claims: { id: string; userId: string; verifiedAt: Date | null; lastConfirmedAt: Date | null }[],
  viewerId: string | undefined,
): Pick<CompanyDetailResponse, 'representation' | 'viewerClaim'> {
  if (claims.length === 0) return { representation: null, viewerClaim: null };
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  const since = claims.map((c) => c.verifiedAt!).reduce((a, b) => (a < b ? a : b));
  const confirmed = claims
    .map((c) => c.lastConfirmedAt)
    .filter((d): d is Date => d !== null)
    .reduce<Date | null>((a, b) => (a === null || b > a ? b : a), null);
  const mine = viewerId ? claims.find((c) => c.userId === viewerId) : undefined;
  const intervalMs = CLAIM_CONFIRM_INTERVAL_HOURS * 3_600_000;
  return {
    representation: { since: since.toISOString(), lastConfirmedAt: iso(confirmed) },
    viewerClaim: mine
      ? {
          id: mine.id,
          lastConfirmedAt: iso(mine.lastConfirmedAt),
          canConfirm:
            !mine.lastConfirmedAt || Date.now() - mine.lastConfirmedAt.getTime() >= intervalMs,
        }
      : null,
  };
}
