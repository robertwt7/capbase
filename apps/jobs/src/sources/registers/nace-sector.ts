import type { Sector } from '@repo/api';

/**
 * NACE class → canonical Sector, for the European registers: Brønnøysund
 * (SN2025, `62.100`, since 2025-09) and SIRENE (NAF rev. 2 `62.01Z` until the
 * January 2027 stock, NAF 2025 `62.10` after). Every one of them is NACE at the
 * four-digit class, so one table serves both and keeps working across the
 * Rev. 2 → Rev. 2.1 switch.
 *
 * The bands mirror `companies-house/sic-sector.ts` (SIC 2007 is NACE Rev. 2
 * plus a digit), FIRST MATCH WINS, with the Rev. 2.1 carve-outs: holding
 * activities (64.20 / 64.21 / 64.22) and funds and trusts (64.3x) say nothing
 * about what a group does, so they map to null like SIC 64201–64306. Where the
 * two revisions disagree the rule follows the activity, not the number:
 * development of building projects (Rev. 2 41.10) is real estate, the 2.1
 * 41.00 is construction; biotech R&D (Rev. 2 72.11) is healthcare, the 2.1
 * merged 72.10 is engineering R&D.
 *
 * Fintech, Artificial intelligence, Climate and Enterprise SaaS are never
 * produced — no NACE class states them.
 */
const RULES: readonly [number, number, Sector | null][] = [
  // Explicit nulls first: financial in form, silent about the business.
  [6420, 6422, null], // holding companies (Rev. 2 64.20; 2.1 64.21, 64.22)
  [6430, 6439, null], // trusts, funds and similar financial entities

  [6200, 6299, 'Technology'], // computer programming, consultancy
  [6310, 6319, 'Technology'], // data processing, hosting, web portals
  [5820, 5829, 'Technology'], // software publishing
  [2600, 2699, 'Technology'], // computer, electronic and optical products

  [5800, 5899, 'Media & telecom'], // publishing (rest)
  [5900, 5999, 'Media & telecom'], // film, video, TV, music
  [6000, 6099, 'Media & telecom'], // broadcasting, news agencies
  [6100, 6199, 'Media & telecom'], // telecommunications
  [6390, 6399, 'Media & telecom'], // other information services
  [7300, 7399, 'Media & telecom'], // advertising, market research

  [6410, 6419, 'Financial services'], // banking
  [6490, 6499, 'Financial services'], // leasing, credit, other finance
  [6500, 6599, 'Financial services'], // insurance, pensions
  [6600, 6699, 'Financial services'], // auxiliary financial services

  [2100, 2199, 'Healthcare'], // pharmaceuticals
  [3250, 3250, 'Healthcare'], // medical and dental instruments
  [7211, 7211, 'Healthcare'], // R&D on biotechnology (Rev. 2)
  [8600, 8699, 'Healthcare'], // human health
  [8700, 8799, 'Healthcare'], // residential care

  [500, 999, 'Energy'], // mining of coal, oil & gas extraction
  [1900, 1999, 'Energy'], // coke and refined petroleum
  [3500, 3599, 'Energy'], // electricity, gas, steam

  [4110, 4110, 'Real estate'], // development of building projects (Rev. 2)
  [6800, 6899, 'Real estate'], // real estate activities

  [1000, 3399, 'Industrials'], // manufacturing (rest)
  [4100, 4399, 'Industrials'], // construction (rest)
  [7100, 7199, 'Industrials'], // architecture, engineering, testing
  [7210, 7219, 'Industrials'], // natural-science and engineering R&D (rest)

  [4500, 4799, 'Consumer & retail'], // motor trade, wholesale, retail
  [5500, 5599, 'Consumer & retail'], // accommodation
  [5600, 5699, 'Consumer & retail'], // food and beverage service

  [4900, 5399, 'Transport'], // land, water, air transport, warehousing, post

  [8500, 8599, 'Education'],
];

/**
 * The four-digit NACE class of a code, as a number: `62.100` (SN2025), `62.10`
 * (NACE 2025), `6210` and `62.01Z` (NAF rev. 2) all read. A division-only code
 * (`62`) reads as its first class (6200). Null for anything else.
 */
export function naceClass(code: string | null | undefined): number | null {
  const m = /^\s*(\d{2})(?:\.?(\d{1,2}))?/.exec(code ?? '');
  if (!m) return null;
  const group = (m[2] ?? '').padEnd(2, '0');
  return Number(`${m[1]}${group}`);
}

/** Sector for a NACE / NAF / SN code, or null when the code does not state one. */
export function sectorFromNace(code: string | null | undefined): Sector | null {
  const cls = naceClass(code);
  if (cls === null) return null;
  for (const [low, high, sector] of RULES) {
    if (cls >= low && cls <= high) return sector;
  }
  return null;
}
