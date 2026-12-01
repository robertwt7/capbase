import { normalizeIdentifier, type Stage } from '@repo/api';

import type { CsvRow } from '../../util/csv';
import { titleCaseFirm, titleCasePlace } from '../../util/text';
import type { NormalizedRecord } from '../ingestion-source';
import { sectorFromNace } from '../registers/nace-sector';

export const SIRENE = 'SIRENE';

/** The smallest staff band in the size slice, in INSEE's code order: `21` is
 *  50–99 employees. `NN` / `00` / blank never pass. */
export const DEFAULT_MIN_TRANCHE = '21';

/** Pass 1 columns (StockUniteLegale). No person field — prénoms, nom, sexe,
 *  pseudonyme — is ever read. */
export const UNIT_COLUMNS = [
  'siren',
  'statutDiffusionUniteLegale',
  'unitePurgeeUniteLegale',
  'dateCreationUniteLegale',
  'sigleUniteLegale',
  'trancheEffectifsUniteLegale',
  'etatAdministratifUniteLegale',
  'denominationUniteLegale',
  'categorieJuridiqueUniteLegale',
  'activitePrincipaleUniteLegale',
  'nomenclatureActivitePrincipaleUniteLegale',
  'nicSiegeUniteLegale',
] as const;
/** Present until the 2027-01-01 stock; read when there, never required. */
export const NAF25_COLUMN = 'activitePrincipaleNAF25UniteLegale';

/** Pass 2 columns (StockEtablissement). */
export const ESTABLISHMENT_COLUMNS = [
  'siret',
  'etablissementSiege',
  'statutDiffusionEtablissement',
  'libelleCommuneEtablissement',
] as const;

export type KeepReason = 'known' | 'slice';

/** A kept legal unit, compact: held from pass 1 to the end of pass 2. */
export interface SireneUnit {
  siren: string;
  /** The head office's SIRET = siren + nicSiege. */
  siret: string;
  denomination: string;
  sigle: string;
  created: string;
  naf: string | null;
  active: boolean;
  /** `P`: the unit withholds its exact address (no commune is published). */
  restricted: boolean;
  category: string;
  reason: KeepReason;
  commune: string | null;
}

export interface SireneDrops {
  soleTrader: number;
  purged: number;
  noName: number;
}

const tranche = (raw: string | undefined): number | null => {
  const v = (raw ?? '').trim();
  return /^\d{2}$/.test(v) ? Number(v) : null;
};

/** The unit's NACE code: the NAF 2025 column while it exists, else the main
 *  activity when its nomenclature is NAF rev. 2 or NAF 2025 (from the January
 *  2027 stock). Older nomenclatures (NAP, NAFRev1) say nothing we map. */
export function unitNaf(row: CsvRow): string | null {
  const naf25 = (row[NAF25_COLUMN] ?? '').trim();
  if (naf25) return naf25;
  const nomenclature = (row.nomenclatureActivitePrincipaleUniteLegale ?? '').trim();
  const code = (row.activitePrincipaleUniteLegale ?? '').trim();
  return code && (nomenclature === 'NAFRev2' || nomenclature === 'NAF25') ? code : null;
}

/**
 * Pass 1: whether to keep a legal unit, and the compact form held until the
 * head office's commune arrives in pass 2.
 *
 * Sole traders (category 1xxx) are people and purged units are gone: always
 * dropped. The slice is active sociétés commerciales (5xxx) with at least
 * `minTranche` staff whose diffusion is open; outside it, a SIREN we hold (a
 * CORDIS VAT, a Wikidata P1616, a GLEIF registration) is kept whatever its state.
 */
export function keepUnit(
  row: CsvRow,
  known: ReadonlySet<string>,
  drops: SireneDrops,
  minTranche = DEFAULT_MIN_TRANCHE,
): SireneUnit | null {
  const siren = normalizeIdentifier('SIREN', row.siren ?? '');
  if (!siren) return null;
  const category = (row.categorieJuridiqueUniteLegale ?? '').trim();
  if (category.startsWith('1')) {
    drops.soleTrader++;
    return null;
  }
  if ((row.unitePurgeeUniteLegale ?? '').trim().toLowerCase() === 'true') {
    drops.purged++;
    return null;
  }
  const active = (row.etatAdministratifUniteLegale ?? '').trim() === 'A';
  const restricted = (row.statutDiffusionUniteLegale ?? '').trim() !== 'O';
  // The slice first: the known set includes this source's own rows from the
  // last run, and reading those as `known` would re-stage every large company
  // as Seed (the reason decides the stage, and an own-key update writes it).
  const t = tranche(row.trancheEffectifsUniteLegale);
  const min = tranche(minTranche) ?? Number(DEFAULT_MIN_TRANCHE);
  const inSlice = active && category.startsWith('5') && t !== null && t >= min && !restricted;
  const reason: KeepReason | null = inSlice ? 'slice' : known.has(siren) ? 'known' : null;
  if (!reason) return null;

  const denomination = (row.denominationUniteLegale ?? '').replace(/\s+/g, ' ').trim();
  const sigle = (row.sigleUniteLegale ?? '').replace(/\s+/g, ' ').trim();
  if (!denomination && !sigle) {
    drops.noName++;
    return null;
  }
  const nic = (row.nicSiegeUniteLegale ?? '').trim();
  return {
    siren,
    siret: /^\d{5}$/.test(nic) ? `${siren}${nic}` : '',
    denomination,
    sigle,
    created: (row.dateCreationUniteLegale ?? '').trim(),
    naf: unitNaf(row),
    active,
    restricted,
    category,
    reason,
    commune: null,
  };
}

/**
 * Pass 2: the head office's town. Only for the unit's own siège, and never for
 * a unit (or an establishment) whose diffusion is restricted — INSEE withholds
 * the address then, and `[ND]` marks a withheld value.
 */
export function headOfficeCommune(row: CsvRow, unit: SireneUnit): string | null {
  if (unit.restricted) return null;
  if ((row.statutDiffusionEtablissement ?? '').trim() !== 'O') return null;
  const commune = (row.libelleCommuneEtablissement ?? '').trim();
  if (!commune || commune.includes('[ND]')) return null;
  return titleCasePlace(commune);
}

/** A legal form in English, from the categorie juridique. */
function legalKind(category: string): string {
  if (category === '5710') return 'simplified joint-stock company (SAS)';
  if (category === '5720') return 'single-shareholder simplified joint-stock company (SASU)';
  if (category.startsWith('54')) return 'limited liability company (SARL)';
  if (category.startsWith('55') || category.startsWith('56')) return 'public limited company (SA)';
  if (category.startsWith('5')) return 'commercial company';
  return 'legal entity';
}

/** A kept unit as a company record. No rounds and no people. */
export function toRecord(unit: SireneUnit): NormalizedRecord {
  const legalName = unit.denomination || unit.sigle;
  const name = titleCaseFirm(legalName) || unit.siren;
  const created = /^(\d{4})-\d{2}-\d{2}$/.exec(unit.created);
  const year = created ? Number(created[1]) : 0;
  const kind = legalKind(unit.category);
  // The register says nothing about funding stage (the Companies House
  // precedent); enrichment never overwrites stage.
  const stage: Stage = unit.reason === 'slice' ? 'Late stage' : 'Seed';

  return {
    source: SIRENE,
    companyExternalId: unit.siren,
    company: {
      name,
      legalName: unit.denomination || null,
      hq: unit.commune ? `${unit.commune}, France` : 'France',
      // INSEE's register is France's own: FR by construction.
      countryCode: 'FR',
      foundedYear: year,
      industry: [],
      primarySector: sectorFromNace(unit.naf),
      stage,
      status: 'Private',
      operatingStatus: unit.active ? 'Active' : null,
      companyType: 'For profit',
      totalRaisedUsd: 0,
      oneLiner: year ? `French ${kind} created ${year}.` : `French ${kind}.`,
      description:
        `${name} is a French ${kind} in INSEE's Sirene register (SIREN ${unit.siren})` +
        (created ? `, created ${created[0]}` : '') +
        '.',
      identifiers: [{ scheme: 'SIREN', value: unit.siren }],
    },
  };
}
