// Meta descriptions for the profile pages (company, investor, fund, person).
//
// The descriptions are built from parts, not taken from one field, because the stored
// one-liner is often a source's stock line: every Innovate UK grantee's is "UK company
// funded by Innovate UK.", and every Form D issuer's is "Private securities offering
// disclosed via SEC Form D." Used alone (plus "Founded 2015 · London"), those gave tens
// of thousands of pages a short description that other pages also had, and Bing reports
// them as too short. So each description opens with something specific to the page (the
// entity's own prose, or a sentence built from its facts). Further sentences are added
// while they fit in DESCRIPTION_MAX.
//
// Every fact is read through the same masking and section rules as the page: a field the
// API withheld (`masked`) is skipped, and so is the count of a section switched off for
// visitors, so a description can never state what the page hides.

import type {
  CompanyDetailResponse,
  FundDetailResponse,
  GatedSection,
  GateView,
  InvestorDetailResponse,
  InvestorType,
  PersonDetailResponse,
} from '@repo/api';

import { isMasked } from '@/components/Masked';

import { countryName, formatCount, formatUsd, foundedYear, isUndisclosedRound } from './format';
import { isDisabled, sectionView } from './gate';

/** Search engines show about this much; longer is cut in the snippet. */
export const DESCRIPTION_MAX = 160;

/** A one-liner shorter than this is likely a source's stock line, so the description
 *  field (which names the company) is preferred when it is longer. */
const SUMMARY_MIN = 100;

const TAIL = {
  company: 'Free, open company data on Capbase.',
  investor: 'Free, open investor data on Capbase.',
  fund: 'Free, open fund data on Capbase.',
  person: 'Free, open people data on Capbase.',
} as const;

type Part = string | null | undefined | false;

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A stored place, or null for a placeholder ("Undisclosed", "Unknown") some sources write. */
const placeOf = (hq: string | null | undefined): string | null => {
  const s = squash(hq ?? '');
  return s && !/^(undisclosed|unknown|n\/?a|none|-+)$/i.test(s) ? s : null;
};

/** One sentence, ending in terminal punctuation. */
function sentence(text: string): string {
  const s = squash(text);
  return /[.!?…]$/.test(s) ? s : `${s}.`;
}

/**
 * `text` cut to fit in `max`: whole sentences where at least 60 characters of them fit,
 * otherwise cut at a word boundary and ended with "…".
 */
export function clip(text: string, max = DESCRIPTION_MAX): string {
  const s = squash(text);
  if (s.length <= max) return s;
  // A sentence ends at . ! ? followed by a space and a capital. "Inc. filed" is not a sentence end.
  let cut = -1;
  for (const m of s.matchAll(/[.!?](?=\s+[A-Z0-9])/g)) {
    if (m.index + 1 > max) break;
    cut = m.index + 1;
  }
  if (cut >= 60) return s.slice(0, cut);
  const room = s.slice(0, max - 1);
  const space = room.lastIndexOf(' ');
  return `${(space > max / 2 ? room.slice(0, space) : room).replace(/[\s,;:.–—-]+$/, '')}…`;
}

/**
 * The lead (always present, clipped if needed), then each optional sentence in order
 * that still fits. A sentence that does not fit is skipped and the next ones are still
 * tried, since a shorter one later in the list may fit.
 */
export function composeDescription(lead: string, optional: Part[]): string {
  let out = clip(sentence(lead));
  for (const part of optional) {
    if (!part) continue;
    const next = `${out} ${sentence(part)}`;
    if (next.length <= DESCRIPTION_MAX) out = next;
  }
  return out;
}

/** "a", "b and c". */
function listJoin(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${formatCount(n)} ${n === 1 ? one : many}`;

const article = (word: string) => (/^[aeiou]/i.test(word) ? 'an' : 'a');

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A count the page may show: the section is not switched off for this viewer. */
function sectionCount(detail: { gate?: GateView }, key: GatedSection, n: number): number {
  return isDisabled(sectionView(detail, key)) ? 0 : n;
}

/** "a fintech company based in London, founded in 2015" (no leading article when `bare`). */
function companyPhrase(kind: string, place: string | null, founded: string | null): string {
  return `${kind}${place ? ` based in ${place}` : ''}${founded ? `, founded in ${founded}` : ''}`;
}

export function companyDescription(detail: CompanyDetailResponse): string {
  const { company, access } = detail;
  const shown = (field: string) => !isMasked(company, field);

  const oneLiner = (shown('oneLiner') && squash(company.oneLiner ?? '')) || '';
  const longer = (shown('description') && squash(company.description ?? '')) || '';
  const prose = oneLiner.length >= SUMMARY_MIN ? oneLiner : longer.length > oneLiner.length ? longer : oneLiner;

  const sector = shown('primarySector') && company.primarySector ? lowerFirst(company.primarySector) : null;
  const kind = sector ? `${sector} company` : 'company';
  const place =
    (shown('hq') && placeOf(company.hq)) || (shown('countryCode') && countryName(company.countryCode)) || null;
  const founded = shown('founded') ? foundedYear(company.founded) : null;
  const closed = shown('operatingStatus') && company.operatingStatus === 'Closed';

  // With prose as the lead, restate only what the prose does not already say.
  const lead = prose
    ? prose
    : `${company.name} ${closed ? 'was' : 'is'} ${article(kind)} ${companyPhrase(kind, place, founded)}`;
  const extraPlace = place && !prose.includes(place) ? place : null;
  const extraFounded = founded && !prose.includes(founded) ? founded : null;
  const profile =
    prose && (sector || extraPlace || extraFounded)
      ? upperFirst(companyPhrase(sector ? kind : 'Company', extraPlace, extraFounded))
      : null;

  const rounds = sectionCount(detail, 'companyRounds', access.totals.rounds);
  const raised = shown('totalRaisedUsd') && company.totalRaisedUsd > 0 ? formatUsd(company.totalRaisedUsd) : null;
  const investors = sectionCount(detail, 'companyInvestors', access.totals.investors);
  const people = sectionCount(detail, 'companyPeople', access.totals.people);
  const acquisitions = sectionCount(detail, 'companyAcquisitions', access.totals.acquisitions);
  const records = [
    rounds > 0 && (raised ? `${raised} raised across ${plural(rounds, 'funding round')}` : plural(rounds, 'funding round')),
    rounds === 0 && raised && `${raised} raised`,
    investors > 0 && plural(investors, 'investor'),
    people > 0 && plural(people, 'person', 'people'),
    acquisitions > 0 && plural(acquisitions, 'acquisition'),
  ].filter((p): p is string => Boolean(p));

  // `latestRound` is already null when the rounds section is switched off.
  const latest = detail.latestRound;
  const latestLine =
    latest && !isUndisclosedRound(latest.stage) && `Latest round: ${squash(latest.stage)} (${latest.date.slice(0, 4)})`;

  return composeDescription(lead, [
    profile,
    records.length > 0 && `${upperFirst(listJoin(records))} on record`,
    latestLine,
    TAIL.company,
  ]);
}

/** "Acme funding: 4 rounds, 12 investors" says what the page holds; with neither
 *  count (or both sections switched off) the generic title. */
export function companyTitle(detail: CompanyDetailResponse): string {
  const { company, access } = detail;
  const rounds = sectionCount(detail, 'companyRounds', access.totals.rounds);
  const investors = sectionCount(detail, 'companyInvestors', access.totals.investors);
  const counts = [rounds > 0 && plural(rounds, 'round'), investors > 0 && plural(investors, 'investor')]
    .filter((p): p is string => Boolean(p))
    .join(', ');
  return counts ? `${company.name} funding: ${counts}` : `${company.name} — Funding, Investors & Profile`;
}

/** How a firm of each type is named in a sentence ("… is a venture capital firm"). */
const INVESTOR_NOUN: Record<InvestorType, string> = {
  Venture: 'venture capital firm',
  Growth: 'growth equity investor',
  Angel: 'angel investor',
  Corporate: 'corporate investor',
  'Private equity': 'private equity firm',
  Accelerator: 'accelerator',
  'Hedge fund': 'hedge fund manager',
  'Sovereign wealth': 'sovereign wealth fund',
  'Pension fund': 'pension fund',
  Endowment: 'endowment',
  Foundation: 'foundation',
  'Family office': 'family office',
  Insurance: 'insurance investor',
  Bank: 'bank',
  'Wealth manager': 'wealth manager',
  'Asset manager': 'asset manager',
  'Fund of funds': 'fund of funds',
  Government: 'government investor',
};

export function investorDescription(investor: InvestorDetailResponse): string {
  const shown = (field: string) => !isMasked(investor, field);

  const prose = (shown('description') && squash(investor.description ?? '')) || '';
  const noun = (shown('type') && investor.type && INVESTOR_NOUN[investor.type]) || 'investor';
  const place =
    (shown('hq') && placeOf(investor.hq)) || (shown('countryCode') && countryName(investor.countryCode)) || null;
  const founded = shown('foundedYear') && investor.foundedYear ? String(investor.foundedYear) : null;
  const lead =
    prose ||
    `${investor.name} is ${article(noun)} ${noun}${place ? ` based in ${place}` : ''}${founded ? `, founded in ${founded}` : ''}`;

  const portfolio = sectionCount(investor, 'investorPortfolio', investor.portfolioCount);
  const funds = sectionCount(investor, 'investorFunds', investor.namedFundCount);
  const assets = shown('assetsUsd') && investor.assetsUsd ? `${formatUsd(investor.assetsUsd)} in fund assets` : null;
  const people = sectionCount(investor, 'investorPeople', investor.peopleCount);
  const commitments = sectionCount(investor, 'investorCommitments', investor.commitmentCount);
  const records = [
    portfolio > 0 && plural(portfolio, 'portfolio company', 'portfolio companies'),
    funds > 0 && plural(funds, 'fund'),
    assets,
    commitments > 0 && plural(commitments, 'fund commitment'),
    people > 0 && plural(people, 'person', 'people'),
  ].filter((p): p is string => Boolean(p));

  return composeDescription(lead, [
    records.length > 0 && `${upperFirst(listJoin(records))} on record`,
    TAIL.investor,
  ]);
}

export function fundDescription(detail: FundDetailResponse): string {
  const { fund } = detail;
  const shown = (field: string) => !isMasked(fund, field);

  const strategy =
    shown('strategy') && fund.strategy && fund.strategy !== 'Other' ? `${lowerFirst(fund.strategy)} fund` : 'private fund';
  const vintage = shown('vintageYear') && fund.vintageYear ? `, vintage ${fund.vintageYear}` : '';
  const lead = `${fund.name} is ${article(strategy)} ${strategy} managed by ${fund.manager.name}${vintage}`;

  const commitments = sectionCount(detail, 'fundCommitments', detail.commitmentCount);
  const records = [
    shown('closedUsd') && fund.closedUsd ? `${formatUsd(fund.closedUsd)} closed` : null,
    shown('targetUsd') && fund.targetUsd ? `a ${formatUsd(fund.targetUsd)} target` : null,
    shown('grossAssetsUsd') && fund.grossAssetsUsd ? `${formatUsd(fund.grossAssetsUsd)} in gross assets` : null,
    commitments > 0 && plural(commitments, 'LP commitment'),
  ].filter((p): p is string => Boolean(p));

  return composeDescription(lead, [
    records.length > 0 && `${upperFirst(listJoin(records))} on record`,
    TAIL.fund,
  ]);
}

export function personDescription(person: PersonDetailResponse): string {
  const rolesOn = !isDisabled(sectionView(person, 'personRoles'));
  const orgName = (r: PersonDetailResponse['roles'][number]) => r.company?.name ?? r.investor?.name ?? null;
  const roles = rolesOn ? person.roles : [];
  const first = roles.find((r) => orgName(r));
  const orgs = [...new Set(roles.map(orgName).filter((n): n is string => Boolean(n)))];

  const lead = first ? `${person.name}: ${squash(first.role)} at ${orgName(first)}` : `${person.name} on Capbase`;
  const others = orgs.filter((o) => o !== (first && orgName(first))).slice(0, 3);
  const summary =
    rolesOn && person.roleCount > 1
      ? `${plural(person.roleCount, 'role')} across ${plural(Math.max(person.organisationCount, 1), 'organisation')}${
          others.length > 0 ? `, including ${listJoin(others)}` : ''
        }`
      : null;
  if (summary) {
    const full = composeDescription(lead, [summary, TAIL.person]);
    if (full.includes(sentence(summary))) return full;
  }
  // The long version did not fit after a long lead: the count alone may.
  const short = rolesOn && person.roleCount > 1 ? `${plural(person.roleCount, 'role')} on record` : null;
  return composeDescription(lead, [short, TAIL.person]);
}
