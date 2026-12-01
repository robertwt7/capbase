import { describe, expect, it } from '@jest/globals';

import type { ZipEntry } from '../../util/zip-range';
import { memberNamed, missingHeaders, programmesFrom, programmeUrl } from './cordis.client';

const entry = (name: string): ZipEntry => ({ name, offset: 0, compressedSize: 1, uncompressedSize: 1, method: 8 });

describe('CORDIS client helpers', () => {
  it('builds the fixed programme URLs', () => {
    expect(programmeUrl('HORIZON')).toBe('https://cordis.europa.eu/data/cordis-HORIZONprojects-csv.zip');
    expect(programmeUrl('h2020')).toBe('https://cordis.europa.eu/data/cordis-h2020projects-csv.zip');
  });

  it('reads CORDIS_PROGRAMMES, defaulting to all three', () => {
    expect(programmesFrom(undefined)).toEqual(['HORIZON', 'h2020', 'fp7']);
    expect(programmesFrom(' ')).toEqual(['HORIZON', 'h2020', 'fp7']);
    expect(programmesFrom('fp7, HORIZON')).toEqual(['fp7', 'HORIZON']);
  });

  it('finds a member by file name, case-insensitive, in any folder', () => {
    const entries = [entry('euroSciVoc.csv'), entry('csv/Project.CSV'), entry('organization.csv')];
    expect(memberNamed(entries, 'project.csv')?.name).toBe('csv/Project.CSV');
    expect(memberNamed(entries, 'organization.csv')?.name).toBe('organization.csv');
    expect(memberNamed(entries, 'topics.csv')).toBeUndefined();
  });

  it('names the required headers a file lacks', () => {
    expect(missingHeaders(['id', 'startDate'], ['id', 'startDate', 'fundingScheme'])).toEqual(['fundingScheme']);
    expect(missingHeaders(['id'], ['id'])).toEqual([]);
  });
});
