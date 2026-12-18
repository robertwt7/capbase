import {
  canViewCompanyHistory,
  type GatedSection,
  type SectionView,
  type VerticalSource,
} from '@repo/api';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { AdminOnlyBadge } from '@/components/AdminOnlyBadge';
import { Citation, companyEntityId } from '@/components/Citation';
import { CompanyLogo } from '@/components/CompanyLogo';
import { CompanyRepresentation } from '@/components/CompanyRepresentation';
import { ConfirmCurrentButton } from '@/components/ConfirmCurrentButton';
import { CompanyTechnology } from '@/components/CompanyTechnology';
import { FundingLadder } from '@/components/FundingLadder';
import { Identifiers } from '@/components/Identifiers';
import { JsonLd } from '@/components/JsonLd';
import { LockedSection } from '@/components/LockedSection';
import { isMasked, Masked, SignInChip, unlockOf, unlockOfAny } from '@/components/Masked';
import { SaveCompanyButton } from '@/components/SaveCompanyButton';
import { StubProfile } from '@/components/StubProfile';
import { Badge, Button, EmptyState, SectionHeader, Stat } from '@/components/ui';
import { getSession } from '@/lib/auth';
import { getCompanyDetail } from '@/lib/data';
import { isDisabled, sectionView } from '@/lib/gate';
import {
  countryName,
  formatCount,
  formatDate,
  formatUsd,
  foundedYear,
  isUndisclosedRound,
  signedPct,
} from '@/lib/format';
import { canonical } from '@/lib/metadata';
import { companyBreadcrumbJsonLd, companyJsonLd } from '@/lib/schema';
import { getSavedStatus } from '@/lib/watchlist';

import { MoreActionsMenu } from '../MoreActionsMenu';
import { ProposeChangeMenu } from '../ProposeChangeMenu';

const panel = 'grid gap-px overflow-hidden rounded-[10px] border border-line bg-line';
const cell = 'bg-surface';

const DESCRIPTION_MAX = 160;
/** Room left for facts after a long blurb. */
const PROSE_MAX = 90;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const result = await getCompanyDetail(slug);
  // notFound() here too, not only in the page: under loading.tsx the response
  // is already a streamed 200, and metadata is the blocking <head> for
  // HTML-limited bots (Bingbot, link previewers) — this puts the noindex and
  // not-found title there rather than later in the body.
  if (!result) notFound();
  const { company } = result;
  // Bare partner-only stubs stay out of the index; the API owns the rule.
  if (company.partnerOnly && !result.indexable) {
    return { title: company.name, robots: { index: false, follow: true } };
  }

  // A withheld fact is blank in the payload; each one is skipped explicitly
  // anyway, so the description can never state a masked value.
  const shown = (field: string) => !isMasked(company, field);
  const prose =
    (shown('oneLiner') && company.oneLiner) || (shown('description') && company.description) || '';
  // Section counts are public (they count every approved row), but a section
  // switched off for every visitor states nothing, as on the page.
  const count = (key: GatedSection, n: number) => (isDisabled(sectionView(result, key)) ? 0 : n);
  const rounds = count('companyRounds', result.access.totals.rounds);
  const investors = count('companyInvestors', result.access.totals.investors);
  const { latestRound } = result;
  const facts = [
    clip(prose.replace(/\.$/, ''), PROSE_MAX),
    shown('totalRaisedUsd') && company.totalRaisedUsd > 0
      ? `${formatUsd(company.totalRaisedUsd)} raised`
      : null,
    latestRound && `Latest round: ${latestRound.stage} (${latestRound.date.slice(0, 4)})`,
    shown('founded') && foundedYear(company.founded) && `Founded ${company.founded}`,
    shown('hq') && company.hq,
  ]
    .filter(Boolean)
    .join(' · ');
  const description = clip(facts, DESCRIPTION_MAX);

  // "Acme funding: 4 rounds, 12 investors" says what the page holds, which the
  // old generic title didn't; with neither count it falls back to the old one.
  const counts = [plural(rounds, 'round'), plural(investors, 'investor')].filter(Boolean).join(', ');
  return {
    title: counts ? `${company.name} funding: ${counts}` : `${company.name} — Funding, Investors & Profile`,
    description,
    ...canonical(`/companies/${slug}`),
    ...(!result.indexable && { robots: { index: false, follow: true } }),
  };
}

/** `n thing(s)`, or null for none. */
function plural(n: number, noun: string): string | null {
  return n > 0 ? `${formatCount(n)} ${noun}${n === 1 ? '' : 's'}` : null;
}

/** Cut text to `max` characters at a word boundary, with an ellipsis. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export default async function CompanyProfile({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [result, session] = await Promise.all([getCompanyDetail(slug), getSession()]);

  if (!result) {
    notFound();
  }

  const { company, access, citations, latestRound } = result;
  const path = `/companies/${company.slug}`;
  const v = (key: GatedSection) => sectionView(result, key);
  if (company.partnerOnly) {
    return (
      <>
        {result.indexable && (
          <>
            <JsonLd data={companyJsonLd(company)} />
            <JsonLd data={companyBreadcrumbJsonLd(company)} />
          </>
        )}
        <StubProfile
          kind="Company"
          name={company.name}
          domain={company.domain}
          oneLiner={company.oneLiner}
          description={company.description}
          next={path}
          back={{ href: '/companies', label: 'All companies' }}
          claimHref={`${path}/claim`}
          counts={[
            { label: 'Funding rounds', value: access.totals.rounds, view: v('companyRounds') },
            { label: 'Investors', value: access.totals.investors, view: v('companyInvestors') },
            { label: 'People', value: access.totals.people, view: v('companyPeople') },
          ]
            .filter((c) => c.value > 0 && !isDisabled(c.view))
            .map(({ label, value }) => ({ label, value }))}
        />
      </>
    );
  }

  // Company-level facts all anchor to the company row; a whole-row citation
  // (what the backfill mints) attests each of them.
  const companyId = companyEntityId(citations);
  const cite = (field: string) => (
    <Citation citations={citations} entityId={companyId} field={field} />
  );
  /** A fact, or the sign-in chip when the API withheld it from this viewer. */
  const m = (field: string, node: React.ReactNode) => (
    <Masked entity={company} field={field} next={path}>
      {node}
    </Masked>
  );
  const masked = (field: string) => isMasked(company, field);
  const country = countryName(company.countryCode);
  const signedIn = session !== null;
  const lock = { access, next: path, contributeHref: `/companies/${company.slug}/contribute` };
  const saved = signedIn
    ? (await getSavedStatus(slug).catch(() => ({ saved: false }))).saved
    : false;

  return (
    <div className="mx-auto max-w-(--page-max) px-(--page-pad) pt-8">
      <JsonLd data={companyJsonLd(company)} />
      <JsonLd data={companyBreadcrumbJsonLd(company)} />

      {/* On a phone the actions drop under the back link and fill the row:
          Compare and History fold into one menu, the primary action stretches. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <Link
          href="/"
          className="font-mono text-[13px] text-graphite-500 transition-colors hover:text-ink"
        >
          ← All companies
        </Link>
        <div className="flex items-center gap-2.5 max-[600px]:w-full">
          {signedIn && <SaveCompanyButton slug={company.slug} saved={saved} />}
          <Button
            variant="outline"
            shape="pill"
            size="sm"
            href={`/compare?companies=${company.slug}`}
            className="max-[600px]:hidden"
          >
            Compare
          </Button>
          {canViewCompanyHistory(session?.role) && (
            <Button
              variant="outline"
              shape="pill"
              size="sm"
              href={`/companies/${company.slug}/history`}
              className="max-[600px]:hidden"
            >
              History
            </Button>
          )}
          {result.viewerClaim && (
            <ConfirmCurrentButton
              slug={company.slug}
              canConfirm={result.viewerClaim.canConfirm}
              className="max-[600px]:hidden"
            />
          )}
          <MoreActionsMenu
            slug={company.slug}
            role={session?.role}
            viewerClaim={result.viewerClaim}
            className="w-9 px-0 min-[601px]:hidden"
          />
          <ProposeChangeMenu
            slug={company.slug}
            represents={result.viewerClaim !== null}
            className="max-[600px]:flex-1"
          />
        </div>
      </div>

      <header className="grid grid-cols-[auto_1fr_auto] items-start gap-7 border-b border-ink pt-7 pb-9 max-[860px]:grid-cols-[auto_1fr] max-[600px]:grid-cols-1">
        <CompanyLogo name={company.name} domain={company.domain} size={72} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
            <h1 className="min-w-0 font-display text-[clamp(1.875rem,4vw,2.75rem)] leading-none font-extrabold tracking-[-0.035em] text-ink [overflow-wrap:anywhere]">
              {company.name}
            </h1>
            {!masked('status') && (
              <Badge variant="pill" mono>
                {company.status}
              </Badge>
            )}
          </div>
          <p className="mt-3 max-w-[48ch] text-[17px] text-graphite-700">
            {m('oneLiner', company.oneLiner)}
          </p>
          <CompanyRepresentation representation={result.representation} className="mt-2" />
          {(company.industry.length > 0 || masked('industry')) && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {company.industry.map((tag) => (
                <Badge key={tag} variant="box">
                  {tag}
                </Badge>
              ))}
              {masked('industry') && (
                <span className="flex items-center gap-2 font-mono text-xs text-graphite-500">
                  Industry <SignInChip next={path} unlockBy={unlockOf(company, 'industry')} />
                </span>
              )}
            </div>
          )}
          {(company.websiteUrl ||
            company.linkedinUrl ||
            company.twitterUrl ||
            masked('websiteUrl') ||
            masked('linkedinUrl') ||
            masked('twitterUrl')) && (
            <div className="mt-4 flex flex-wrap items-center gap-4">
              {company.websiteUrl && <OutboundLink href={company.websiteUrl}>Website</OutboundLink>}
              {company.linkedinUrl && (
                <OutboundLink href={company.linkedinUrl}>LinkedIn</OutboundLink>
              )}
              {company.twitterUrl && <OutboundLink href={company.twitterUrl}>Twitter</OutboundLink>}
              {(masked('websiteUrl') || masked('linkedinUrl') || masked('twitterUrl')) && (
                <span className="flex items-center gap-2 font-mono text-xs text-graphite-500">
                  Links{' '}
                  <SignInChip
                    next={path}
                    unlockBy={unlockOfAny(company, ['websiteUrl', 'linkedinUrl', 'twitterUrl'])}
                  />
                </span>
              )}
            </div>
          )}
          {/* The crosswalk: which SEC filer, which GLEIF entity, which Wikidata
              item this row IS — so the dataset can be joined to others. Renders
              nothing when we hold none. */}
          <Identifiers identifiers={company.identifiers} className="mt-5" />
        </div>
        <dl className="grid grid-cols-[repeat(2,auto)] gap-x-8 gap-y-4 max-[860px]:col-span-full max-[860px]:grid-cols-[repeat(4,auto)] max-[860px]:justify-start max-[600px]:grid-cols-2">
          <Fact
            label="Founded"
            value={m('founded', foundedYear(company.founded) ?? '—')}
            cite={cite('founded')}
          />
          <Fact label="Headquarters" value={m('hq', company.hq)} cite={cite('hq')} />
          {(country || masked('countryCode')) && (
            <Fact label="Country" value={m('countryCode', country)} cite={cite('countryCode')} />
          )}
          <Fact
            label="Headcount"
            value={m('headcount', company.headcount > 0 ? formatCount(company.headcount) : '—')}
            cite={cite('headcount')}
          />
          <Fact label="Stage" value={m('stage', company.stage)} />
          {(company.primarySector || masked('primarySector')) && (
            <Fact label="Sector" value={m('primarySector', company.primarySector)} />
          )}
          {(company.verticals.length > 0 || masked('verticals')) && (
            <Fact
              label="Verticals"
              value={m(
                'verticals',
                <span className="flex flex-wrap gap-x-2 gap-y-1">
                  {company.verticals.map((v, i) => (
                    <Link
                      key={v}
                      href={`/companies?vertical=${encodeURIComponent(v)}`}
                      prefetch={false}
                      title={verticalSourceLabel(result.verticalSources.find((s) => s.vertical === v))}
                      className="underline decoration-line underline-offset-[3px] transition-colors hover:text-graphite-700"
                    >
                      {v}
                      {i < company.verticals.length - 1 ? ',' : ''}
                    </Link>
                  ))}
                </span>,
              )}
            />
          )}
          {(company.legalName || masked('legalName')) && (
            <Fact label="Legal name" value={m('legalName', company.legalName)} />
          )}
          {(company.operatingStatus || masked('operatingStatus')) && (
            <Fact label="Operating status" value={m('operatingStatus', company.operatingStatus)} />
          )}
          {(company.companyType || masked('companyType')) && (
            <Fact label="Company type" value={m('companyType', company.companyType)} />
          )}
        </dl>
      </header>

      <section className="flex flex-wrap gap-x-16 gap-y-3.5 border-b border-line py-8">
        {/* Zero means none recorded — every amount undisclosed, or grants only
            — so it is a dash, never "$0". */}
        <Stat
          label="Raised (recorded)"
          value={m(
            'totalRaisedUsd',
            company.totalRaisedUsd > 0 ? (
              <>
                {formatUsd(company.totalRaisedUsd)}
                {cite('totalRaisedUsd')}
              </>
            ) : (
              '—'
            ),
          )}
        />
        <Stat
          label="Last valuation"
          value={m(
            'lastValuationUsd',
            <>
              {formatUsd(company.lastValuationUsd)}
              {cite('lastValuationUsd')}
            </>,
          )}
        />
        {company.financials && (
          <>
            <Stat label="Revenue (est.)" value={formatUsd(company.financials.revenueUsd)} />
            <Stat label="Revenue growth" value={signedPct(company.financials.revenueGrowthPct)} />
            <Stat label="Gross margin" value={`${company.financials.grossMarginPct}%`} />
          </>
        )}
      </section>

      <section className="max-w-[70ch] py-9">
        <h2 className="font-display text-xl font-bold tracking-tight text-ink">Overview</h2>
        <p className="mt-3 text-base leading-[1.65] text-graphite-900">
          {m('description', company.description)}
        </p>
      </section>

      <CompanyTechnology company={company} access={access} gate={result.gate} citations={citations} />

      <Block
        title="Funding rounds"
        view={v('companyRounds')}
        note={
          access.totals.rounds > 0
            ? `${formatCount(access.totals.rounds)} ${access.totals.rounds === 1 ? 'round' : 'rounds'}`
            : undefined
        }
      >
        {/* The summary line everyone may read, even when the ladder is gated. */}
        {access.totals.rounds > 0 && (
          <p className="-mt-2 mb-5 font-mono text-[13px] text-graphite-700">
            {formatCount(access.totals.rounds)} {access.totals.rounds === 1 ? 'round' : 'rounds'} recorded
            {latestRound && (
              <>
                {' · latest '}
                <span className="text-ink">{latestRound.stage}</span>, {formatDate(latestRound.date)}
              </>
            )}
            {!masked('totalRaisedUsd') && company.totalRaisedUsd > 0 && (
              <> · {formatUsd(company.totalRaisedUsd)} recorded</>
            )}
          </p>
        )}
        {company.rounds && company.rounds.length > 0 ? (
          <FundingLadder rounds={company.rounds} citations={citations} />
        ) : access.totals.rounds === 0 ? (
          <Empty
            action="Add a funding round"
            href={`/companies/${company.slug}/contribute?type=round`}
          >
            {company.stage === 'Bootstrapped'
              ? `Bootstrapped — no outside funding recorded for ${company.name}.`
              : `No rounds recorded yet for ${company.name}.`}
          </Empty>
        ) : null}
        <LockedSection
          {...lock}
          view={v('companyRounds')}
          shown={company.rounds?.length ?? 0}
          total={access.totals.rounds}
          noun="rounds"
          placeholder="rung"
        />
      </Block>

      <Block
        title="Investors"
        view={v('companyInvestors')}
        note={access.totals.investors > 0 ? `${access.totals.investors} on file` : undefined}
      >
        {company.investors && company.investors.length > 0 ? (
          <div className={`${panel} grid-cols-2 max-[600px]:grid-cols-1`}>
            {company.investors.map((inv) => (
              <div
                key={inv.id}
                className={`${cell} grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-1 px-[18px] py-4`}
              >
                {/* The investor's own profile wins; an outbound link is the
                    fallback for firms we have not resolved to a row yet. */}
                {inv.slug ? (
                  <Link
                    href={`/investors/${inv.slug}`}
                    prefetch={false}
                    className="font-display text-[15px] font-semibold text-ink underline underline-offset-[3px] hover:text-graphite-700"
                  >
                    {inv.name}
                  </Link>
                ) : inv.websiteUrl || inv.linkedinUrl ? (
                  <a
                    href={(inv.websiteUrl ?? inv.linkedinUrl)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-display text-[15px] font-semibold text-ink underline underline-offset-[3px] hover:text-graphite-700"
                  >
                    {inv.name}
                  </a>
                ) : (
                  <span className="font-display text-[15px] font-semibold text-ink">{inv.name}</span>
                )}
                <span className="text-right font-mono text-[11px] tracking-[0.04em] text-graphite-500 uppercase">
                  {inv.type}
                </span>
                <span className="col-span-full flex flex-wrap items-baseline gap-x-3 text-[13px] text-graphite-500">
                  <span>
                    {isUndisclosedRound(inv.firstRound)
                      ? 'First round undisclosed'
                      : `First round: ${inv.firstRound}`}
                    {/* S-1/Wikidata edges carry no round count; omit it rather than say "0". */}
                    {inv.rounds > 0 &&
                      ` · ${formatCount(inv.rounds)} ${inv.rounds === 1 ? 'round' : 'rounds'} recorded`}
                    <Citation citations={citations} entityId={inv.id} />
                  </span>
                  {inv.slug && (inv.websiteUrl || inv.linkedinUrl) ? (
                    <OutboundLink href={(inv.websiteUrl ?? inv.linkedinUrl)!}>
                      {inv.websiteUrl ? 'Website' : 'LinkedIn'}
                    </OutboundLink>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        ) : access.totals.investors === 0 ? (
          <Empty
            action="Add an investor"
            href={`/companies/${company.slug}/contribute?type=investor`}
          >
            No investors recorded yet for {company.name}.
          </Empty>
        ) : null}
        <LockedSection
          {...lock}
          view={v('companyInvestors')}
          shown={company.investors?.length ?? 0}
          total={access.totals.investors}
          noun="investors"
          placeholder="card"
        />
      </Block>

      <Block title="People" view={v('companyPeople')} note={access.totals.people > 0 ? 'Leadership' : undefined}>
        {company.people && company.people.length > 0 ? (
          <div className={`${panel} grid-cols-3 max-[860px]:grid-cols-1`}>
            {company.people.map((person) => (
              <div key={person.id} className={`${cell} flex flex-col gap-1 p-[18px]`}>
                {/* Linked only when the role resolved to a public person. A
                    suppressed or unresolved one keeps the name the filing
                    published — that is what the citation attests — as plain
                    text rather than a broken link. */}
                {person.personSlug ? (
                  <Link
                    href={`/people/${person.personSlug}`}
                    prefetch={false}
                    className="font-display text-[15px] font-semibold text-ink transition-colors hover:text-graphite-700"
                  >
                    {person.name}
                  </Link>
                ) : (
                  <span className="font-display text-[15px] font-semibold text-ink">
                    {person.name}
                  </span>
                )}
                <span className="text-[13px] text-graphite-700">
                  {person.role}
                  {person.title && person.title !== person.role ? ` · ${person.title}` : ''}
                </span>
                <span className="mt-1 font-mono text-xs text-graphite-500">
                  Since {person.since}
                  {person.prior ? ` · prev. ${person.prior}` : ''}
                  <Citation citations={citations} entityId={person.id} />
                </span>
                {person.linkedinUrl && (
                  <OutboundLink href={person.linkedinUrl}>LinkedIn</OutboundLink>
                )}
              </div>
            ))}
          </div>
        ) : access.totals.people === 0 ? (
          <Empty action="Add a team member" href={`/companies/${company.slug}/contribute?type=person`}>
            No people recorded yet for {company.name}.
          </Empty>
        ) : null}
        <LockedSection
          {...lock}
          view={v('companyPeople')}
          shown={company.people?.length ?? 0}
          total={access.totals.people}
          noun="people"
          placeholder="card"
        />
      </Block>

      <div className="grid grid-cols-2 gap-10 max-[860px]:grid-cols-1 max-[860px]:gap-0">
        <Block
          title="Acquisitions"
          view={v('companyAcquisitions')}
          note={access.totals.acquisitions > 0 ? `${access.totals.acquisitions} deals` : undefined}
        >
          {company.acquisitions && company.acquisitions.length > 0 ? (
            <ul className={`${panel} grid-cols-1`}>
              {company.acquisitions.map((deal) => (
                <Deal
                  key={deal.id}
                  name={deal.target}
                  amount={formatUsd(deal.amountUsd)}
                  date={formatDate(deal.date)}
                  note={deal.rationale}
                  cite={<Citation citations={citations} entityId={deal.id} />}
                />
              ))}
            </ul>
          ) : access.totals.acquisitions === 0 ? (
            <Empty
              action="Add an acquisition"
              href={`/companies/${company.slug}/contribute?type=acquisition`}
            >
              {company.name} has no recorded acquisitions.
            </Empty>
          ) : null}
          <LockedSection
            {...lock}
            view={v('companyAcquisitions')}
            shown={company.acquisitions?.length ?? 0}
            total={access.totals.acquisitions}
            noun="acquisitions"
            placeholder="row"
          />
        </Block>

        <Block title="Exits" view={v('companyExits')}>
          {company.exits && company.exits.length > 0 ? (
            <ul className={`${panel} grid-cols-1`}>
              {company.exits.map((exit) => (
                <Deal
                  key={exit.id}
                  name={exit.type}
                  amount={formatUsd(exit.valueUsd)}
                  date={formatDate(exit.date)}
                  note={exit.detail}
                  cite={<Citation citations={citations} entityId={exit.id} />}
                />
              ))}
            </ul>
          ) : access.totals.exits === 0 ? (
            <Empty action="Record an exit" href={`/companies/${company.slug}/contribute?type=exit`}>
              Still private — no exit on record.
            </Empty>
          ) : null}
          <LockedSection
            {...lock}
            view={v('companyExits')}
            shown={company.exits?.length ?? 0}
            total={access.totals.exits}
            noun="exits"
            placeholder="row"
          />
        </Block>
      </div>

      <Block title="Diversity investments" view={v('companyDiversity')}>
        {company.diversity && company.diversity.length > 0 ? (
          <div className={`${panel} grid-cols-3 max-[860px]:grid-cols-1`}>
            {company.diversity.map((d) => (
              <div key={d.id} className={`${cell} flex flex-col gap-1.5 px-[18px] py-5`}>
                <span className="font-mono text-2xl font-medium tracking-tight text-ink">
                  {d.value}
                </span>
                <span className="text-[13px] font-medium text-graphite-900">{d.label}</span>
                <span className="text-xs text-graphite-500">
                  {d.note}
                  <Citation citations={citations} entityId={d.id} />
                </span>
              </div>
            ))}
          </div>
        ) : access.totals.diversity === 0 ? (
          <Empty
            action="Add diversity data"
            href={`/companies/${company.slug}/contribute?type=diversity`}
          >
            No diversity signals recorded yet for {company.name}.
          </Empty>
        ) : null}
        <LockedSection
          {...lock}
          view={v('companyDiversity')}
          shown={company.diversity?.length ?? 0}
          total={access.totals.diversity}
          noun="signals"
          placeholder="card"
        />
      </Block>

      <footer className="mt-6 border-t border-line pt-7 pb-16 font-mono text-xs text-graphite-500">
        Data aggregated from SEC EDGAR, Wikidata, and community contributions. Spotted an error?{' '}
        <Link
          href={`/companies/${company.slug}/contribute?type=edit`}
          className="underline underline-offset-[3px] transition-colors hover:text-ink"
        >
          Propose a change
        </Link>{' '}
        or{' '}
        <Link href={`/report/company/${company.slug}`} className="underline underline-offset-[3px] transition-colors hover:text-ink">
          report an issue
        </Link>
        . Work at {company.name}?{' '}
        <Link
          href={`/companies/${company.slug}/claim`}
          className="underline underline-offset-[3px] transition-colors hover:text-ink"
        >
          This is my company
        </Link>
        .
      </footer>
    </div>
  );
}

function OutboundLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-xs tracking-[0.02em] text-graphite-700 underline underline-offset-[3px] transition-colors hover:text-ink"
    >
      {children}
    </a>
  );
}

/** A vertical's tooltip: the source label it was derived from, or who set it. */
function verticalSourceLabel(source: VerticalSource | undefined): string | undefined {
  if (!source) return undefined;
  const label = source.label ? ` · ${source.label}` : '';
  switch (source.scheme) {
    case 'sic':
      return `Companies House SIC${source.code ? ` ${source.code}` : ''}${label}`;
    case 'formD':
      return `SEC Form D industry group${label}`;
    case 'wikidata':
      return `Wikidata industry${label}`;
    case 'partner':
      return `partner industry${label}`;
    case 'contributor':
      return 'Set by a contributor';
  }
}

function Fact({
  label,
  value,
  cite,
}: {
  label: string;
  value: React.ReactNode;
  cite?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-[11px] tracking-[0.04em] text-graphite-500 uppercase">{label}</dt>
      <dd className="font-mono text-sm text-ink [overflow-wrap:anywhere]">
        {value}
        {cite}
      </dd>
    </div>
  );
}

function Deal({
  name,
  amount,
  date,
  note,
  cite,
}: {
  name: string;
  amount: string;
  date: string;
  note: string;
  cite?: React.ReactNode;
}) {
  return (
    <li className={`${cell} flex flex-col gap-1 px-[18px] py-4`}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-display text-[15px] font-semibold text-ink">{name}</span>
        <span className="font-mono text-sm text-ink">{amount}</span>
      </div>
      <span className="font-mono text-xs text-graphite-500">
        {date}
        {cite}
      </span>
      <p className="mt-0.5 text-[13px] text-graphite-700">{note}</p>
    </li>
  );
}

/** A gated section. Not rendered at all when the API says it is switched off
 *  for visitors; tagged for an admin who still sees it. */
function Block({
  title,
  note,
  view,
  children,
}: {
  title: string;
  note?: string;
  view?: SectionView;
  children: React.ReactNode;
}) {
  if (isDisabled(view)) return null;
  return (
    <section className="border-t border-line py-8">
      <SectionHeader
        title={
          <>
            {title}
            <AdminOnlyBadge view={view} className="ml-3 align-middle" />
          </>
        }
        note={note}
        size="md"
        className="mb-5 border-b-0 pb-0"
      />
      {children}
    </section>
  );
}

function Empty({
  children,
  action,
  href,
}: {
  children: React.ReactNode;
  action?: string;
  href?: string;
}) {
  return (
    <EmptyState
      action={
        action && href ? (
          <Button variant="outline" shape="pill" size="sm" href={href}>
            {action}
          </Button>
        ) : undefined
      }
    >
      {children}
    </EmptyState>
  );
}
