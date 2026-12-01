import { describe, expect, it } from '@jest/globals';

import { purgeSkipReason, qidOfEntityUri, type PurgeFacts } from './wikidata-projects';

const clean: PurgeFacts = {
  submittedById: null,
  mergedIntoId: null,
  mergedFrom: 0,
  humanChildren: 0,
  foreignChildren: 0,
  proposals: 0,
  saves: 0,
  claims: 0,
  monitors: 0,
  humanRevisions: 0,
  foreignIdentifiers: 0,
  foreignBindings: 0,
};

describe('purgeSkipReason', () => {
  it('deletes a row only Wikidata ever touched', () => {
    expect(purgeSkipReason(clean)).toBeNull();
  });

  it.each<[Partial<PurgeFacts>, string]>([
    [{ submittedById: 'u1' }, 'submitted'],
    [{ mergedIntoId: 'c2' }, 'merged'],
    [{ mergedFrom: 1 }, 'merge-survivor'],
    [{ humanChildren: 1 }, 'human-child'],
    [{ proposals: 1 }, 'proposal'],
    [{ saves: 2 }, 'saved'],
    [{ claims: 1 }, 'claim'],
    [{ monitors: 1 }, 'monitored'],
    [{ humanRevisions: 1 }, 'human-revision'],
    [{ foreignChildren: 3 }, 'other-source'],
    [{ foreignIdentifiers: 1 }, 'other-source'],
    [{ foreignBindings: 1 }, 'other-source'],
  ])('skips %o as %s', (over, reason) => {
    expect(purgeSkipReason({ ...clean, ...over })).toBe(reason);
  });

  it('reports the first reason when several apply', () => {
    expect(purgeSkipReason({ ...clean, saves: 1, submittedById: 'u1' })).toBe('submitted');
  });
});

describe('qidOfEntityUri', () => {
  it('reads the QID off an entity URI', () => {
    expect(qidOfEntityUri('http://www.wikidata.org/entity/Q170584')).toBe('Q170584');
    expect(qidOfEntityUri('http://www.wikidata.org/entity/P31')).toBeNull();
    expect(qidOfEntityUri('nonsense')).toBeNull();
  });
});
