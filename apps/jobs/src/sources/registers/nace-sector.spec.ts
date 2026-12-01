import { describe, expect, it } from '@jest/globals';

import { naceClass, sectorFromNace } from './nace-sector';

describe('naceClass', () => {
  it.each([
    ['62.100', 6210],
    ['62.10', 6210],
    ['6210', 6210],
    ['62.01Z', 6201],
    ['01.11Z', 111],
    ['62', 6200],
  ])('%s → %s', (code, cls) => {
    expect(naceClass(code)).toBe(cls);
  });

  it('is null for anything that is not a code', () => {
    expect(naceClass('')).toBeNull();
    expect(naceClass(null)).toBeNull();
    expect(naceClass('00.000')).toBe(0);
    expect(naceClass('x')).toBeNull();
  });
});

describe('sectorFromNace', () => {
  it.each([
    ['64.21', null], // holding companies (2.1)
    ['64.20Z', null], // holding companies (Rev. 2)
    ['64.30Z', null], // funds and trusts
    ['62.01Z', 'Technology'],
    ['62.10', 'Technology'],
    ['63.11Z', 'Technology'],
    ['58.29C', 'Technology'],
    ['26.20Z', 'Technology'],
    ['58.11Z', 'Media & telecom'],
    ['61.10Z', 'Media & telecom'],
    ['73.11Z', 'Media & telecom'],
    ['64.19Z', 'Financial services'],
    ['65.12Z', 'Financial services'],
    ['66.12Z', 'Financial services'],
    ['21.20Z', 'Healthcare'],
    ['32.50A', 'Healthcare'],
    ['72.11Z', 'Healthcare'],
    ['86.10Z', 'Healthcare'],
    ['87.10A', 'Healthcare'],
    ['06.10Z', 'Energy'],
    ['19.20Z', 'Energy'],
    ['35.11Z', 'Energy'],
    ['41.10A', 'Real estate'],
    ['68.20B', 'Real estate'],
    ['41.00', 'Industrials'], // 2.1 construction of buildings
    ['29.10Z', 'Industrials'],
    ['43.21A', 'Industrials'],
    ['71.12B', 'Industrials'],
    ['72.19Z', 'Industrials'],
    ['47.11B', 'Consumer & retail'],
    ['55.10Z', 'Consumer & retail'],
    ['56.10A', 'Consumer & retail'],
    ['49.41A', 'Transport'],
    ['52.29A', 'Transport'],
    ['85.59A', 'Education'],
    ['94.99Z', null],
    ['01.11Z', null],
  ])('%s → %s', (code, sector) => {
    expect(sectorFromNace(code)).toBe(sector);
  });

  it('reads the same activity alike across revisions', () => {
    expect(sectorFromNace('62.01Z')).toBe(sectorFromNace('62.10'));
    expect(sectorFromNace('62.100')).toBe(sectorFromNace('62.10'));
  });
});
