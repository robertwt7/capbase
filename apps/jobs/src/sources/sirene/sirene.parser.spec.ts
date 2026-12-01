import { describe, expect, it } from '@jest/globals';

import type { CsvRow } from '../../util/csv';
import { companyIdentityKey } from '../../ingest/company-matcher';
import { headOfficeCommune, keepUnit, toRecord, unitNaf, type SireneDrops } from './sirene.parser';

const unitRow = (over: CsvRow = {}): CsvRow => ({
  siren: '552120222',
  statutDiffusionUniteLegale: 'O',
  unitePurgeeUniteLegale: '',
  dateCreationUniteLegale: '1864-05-04',
  sigleUniteLegale: 'SG',
  trancheEffectifsUniteLegale: '53',
  etatAdministratifUniteLegale: 'A',
  denominationUniteLegale: 'SOCIETE GENERALE',
  categorieJuridiqueUniteLegale: '5599',
  activitePrincipaleUniteLegale: '64.19Z',
  nomenclatureActivitePrincipaleUniteLegale: 'NAFRev2',
  nicSiegeUniteLegale: '00013',
  activitePrincipaleNAF25UniteLegale: '64.19Y',
  ...over,
});

const drops = (): SireneDrops => ({ soleTrader: 0, purged: 0, noName: 0 });
const none = new Set<string>();

describe('keepUnit', () => {
  it('keeps a large active société commerciale (the slice)', () => {
    const u = keepUnit(unitRow(), none, drops());
    expect(u).toMatchObject({ siren: '552120222', siret: '55212022200013', reason: 'slice', active: true });
  });

  it('cuts the slice at the configured staff band', () => {
    expect(keepUnit(unitRow({ trancheEffectifsUniteLegale: '12' }), none, drops())).toBeNull();
    expect(keepUnit(unitRow({ trancheEffectifsUniteLegale: '21' }), none, drops())).not.toBeNull();
    expect(keepUnit(unitRow({ trancheEffectifsUniteLegale: '12' }), none, drops(), '11')).not.toBeNull();
    for (const t of ['NN', '00', '']) {
      expect(keepUnit(unitRow({ trancheEffectifsUniteLegale: t }), none, drops())).toBeNull();
    }
  });

  it('keeps only active, open sociétés commerciales in the slice', () => {
    expect(keepUnit(unitRow({ etatAdministratifUniteLegale: 'C' }), none, drops())).toBeNull();
    expect(keepUnit(unitRow({ categorieJuridiqueUniteLegale: '9220' }), none, drops())).toBeNull();
    expect(keepUnit(unitRow({ statutDiffusionUniteLegale: 'P' }), none, drops())).toBeNull();
  });

  it('a slice unit it already holds stays slice (its stage never flips on a re-run)', () => {
    expect(keepUnit(unitRow(), new Set(['552120222']), drops())?.reason).toBe('slice');
  });

  it('keeps a known SIREN whatever its size or state', () => {
    const u = keepUnit(
      unitRow({ trancheEffectifsUniteLegale: 'NN', etatAdministratifUniteLegale: 'C', categorieJuridiqueUniteLegale: '9220' }),
      new Set(['552120222']),
      drops(),
    );
    expect(u).toMatchObject({ reason: 'known', active: false });
  });

  it('drops a sole trader even when known, and a purged unit', () => {
    const d = drops();
    expect(keepUnit(unitRow({ categorieJuridiqueUniteLegale: '1000' }), new Set(['552120222']), d)).toBeNull();
    expect(keepUnit(unitRow({ unitePurgeeUniteLegale: 'true' }), new Set(['552120222']), d)).toBeNull();
    expect(d).toMatchObject({ soleTrader: 1, purged: 1 });
  });

  it('drops a unit with neither a denomination nor an acronym, and counts it', () => {
    const d = drops();
    expect(keepUnit(unitRow({ denominationUniteLegale: '', sigleUniteLegale: '' }), none, d)).toBeNull();
    expect(d.noName).toBe(1);
  });

  it('drops an invalid SIREN', () => {
    expect(keepUnit(unitRow({ siren: '552120223' }), none, drops())).toBeNull();
  });
});

describe('unitNaf', () => {
  it('prefers the NAF 2025 column', () => {
    expect(unitNaf(unitRow())).toBe('64.19Y');
  });

  it('falls back to the main activity for NAFRev2 or NAF25 only', () => {
    expect(unitNaf(unitRow({ activitePrincipaleNAF25UniteLegale: '' }))).toBe('64.19Z');
    expect(
      unitNaf(unitRow({ activitePrincipaleNAF25UniteLegale: undefined as unknown as string, nomenclatureActivitePrincipaleUniteLegale: 'NAF25', activitePrincipaleUniteLegale: '62.10' })),
    ).toBe('62.10');
    expect(unitNaf(unitRow({ activitePrincipaleNAF25UniteLegale: '', nomenclatureActivitePrincipaleUniteLegale: 'NAFRev1' }))).toBeNull();
  });
});

describe('headOfficeCommune', () => {
  const unit = keepUnit(unitRow(), none, drops())!;
  const est = (over: CsvRow = {}): CsvRow => ({
    siret: '55212022200013',
    etablissementSiege: 'true',
    statutDiffusionEtablissement: 'O',
    libelleCommuneEtablissement: 'PARIS 9',
    ...over,
  });

  it('title-cases the town', () => {
    expect(headOfficeCommune(est(), unit)).toBe('Paris 9');
    expect(headOfficeCommune(est({ libelleCommuneEtablissement: 'ISSY-LES-MOULINEAUX' }), unit)).toBe('Issy-Les-Moulineaux');
  });

  it('reads nothing for a restricted unit or establishment, or a withheld value', () => {
    expect(headOfficeCommune(est(), { ...unit, restricted: true })).toBeNull();
    expect(headOfficeCommune(est({ statutDiffusionEtablissement: 'P' }), unit)).toBeNull();
    expect(headOfficeCommune(est({ libelleCommuneEtablissement: '[ND]' }), unit)).toBeNull();
  });
});

describe('toRecord', () => {
  it('maps a slice unit', () => {
    const unit = { ...keepUnit(unitRow(), none, drops())!, commune: 'Paris 9' };
    expect(toRecord(unit)).toEqual({
      source: 'SIRENE',
      companyExternalId: '552120222',
      company: {
        name: 'Societe Generale',
        legalName: 'SOCIETE GENERALE',
        hq: 'Paris 9, France',
        countryCode: 'FR',
        foundedYear: 1864,
        industry: [],
        primarySector: 'Financial services',
        stage: 'Late stage',
        status: 'Private',
        operatingStatus: 'Active',
        companyType: 'For profit',
        totalRaisedUsd: 0,
        oneLiner: 'French public limited company (SA) created 1864.',
        description:
          "Societe Generale is a French public limited company (SA) in INSEE's Sirene register (SIREN 552120222), created 1864-05-04.",
        identifiers: [{ scheme: 'SIREN', value: '552120222' }],
      },
    });
  });

  it('a known closed unit is Seed with no operating status; the acronym names it when nothing else does', () => {
    const unit = keepUnit(
      unitRow({ denominationUniteLegale: '', etatAdministratifUniteLegale: 'C', trancheEffectifsUniteLegale: 'NN' }),
      new Set(['552120222']),
      drops(),
    )!;
    expect(toRecord(unit).company).toMatchObject({
      name: 'SG',
      legalName: null,
      hq: 'France',
      stage: 'Seed',
      operatingStatus: null,
    });
  });

  it('keys the register name like the accented one CORDIS publishes', () => {
    const unit = keepUnit(unitRow(), none, drops())!;
    expect(companyIdentityKey(toRecord(unit).company.name)).toBe(companyIdentityKey('Société Générale'));
  });

  it('never carries a person field', () => {
    const unit = keepUnit({ ...unitRow(), prenom1UniteLegale: 'JEANNE', nomUniteLegale: 'DUPONT' }, none, drops())!;
    expect(JSON.stringify(toRecord(unit))).not.toMatch(/JEANNE|DUPONT/i);
  });
});
