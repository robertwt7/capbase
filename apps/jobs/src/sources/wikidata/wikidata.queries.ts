/**
 * Pure SPARQL query builders for the Wikidata enrichment source. The seed
 * query finds every company carrying investor (P1951) statements; detail
 * queries then batch those QIDs through VALUES chunks.
 *
 * Properties used: P1951 investor, P856 website, P571 inception, P159 HQ,
 * P17 country, P452 industry, P1128 employees, P4264 LinkedIn id,
 * P112 founder, P169 CEO, P127 owned-by, P793 significant event
 * (Q184680 = IPO), P414 stock exchange, P31 instance-of, P4103 assets under
 * management, P1278 LEI, P5531 CIK, P2622 Companies House company ID,
 * P1616 SIREN, P2333 Norwegian organisation number, P5785 EU PIC,
 * P297 ISO 3166-1 alpha-2 (read off the P17 country item); qualifiers P580
 * start, P585 point,
 * P249 ticker symbol (on a P414 stock-exchange statement).
 *
 * Note P4103 (assets under management) is the AUM property — NOT P2403, which
 * is balance-sheet total assets and is unpopulated on private firms.
 */

import {
  EXCLUDED_INVESTOR_CLASSES,
  EXCLUDED_INVESTOR_QIDS,
  INVESTOR_FIRM_CLASSES,
} from './investor-class-map';

/** Chunk size for VALUES batching — stays well under the WDQS 60s timeout. */
export const WDQS_CHUNK_SIZE = 200;

export function chunkQids(qids: string[], size = WDQS_CHUNK_SIZE): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < qids.length; i += size) out.push(qids.slice(i, i + size));
  return out;
}

const LABEL_SERVICE = 'SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }';

function values(qids: string[]): string {
  return `VALUES ?company { ${qids.map((q) => `wd:${q}`).join(' ')} }`;
}

/** Wikidata's "project" class. The EIB lists itself as investor (P1951) on
 *  ~5.6k project items (a motorway, a water plant) — they are not companies. */
export const PROJECT_CLASS = 'Q170584';

/** Every company with at least one investor statement (~6.4k as of 2026-07),
 *  minus project items. */
export function seedQuery(): string {
  return `SELECT DISTINCT ?company WHERE { ?company wdt:P1951 ?investor . FILTER NOT EXISTS { ?company wdt:P31 wd:${PROJECT_CLASS} } }`;
}

/** The project items that carry an investor statement: what the old seed
 *  ingested and `purge-wikidata-projects` removes. */
export function projectItemsQuery(): string {
  return `SELECT DISTINCT ?p WHERE { ?p wdt:P31 wd:${PROJECT_CLASS} . ?p wdt:P1951 ?i . }`;
}

/** Company metadata (all OPTIONAL; multi-valued rows deduped first-wins downstream). */
export function detailsQuery(qids: string[]): string {
  return `SELECT ?company ?companyLabel ?companyDescription ?website ?inception ?hqLabel ?countryLabel ?countryCode ?industryLabel ?employees ?linkedinId ?lei ?cik ?chNumber ?siren ?orgnr ?pic ?ticker ?exchangeLabel WHERE {
  ${values(qids)}
  OPTIONAL { ?company wdt:P856 ?website . }
  OPTIONAL { ?company wdt:P571 ?inception . }
  OPTIONAL { ?company wdt:P159 ?hq . }
  OPTIONAL { ?company wdt:P17 ?country . OPTIONAL { ?country wdt:P297 ?countryCode . } }
  OPTIONAL { ?company wdt:P452 ?industry . }
  OPTIONAL { ?company wdt:P1128 ?employees . }
  OPTIONAL { ?company wdt:P4264 ?linkedinId . }
  OPTIONAL { ?company wdt:P1278 ?lei . }
  OPTIONAL { ?company wdt:P5531 ?cik . }
  OPTIONAL { ?company wdt:P2622 ?chNumber . }
  OPTIONAL { ?company wdt:P1616 ?siren . }
  OPTIONAL { ?company wdt:P2333 ?orgnr . }
  OPTIONAL { ?company wdt:P5785 ?pic . }
  # A listing, not a bare symbol: AAPL on two exchanges is two instruments, so
  # normalizeIdentifier('TICKER', …) rejects an unqualified symbol. Wikidata
  # models this with the EXCHANGE as the statement (P414) and the ticker as its
  # qualifier (pq:P249) — the same direction exitsQuery reads listings from —
  # so a company listed twice yields two rows, which the mapper accumulates.
  OPTIONAL {
    ?company p:P414 ?listingSt .
    ?listingSt ps:P414 ?exchange .
    ?listingSt pq:P249 ?ticker .
  }
  ${LABEL_SERVICE}
}`;
}

/** Company→investor edges, carrying the investor's P31 classes so the mapper can
 *  type it structurally. Development lenders and state bodies are filtered out —
 *  see EXCLUDED_INVESTOR_QIDS for why the EIB needs an explicit QID exclusion. */
export function investorsQuery(qids: string[]): string {
  return `SELECT ?company ?investor ?investorLabel ?class WHERE {
  ${values(qids)}
  ?company wdt:P1951 ?investor .
  OPTIONAL { ?investor wdt:P31 ?class . }
  FILTER (?investor NOT IN (${EXCLUDED_INVESTOR_QIDS.map((q) => `wd:${q}`).join(', ')}))
  FILTER NOT EXISTS {
    ?investor wdt:P31/wdt:P279* ?excluded .
    VALUES ?excluded { ${EXCLUDED_INVESTOR_CLASSES.map((q) => `wd:${q}`).join(' ')} }
  }
  ${LABEL_SERVICE}
}`;
}

/** Every entity that IS an investor firm by class (~640 today), independent of
 *  whether Wikidata records any P1951 edge for it. This is the investor-universe
 *  pass: it yields firms we can list even with an empty portfolio. */
export function investorFirmsQuery(): string {
  return `SELECT ?investor ?investorLabel ?investorDescription ?class ?website ?inception ?hqLabel ?countryLabel ?countryCode ?aum ?linkedinId ?lei ?cik ?chNumber ?siren ?orgnr ?pic WHERE {
  VALUES ?class { ${INVESTOR_FIRM_CLASSES.map((q) => `wd:${q}`).join(' ')} }
  ?investor wdt:P31 ?class .
  OPTIONAL { ?investor wdt:P856 ?website . }
  OPTIONAL { ?investor wdt:P571 ?inception . }
  OPTIONAL { ?investor wdt:P159 ?hq . }
  OPTIONAL { ?investor wdt:P17 ?country . OPTIONAL { ?country wdt:P297 ?countryCode . } }
  OPTIONAL { ?investor wdt:P4103 ?aum . }
  OPTIONAL { ?investor wdt:P4264 ?linkedinId . }
  OPTIONAL { ?investor wdt:P1278 ?lei . }
  OPTIONAL { ?investor wdt:P5531 ?cik . }
  OPTIONAL { ?investor wdt:P2622 ?chNumber . }
  OPTIONAL { ?investor wdt:P1616 ?siren . }
  OPTIONAL { ?investor wdt:P2333 ?orgnr . }
  OPTIONAL { ?investor wdt:P5785 ?pic . }
  FILTER (?investor NOT IN (${EXCLUDED_INVESTOR_QIDS.map((q) => `wd:${q}`).join(', ')}))
  ${LABEL_SERVICE}
}`;
}

/**
 * Founders (P112) and CEOs (P169), with the statement's optional start (P580)
 * and end (P582) qualifiers.
 *
 * `?company` is a variable name, not a claim: the same two properties describe
 * an investor FIRM's officers, so the investor-universe pass reuses this query
 * unchanged over firm QIDs. The role comes from the property identity, which is
 * why a Wikidata role can carry a controlled `kind` where free-text sources
 * cannot.
 *
 * `?person wdt:P31 wd:Q5` (instance of human) sits INSIDE each branch, and the
 * placement is load-bearing twice over. P112's range genuinely includes
 * organisations — Bloomberg Beta is "founded by" Bloomberg L.P., QIA by the
 * State of Qatar — and without the constraint a firm's corporate parent becomes
 * a Person row with a slug and a profile page. Measured over 200 firms it drops
 * 75 rows to 71, all four of them organisations; over 200 companies it drops
 * none. Placed *after* the UNION instead, the planner scans every human on
 * Wikidata and WDQS answers "upstream request timeout"; bound inside the branch
 * against an already-restricted ?person it is free.
 */
export function peopleQuery(qids: string[]): string {
  return `SELECT ?company ?person ?personLabel ?role ?start ?end WHERE {
  ${values(qids)}
  {
    ?company p:P112 ?st .
    ?st ps:P112 ?person .
    ?person wdt:P31 wd:Q5 .
    OPTIONAL { ?st pq:P580 ?start . }
    OPTIONAL { ?st pq:P582 ?end . }
    BIND("Founder" AS ?role)
  } UNION {
    ?company p:P169 ?st .
    ?st ps:P169 ?person .
    ?person wdt:P31 wd:Q5 .
    OPTIONAL { ?st pq:P580 ?start . }
    OPTIONAL { ?st pq:P582 ?end . }
    BIND("CEO" AS ?role)
  }
  ${LABEL_SERVICE}
}`;
}

/** Deals the company made: targets owned-by (P127) the company, date required. */
export function acquisitionsQuery(qids: string[]): string {
  return `SELECT ?company ?target ?targetLabel ?date WHERE {
  ${values(qids)}
  ?target p:P127 ?st .
  ?st ps:P127 ?company .
  ?st pq:P580 ?date .
  ${LABEL_SERVICE}
}`;
}

/** Exits: the company was acquired (owned-by with a dated start), or IPO'd
 *  (significant event = IPO, with listing start date as fallback). */
export function exitsQuery(qids: string[]): string {
  return `SELECT ?company ?kind ?acquirer ?acquirerLabel ?date WHERE {
  ${values(qids)}
  {
    ?company p:P127 ?st .
    ?st ps:P127 ?acquirer .
    ?st pq:P580 ?date .
    BIND("acq" AS ?kind)
  } UNION {
    ?company p:P793 ?ipo .
    ?ipo ps:P793 wd:Q184680 .
    OPTIONAL { ?ipo pq:P585 ?date . }
    BIND("ipo" AS ?kind)
  } UNION {
    ?company p:P414 ?listing .
    ?listing pq:P580 ?date .
    BIND("ipo" AS ?kind)
  }
  ${LABEL_SERVICE}
}`;
}
