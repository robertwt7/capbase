import { describe, expect, it } from '@jest/globals';

import type { CsvRow } from '../../util/csv';
import type { NormalizedRecord } from '../ingestion-source';
import { CordisAggregator, participationAmount, roundName, type UsdRates } from './cordis.parser';

/** 1.10 USD per EUR from 1999 on; nothing before. */
const fx: UsdRates = {
  usdPer: (currency, date) => (currency === 'EUR' && date >= '1999-01-04' ? 1.1 : null),
};

const project = (over: CsvRow = {}): CsvRow => ({
  id: '101069359',
  acronym: 'SolDAC',
  startDate: '2022-09-01',
  ecSignatureDate: '2022-06-15',
  fundingScheme: 'HORIZON-RIA',
  ...over,
});

const org = (over: CsvRow = {}): CsvRow => ({
  projectID: '101069359',
  organisationID: '912743326',
  vatNumber: 'ESB98896137',
  name: 'LOMARTOV SL',
  SME: 'true',
  activityType: 'PRC',
  city: 'BURJASSOT',
  country: 'ES',
  organizationURL: '',
  role: 'participant',
  ecContribution: '299250',
  netEcContribution: '299250',
  ...over,
});

function aggregate(projects: CsvRow[], orgs: CsvRow[], programme = 'HORIZON') {
  const a = new CordisAggregator(fx);
  a.startProgramme(programme);
  projects.forEach((p) => a.addProject(p));
  orgs.forEach((o) => a.addParticipation(o));
  return a;
}

describe('participationAmount', () => {
  it('takes net, else ec', () => {
    expect(participationAmount({ netEcContribution: '1500.5', ecContribution: '0' })).toBe(1500.5);
    expect(participationAmount({ netEcContribution: '', ecContribution: '309235.2' })).toBe(309235.2);
    expect(participationAmount({ netEcContribution: '', ecContribution: '' })).toBeNaN();
    expect(participationAmount({ netEcContribution: 'n/a', ecContribution: '1' })).toBeNaN();
  });
});

describe('roundName', () => {
  it('names the EIC Accelerator and the SME Instrument phases', () => {
    expect(roundName('HORIZON', 'HORIZON-EIC-ACC-BF')).toBe('Horizon Europe grant — EIC Accelerator');
    expect(roundName('HORIZON', 'HORIZON-EIC-ACC')).toBe('Horizon Europe grant — EIC Accelerator');
    expect(roundName('h2020', 'SME-2')).toBe('H2020 grant — SME Instrument phase 2');
    expect(roundName('h2020', 'SME-2b')).toBe('H2020 grant — SME Instrument phase 2');
    expect(roundName('h2020', 'SME-1')).toBe('H2020 grant — SME Instrument phase 1');
    expect(roundName('fp7', 'CP')).toBe('FP7 grant');
    expect(roundName('HORIZON', '')).toBe('Horizon Europe grant');
  });
});

describe('CordisAggregator', () => {
  it('keeps a private for-profit participant as a EUR grant with its USD equivalent', () => {
    const [r] = aggregate([project()], [org()]).records();
    expect(r).toMatchObject({
      source: 'CORDIS',
      companyExternalId: '912743326',
      company: {
        name: 'Lomartov SL',
        legalName: 'LOMARTOV SL',
        hq: 'Burjassot, Spain',
        countryCode: 'ES',
        stage: 'Seed',
        totalRaisedUsd: 0,
        identifiers: [{ scheme: 'PIC', value: '912743326' }],
      },
      rounds: [
        {
          externalId: '101069359:912743326',
          name: 'Horizon Europe grant',
          date: '2022-09-01',
          kind: 'Grant',
          currency: 'EUR',
          amountLocal: 299250,
        },
      ],
    });
    expect(r!.rounds![0]!.amountUsd).toBeCloseTo(329175);
  });

  it('drops universities, research and public bodies (activityType ≠ PRC)', () => {
    const a = aggregate([project()], [org({ activityType: 'HES' }), org({ activityType: 'REC' }), org({ activityType: '' })]);
    expect(a.size).toBe(0);
    expect(a.drops.notPrivate).toBe(3);
  });

  it('takes net, else ec, and drops participations with no money', () => {
    const a = aggregate(
      [project()],
      [
        org({ organisationID: '111111111', netEcContribution: '', ecContribution: '1000' }),
        org({ organisationID: '222222222', netEcContribution: '0', ecContribution: '0', role: 'associatedPartner' }),
        org({ organisationID: '333333333', netEcContribution: '-5', ecContribution: '' }),
      ],
    );
    expect(a.records().map((r) => r.companyExternalId)).toEqual(['111111111']);
    expect(a.drops.noAmount).toBe(2);
  });

  it('keeps a participation that ended early: the money was paid', () => {
    const a = aggregate([project()], [org({ endOfParticipation: 'true' })]);
    expect(a.size).toBe(1);
  });

  it('drops an unknown project, an invalid PIC, and a project with no date', () => {
    const a = aggregate(
      [project({ id: '1', startDate: '', ecSignatureDate: '' })],
      [org({ projectID: '999' }), org({ organisationID: '12' }), org({ projectID: '1' })],
    );
    expect(a.size).toBe(0);
    expect(a.drops).toMatchObject({ unknownProject: 1, noPic: 1, noDate: 1 });
  });

  it('falls back to the signature date, and drops a date with no FX rate', () => {
    const a = aggregate(
      [project({ id: '1', startDate: '', ecSignatureDate: '2014-02-03' }), project({ id: '2', startDate: '1998-05-01' })],
      [org({ projectID: '1' }), org({ projectID: '2', organisationID: '111111111' })],
    );
    expect(a.records()[0]!.rounds![0]!.date).toBe('2014-02-03');
    expect(a.drops.noFx).toBe(1);
  });

  it('counts a project row whose columns shifted (an under-escaped quote)', () => {
    const a = aggregate(
      [project({ id: 'an objective that spilled', startDate: '2022-01-01' }), project({ id: '5', startDate: 'SIGNED' })],
      [],
    );
    expect(a.drops.projectsMalformed).toBe(2);
    expect(a.projectCount).toBe(0);
  });

  it('maps EL to GR and reads the first of a doubled country', () => {
    const [gr] = aggregate([project()], [org({ country: 'EL', city: 'Athina' })]).records();
    expect(gr!.company.countryCode).toBe('GR');
    expect(gr!.company.hq).toBe('Athina, Greece');
    const [es] = aggregate([project()], [org({ country: 'ES;ES' })]).records();
    expect(es!.company.countryCode).toBe('ES');
    const [xk] = aggregate([project()], [org({ country: 'XK', city: 'PRISTINA' })]).records();
    expect(xk!.company.countryCode).toBeNull();
    expect(xk!.company.hq).toBe('Pristina');
  });

  it('reads the SIREN out of a checksum-valid French VAT number, never storing the VAT', () => {
    const [r] = aggregate([project()], [org({ country: 'FR', vatNumber: 'FR32319632790', name: 'ACME SAS' })]).records();
    expect(r!.company.identifiers).toEqual([
      { scheme: 'PIC', value: '912743326' },
      { scheme: 'SIREN', value: '319632790' },
    ]);
  });

  it('ignores a French VAT number whose key does not check', () => {
    const [r] = aggregate([project()], [org({ country: 'FR', vatNumber: 'FR33319632790' })]).records();
    expect(r!.company.identifiers).toEqual([{ scheme: 'PIC', value: '912743326' }]);
  });

  it('reads the organisation number out of a Norwegian VAT number', () => {
    const [r] = aggregate([project()], [org({ country: 'NO', vatNumber: 'NO925971154MVA' })]).records();
    expect(r!.company.identifiers).toContainEqual({ scheme: 'BRREG', value: '925971154' });
  });

  it('sums a repeated (project, PIC) participation into one grant', () => {
    const [r] = aggregate([project()], [org(), org({ netEcContribution: '700.5' })]).records();
    expect(r!.rounds).toHaveLength(1);
    expect(r!.rounds![0]!.amountLocal).toBe(299950.5);
  });

  it('one record per PIC across programmes; the latest participation names it', () => {
    const a = new CordisAggregator(fx);
    a.startProgramme('fp7');
    a.addProject(project({ id: '255742', startDate: '2010-04-01', fundingScheme: 'CP' }));
    a.addParticipation(org({ projectID: '255742', name: 'OLD NAME LTD', SME: '' }));
    a.startProgramme('HORIZON');
    a.addProject(project({ id: '101190000', startDate: '2024-01-01', fundingScheme: 'HORIZON-EIC-ACC' }));
    a.addParticipation(org({ projectID: '101190000', name: 'New Name GmbH', SME: 'false' }));
    // The FP7 project table was released when the next programme started.
    a.addParticipation(org({ projectID: '255742' }));

    const [r] = a.records();
    expect(r!.company.name).toBe('New Name GmbH');
    expect(r!.company.stage).toBe('Late stage');
    expect(r!.rounds!.map((x) => x.name)).toEqual(['Horizon Europe grant — EIC Accelerator', 'FP7 grant']);
    expect(r!.company.description).toBe(
      "New Name GmbH took part in 2 EU-funded projects since 2010, published in the European Commission's CORDIS dataset.",
    );
    expect(a.drops.unknownProject).toBe(1);
  });

  it('marks a firm that ever said SME as Seed', () => {
    const [r] = aggregate(
      [project(), project({ id: '2', startDate: '2023-01-01' })],
      [org({ SME: 'false' }), org({ projectID: '2', SME: 'true' })],
    ).records();
    expect(r!.company.stage).toBe('Seed');
  });

  it('keeps an identifying website and its domain; drops a social host', () => {
    const [r] = aggregate([project()], [org({ organizationURL: 'http://www.lomartov.com' })]).records();
    expect(r!.company).toMatchObject({ domain: 'lomartov.com', websiteUrl: 'http://www.lomartov.com' });
    const [s] = aggregate([project()], [org({ organizationURL: 'https://www.linkedin.com/company/x' })]).records();
    expect(s!.company.domain).toBeUndefined();
  });

  it('sorts most grants first', () => {
    const a = aggregate(
      [project(), project({ id: '2' })],
      [org({ organisationID: '111111111' }), org({ projectID: '2', organisationID: '222222222' }), org({ organisationID: '222222222' })],
    );
    expect(a.records().map((r) => r.companyExternalId)).toEqual(['222222222', '111111111']);
  });

  it('hands out the same records in batches, draining as it goes', () => {
    const projects = [project(), project({ id: '2' }), project({ id: '3' })];
    const orgs = [
      org({ organisationID: '111111111' }),
      org({ projectID: '2', organisationID: '222222222' }),
      org({ organisationID: '222222222' }),
      org({ projectID: '3', organisationID: '333333333' }),
      org({ projectID: '2', organisationID: '333333333' }),
      org({ organisationID: '333333333' }),
      org({ projectID: '3', organisationID: '444444444' }),
    ];
    const whole = aggregate(projects, orgs).records();

    const a = aggregate(projects, orgs);
    expect([a.size, a.grantCount]).toEqual([4, 7]);
    const sizes: number[] = [];
    const left: number[] = [];
    const batched: NormalizedRecord[] = [];
    for (const batch of a.batches(3)) {
      sizes.push(batch.length);
      left.push(a.size);
      batched.push(...batch);
    }

    expect(sizes).toEqual([3, 1]);
    expect(left).toEqual([1, 0]);
    expect(batched).toEqual(whole);
    expect(batched.map((r) => r.companyExternalId)).toEqual(['333333333', '222222222', '111111111', '444444444']);
  });

  it('counts the firms a VAT gave a register number', () => {
    const a = aggregate(
      [project()],
      [
        org({ organisationID: '111111111', country: 'FR', vatNumber: 'FR32319632790' }),
        org({ organisationID: '222222222' }),
      ],
    );
    expect(a.registerCount).toBe(1);
  });
});
