import { describe, it, expect } from '@jest/globals';

import {
  WDQS_CHUNK_SIZE,
  acquisitionsQuery,
  chunkQids,
  detailsQuery,
  exitsQuery,
  investorFirmsQuery,
  investorsQuery,
  peopleQuery,
  projectItemsQuery,
  seedQuery,
} from './wikidata.queries';

describe('chunkQids', () => {
  it('splits into pages of 200 by default', () => {
    const qids = Array.from({ length: 450 }, (_, i) => `Q${i + 1}`);
    const chunks = chunkQids(qids);
    expect(WDQS_CHUNK_SIZE).toBe(200);
    expect(chunks.map((c) => c.length)).toEqual([200, 200, 50]);
    expect(chunks[0]![0]).toBe('Q1');
    expect(chunks[2]![49]).toBe('Q450');
  });

  it('returns no chunks for an empty list', () => {
    expect(chunkQids([])).toEqual([]);
  });
});

describe('query builders', () => {
  const qids = ['Q1', 'Q2'];

  it('seed query selects companies with investor (P1951) statements', () => {
    expect(seedQuery()).toContain('wdt:P1951');
    expect(seedQuery()).toContain('SELECT DISTINCT ?company');
  });

  it('seed query excludes project items (the EIB’s P1951 statements on projects)', () => {
    expect(seedQuery()).toContain('FILTER NOT EXISTS { ?company wdt:P31 wd:Q170584 }');
  });

  it('project query lists the project items carrying an investor statement', () => {
    const q = projectItemsQuery();
    expect(q).toContain('?p wdt:P31 wd:Q170584');
    expect(q).toContain('?p wdt:P1951 ?i');
  });

  it.each([
    ['details', detailsQuery(qids)],
    ['investors', investorsQuery(qids)],
    ['people', peopleQuery(qids)],
    ['acquisitions', acquisitionsQuery(qids)],
    ['exits', exitsQuery(qids)],
  ])('%s query batches QIDs via VALUES and uses the English label service', (_name, query) => {
    expect(query).toContain('VALUES ?company { wd:Q1 wd:Q2 }');
    expect(query).toContain('SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }');
  });

  it('people query unions founders (P112) and CEOs (P169)', () => {
    const q = peopleQuery(qids);
    expect(q).toContain('ps:P112');
    expect(q).toContain('ps:P169');
    expect(q).toContain('"Founder"');
    expect(q).toContain('"CEO"');
  });

  it('people query admits only humans', () => {
    // P112's range includes organisations: Bloomberg Beta is "founded by"
    // Bloomberg L.P. Without this a firm's corporate parent becomes a Person
    // row with a slug and a profile page.
    expect(peopleQuery(qids)).toContain('?person wdt:P31 wd:Q5 .');
  });

  it('people query reads both statement dates', () => {
    const q = peopleQuery(qids);
    expect(q).toContain('pq:P580 ?start');
    expect(q).toContain('pq:P582 ?end');
  });

  it('acquisitions query requires a dated owned-by statement', () => {
    const q = acquisitionsQuery(qids);
    expect(q).toContain('ps:P127 ?company');
    expect(q).toContain('pq:P580 ?date');
  });

  it('exits query covers acquisitions, IPO events and listings', () => {
    const q = exitsQuery(qids);
    expect(q).toContain('ps:P127 ?acquirer');
    expect(q).toContain('wd:Q184680');
    expect(q).toContain('p:P414');
  });

  it('investors query excludes the European Investment Bank and lender classes', () => {
    const q = investorsQuery(qids);
    // EIB carries no `development bank` class, so the QID exclusion is the only
    // thing that keeps it out — it was 79% of all P1951 edges.
    expect(q).toContain('wd:Q192247');
    expect(q).toContain('FILTER NOT EXISTS');
    expect(q).toContain('wd:Q1345691'); // international financial institution
    expect(q).toContain('wd:Q5266746'); // development bank
  });

  it('investors query selects the P31 classes used for structural typing', () => {
    expect(investorsQuery(qids)).toContain('OPTIONAL { ?investor wdt:P31 ?class . }');
  });

  it('details query asks for the LEI, CIK and ticker identifiers', () => {
    const q = detailsQuery(qids);
    expect(q).toContain('wdt:P1278'); // LEI
    expect(q).toContain('wdt:P5531'); // SEC CIK
  });

  it('details query asks for the SIREN, Norwegian organisation number and EU PIC', () => {
    const q = detailsQuery(qids);
    expect(q).toContain('OPTIONAL { ?company wdt:P1616 ?siren . }');
    expect(q).toContain('OPTIONAL { ?company wdt:P2333 ?orgnr . }');
    expect(q).toContain('OPTIONAL { ?company wdt:P5785 ?pic . }');
    expect(q).toMatch(/SELECT .*\?siren \?orgnr \?pic/);
  });

  it('reads the ticker off the listing statement, so the exchange comes with it', () => {
    // A bare symbol is not an identifier: AAPL on two exchanges is two
    // instruments. Wikidata puts the EXCHANGE on the statement (P414) and the
    // ticker on its qualifier — verified against the live endpoint, where
    // Apple's AAPL/6689 and Tesla's TSLA/TL0/0R0X all sit this way round.
    const q = detailsQuery(qids);
    expect(q).toContain('p:P414 ?listingSt');
    expect(q).toContain('?listingSt ps:P414 ?exchange');
    expect(q).toContain('?listingSt pq:P249 ?ticker');
    expect(q).not.toContain('wdt:P249');
  });
});

describe('investorFirmsQuery', () => {
  it('enumerates the investor firm classes without needing a P1951 edge', () => {
    const q = investorFirmsQuery();
    expect(q).toContain('VALUES ?class { wd:Q3487908 wd:Q5418962 wd:Q4086495 wd:Q1132207 wd:Q105611 wd:Q1061648 }');
    expect(q).toContain('?investor wdt:P31 ?class .');
    expect(q).not.toContain('wdt:P1951');
  });

  it('pulls the firm profile fields, using P4103 for AUM (not P2403)', () => {
    const q = investorFirmsQuery();
    expect(q).toContain('wdt:P856'); // website
    expect(q).toContain('wdt:P571'); // inception
    expect(q).toContain('wdt:P159'); // headquarters
    expect(q).toContain('wdt:P4103'); // assets under management
    expect(q).not.toContain('wdt:P2403'); // total assets — the wrong property
    expect(q).toContain('SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }');
  });

  it('excludes the EIB from the firm universe too', () => {
    expect(investorFirmsQuery()).toContain('wd:Q192247');
  });

  it('asks firms for the LEI and CIK identifiers too', () => {
    const q = investorFirmsQuery();
    expect(q).toContain('wdt:P1278');
    expect(q).toContain('wdt:P5531');
  });

  it('asks firms for the EU register identifiers too', () => {
    const q = investorFirmsQuery();
    expect(q).toContain('OPTIONAL { ?investor wdt:P1616 ?siren . }');
    expect(q).toContain('OPTIONAL { ?investor wdt:P2333 ?orgnr . }');
    expect(q).toContain('OPTIONAL { ?investor wdt:P5785 ?pic . }');
  });
});
