import { describe, it, expect, jest } from '@jest/globals';

import type { PendingSubmission, SubmissionQuery } from '@repo/api';

import { AdminService, bySubmissionOrder, submissionSortKey } from './admin.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { DEFAULT_REJECTION_REASON } from './submission-notice';

/** The Company row applyProposal reads for its before-state. */
function dbCompany(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    slug: 'helia',
    name: 'Helia',
    domain: 'helia.com',
    oneLiner: 'one liner',
    description: 'desc',
    hq: 'SF',
    founded: 2016,
    headcount: 10,
    industry: ['Fintech'],
    status: 'Private',
    stage: 'Series B',
    totalRaisedUsd: 1000n,
    lastValuationUsd: 4000n,
    websiteUrl: null,
    linkedinUrl: null,
    twitterUrl: null,
    legalName: null,
    operatingStatus: null,
    companyType: null,
    primarySector: 'Fintech',
    ...overrides,
  };
}

function makePrisma(
  changes: Record<string, unknown>,
  proposal: Record<string, unknown> = {},
  company = dbCompany(),
) {
  const tx = {
    changeProposal: {
      findUniqueOrThrow: jest.fn(async () => ({
        id: 'p1',
        companyId: 'c1',
        changes,
        note: null,
        sourceUrl: null,
        submittedById: 'u1',
        moderationStatus: 'PENDING',
        company,
        ...proposal,
      })),
      update: jest.fn(async () => ({})),
    },
    company: { update: jest.fn(async () => ({})) },
    revision: {
      create: jest.fn(async () => ({})),
      createMany: jest.fn(async () => ({})),
    },
    source: { upsert: jest.fn(async () => ({ id: 's1' })) },
    citation: { createMany: jest.fn(async () => ({})) },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    // The directory count refresh; a proposal never runs it.
    $executeRaw: jest.fn(async () => 0),
    changeProposal: {
      update: jest.fn(async () => ({})),
      // The pre-decision read the contributor email is built from.
      findUnique: jest.fn(async (): Promise<Record<string, unknown> | null> => ({
        moderationStatus: 'PENDING',
        changes,
        company: { slug: 'helia', name: 'Helia' },
        submittedBy: null,
      })),
    },
    company: { update: jest.fn(async () => ({})) },
  };
  return { prisma, tx };
}

/**
 * Prisma double for the child-entity (non-proposal) moderation path.
 *
 * `existingPerson` seeds the deduplicated-human lookup that approving a role
 * runs; null means the name is new and a Person gets minted.
 */
function makeRowPrisma(
  row: Record<string, unknown>,
  existingPerson: Record<string, unknown> | null = null,
  /** What the pre-decision read returns for the contributor email; null = no email. */
  lookup: Record<string, unknown> | null = null,
) {
  const findUnique = jest.fn(async (): Promise<Record<string, unknown> | null> => lookup);
  const tx = {
    company: { update: jest.fn(async () => row) },
    fundingRound: { update: jest.fn(async () => row) },
    personRole: { update: jest.fn(async () => row) },
    person: {
      findFirst: jest.fn(async () => existingPerson),
      findUnique: jest.fn(async () => null),
      create: jest.fn(async () => ({ id: 'h-new' })),
    },
    investorHolding: {
      update: jest.fn(async () => row),
      findUniqueOrThrow: jest.fn(async () => row),
    },
    investor: { updateMany: jest.fn(async () => ({ count: 1 })) },
    acquisitionDeal: { update: jest.fn(async () => row) },
    exitEvent: { update: jest.fn(async () => row) },
    diversitySignal: { update: jest.fn(async () => row) },
    revision: {
      create: jest.fn(async () => ({})),
      createMany: jest.fn(async () => ({})),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    // The directory count refresh that runs after the decision commits.
    $executeRaw: jest.fn<(q: { sql: string; values: unknown[] }) => Promise<number>>(async () => 0),
    company: { findUnique },
    fundingRound: { findUnique },
    personRole: { findUnique },
    investorHolding: { findUnique },
    acquisitionDeal: { findUnique },
    exitEvent: { findUnique },
    diversitySignal: { findUnique },
  };
  return { prisma, tx };
}

function makeMail() {
  return {
    sendSubmissionApprovedEmail: jest.fn(async () => undefined),
    sendSubmissionRejectedEmail: jest.fn(async () => undefined),
  };
}

function newService(prisma: unknown, mail = makeMail()) {
  return new AdminService(prisma as PrismaService, mail as unknown as MailService);
}

function revisionData(call: unknown): Record<string, unknown> {
  return (call as { data: Record<string, unknown> }).data;
}

describe('AdminService.moderate (proposal)', () => {
  it('approving applies the diff to the company (BigInt money) and flips the proposal', async () => {
    const { prisma, tx } = makePrisma({
      hq: 'Berlin',
      totalRaisedUsd: 5000,
      lastValuationUsd: null,
    });
    const service = newService(prisma);

    const result = await service.moderate('proposal', 'p1', 'APPROVED', 'admin1');

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.company.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { hq: 'Berlin', totalRaisedUsd: 5000n, lastValuationUsd: null },
    });
    expect(tx.changeProposal.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: {
        moderationStatus: 'APPROVED',
        reviewedAt: expect.any(Date),
        reviewedById: 'admin1',
        clearedPartnerFields: [],
      },
    });
    expect(result).toEqual({
      id: 'p1',
      type: 'proposal',
      moderationStatus: 'APPROVED',
    });
  });

  it('unmarks the partner fields a moderated edit replaced, and only those', async () => {
    const { prisma, tx } = makePrisma({ hq: 'Berlin' }, {}, {
      ...dbCompany(),
      partnerFields: ['hq', 'description'],
    } as ReturnType<typeof dbCompany>);
    await newService(prisma).moderate('proposal', 'p1', 'APPROVED', 'admin1');
    expect(tx.company.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { hq: 'Berlin', partnerFields: ['description'] },
    });
    // Recorded so a retraction can mask the partner's value again.
    expect(tx.changeProposal.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ clearedPartnerFields: ['hq'] }) }),
    );
  });

  it('records one revision per changed field, with the pre-change value', async () => {
    const { prisma, tx } = makePrisma({ hq: 'Berlin', headcount: 42 });
    const service = newService(prisma);

    await service.moderate('proposal', 'p1', 'APPROVED', 'admin1');

    const rows = revisionData(tx.revision.createMany.mock.calls[0]![0]) as unknown as Record<
      string,
      unknown
    >[];
    expect(rows).toHaveLength(2);
    expect(rows).toEqual([
      expect.objectContaining({
        companyId: 'c1',
        entityType: 'company',
        entityId: 'c1',
        field: 'hq',
        before: 'SF',
        after: 'Berlin',
        action: 'UPDATE',
        actor: 'ADMIN',
        actorUserId: 'admin1',
        proposalId: 'p1',
      }),
      expect.objectContaining({ field: 'headcount', before: 10, after: 42 }),
    ]);
  });

  it('converts BigInt money columns to numbers on both sides of the diff', async () => {
    const { prisma, tx } = makePrisma({
      totalRaisedUsd: 5000,
      lastValuationUsd: null,
    });
    const service = newService(prisma);

    await service.moderate('proposal', 'p1', 'APPROVED', 'admin1');

    const rows = revisionData(tx.revision.createMany.mock.calls[0]![0]) as unknown as Record<
      string,
      unknown
    >[];
    // The company row holds BigInt; JSON.stringify would throw on it.
    expect(rows[0]).toMatchObject({
      field: 'totalRaisedUsd',
      before: 1000,
      after: 5000,
    });
    // A field cleared to null stores JsonNull, never bare null (= SQL NULL).
    expect(rows[1]).toMatchObject({ field: 'lastValuationUsd', before: 4000 });
    expect(rows[1]!.after).not.toBeNull();
  });

  it('rejecting only flips the proposal and never touches the company or timeline', async () => {
    const { prisma, tx } = makePrisma({ hq: 'Berlin' });
    const service = newService(prisma);

    await service.moderate('proposal', 'p1', 'REJECTED', 'admin1');

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.company.update).not.toHaveBeenCalled();
    expect(tx.revision.createMany).not.toHaveBeenCalled();
    expect(prisma.company.update).not.toHaveBeenCalled();
    expect(prisma.changeProposal.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { moderationStatus: 'REJECTED', reviewedAt: expect.any(Date), reviewedById: 'admin1' },
    });
  });
});

describe('AdminService.moderate (contributed rows)', () => {
  it('records a CREATE revision when a round is approved', async () => {
    const { prisma, tx } = makeRowPrisma({
      id: 'r1',
      companyId: 'c1',
      name: 'Series B',
      date: new Date('2024-03-01'),
      amountUsd: 75_000_000n,
      postMoneyUsd: null,
      lead: 'Sequoia Capital',
      investors: [],
    });
    const service = newService(prisma);

    await service.moderate('round', 'r1', 'APPROVED', 'admin1');

    expect(tx.fundingRound.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: { moderationStatus: 'APPROVED', reviewedAt: expect.any(Date), reviewedById: 'admin1' },
      }),
    );
    const data = revisionData(tx.revision.create.mock.calls[0]![0]);
    expect(data).toMatchObject({
      companyId: 'c1',
      entityType: 'round',
      entityId: 'r1',
      field: '',
      action: 'CREATE',
      actor: 'ADMIN',
      actorUserId: 'admin1',
    });
    // The snapshot is the mapped domain object, BigInt money already numeric.
    expect(data.after).toMatchObject({
      name: 'Series B',
      amountUsd: 75_000_000,
    });
  });

  it('anchors an approved company to its own id', async () => {
    const { prisma, tx } = makeRowPrisma(dbCompany());
    const service = newService(prisma);

    await service.moderate('company', 'c1', 'APPROVED', 'admin1');

    expect(revisionData(tx.revision.create.mock.calls[0]![0])).toMatchObject({
      companyId: 'c1',
      entityType: 'company',
      entityId: 'c1',
    });
  });

  it('publishes the firm an approved holding names', async () => {
    const { prisma, tx } = makeRowPrisma({
      id: 'h1',
      companyId: 'c1',
      investorId: 'i1',
      name: 'Sequoia Capital',
      type: 'Venture',
      firstRound: 'Series B',
      rounds: 2,
      websiteUrl: null,
      linkedinUrl: null,
      investor: { slug: 'sequoia-capital', moderationStatus: 'APPROVED' },
    });
    const service = newService(prisma);

    await service.moderate('investor', 'h1', 'APPROVED', 'admin1');

    expect(tx.investor.updateMany).toHaveBeenCalledWith({
      where: { id: 'i1', moderationStatus: 'PENDING' },
      data: { moderationStatus: 'APPROVED' },
    });
    expect(revisionData(tx.revision.create.mock.calls[0]![0]).after).toMatchObject({
      slug: 'sequoia-capital',
      name: 'Sequoia Capital',
    });
  });

  it('resolves an approved person to a new human, and points the role at them', async () => {
    // The same thing approving a holding does for its firm: the contribution
    // becomes reachable from the entity directory, not just the company page.
    const { prisma, tx } = makeRowPrisma({ id: 'x1', companyId: 'c1', name: 'Jane Q. Smith' });
    const service = newService(prisma);

    await service.moderate('person', 'x1', 'APPROVED', 'admin1');

    expect(tx.person.create.mock.calls[0]![0]).toMatchObject({
      data: { slug: 'jane-q-smith', normalizedName: 'jane q smith', moderationStatus: 'APPROVED' },
    });
    expect(tx.personRole.update).toHaveBeenLastCalledWith({
      where: { id: 'x1' },
      data: { personId: 'h-new' },
    });
  });

  it('attaches an approved person to the human already holding that name', async () => {
    const { prisma, tx } = makeRowPrisma(
      { id: 'x1', companyId: 'c1', name: 'JANE  SMITH' },
      { id: 'h-known', suppressedAt: null, mergedIntoId: null },
    );
    const service = newService(prisma);

    await service.moderate('person', 'x1', 'APPROVED', 'admin1');

    expect(tx.person.create).not.toHaveBeenCalled();
    expect(tx.personRole.update).toHaveBeenLastCalledWith({
      where: { id: 'x1' },
      data: { personId: 'h-known' },
    });
  });

  it('follows a tombstone to the survivor', async () => {
    const { prisma, tx } = makeRowPrisma(
      { id: 'x1', companyId: 'c1', name: 'Jane Smith' },
      { id: 'h-lost', suppressedAt: null, mergedIntoId: 'h-live' },
    );
    const service = newService(prisma);

    await service.moderate('person', 'x1', 'APPROVED', 'admin1');

    expect(tx.personRole.update).toHaveBeenLastCalledWith({
      where: { id: 'x1' },
      data: { personId: 'h-live' },
    });
  });

  it('publishes the role unattached when the person asked to be removed', async () => {
    // A removal request has to survive a contribution as much as it survives an
    // ingest run; recreating them under a new row would defeat it.
    const { prisma, tx } = makeRowPrisma(
      { id: 'x1', companyId: 'c1', name: 'Jane Smith' },
      { id: 'h-gone', suppressedAt: new Date(), mergedIntoId: null },
    );
    const service = newService(prisma);

    await service.moderate('person', 'x1', 'APPROVED', 'admin1');

    expect(tx.person.create).not.toHaveBeenCalled();
    // Only the status flip ran; no second update repointed the role.
    expect(tx.personRole.update).toHaveBeenCalledTimes(1);
  });

  it.each(['company', 'round', 'person', 'investor', 'acquisition', 'exit', 'diversity'] as const)(
    'writes no revision when a %s is rejected',
    async (type) => {
      const { prisma, tx } = makeRowPrisma({
        id: 'x1',
        companyId: 'c1',
        investorId: 'i1',
      });
      const service = newService(prisma);

      await service.moderate(type, 'x1', 'REJECTED', 'admin1');

      expect(tx.revision.create).not.toHaveBeenCalled();
      expect(tx.investor.updateMany).not.toHaveBeenCalled();
    },
  );
});

describe('AdminService.applyProposal (citations)', () => {
  it('mints one citation per changed field from the proposal source URL', async () => {
    const { prisma, tx } = makePrisma(
      { hq: 'Berlin', headcount: 42 },
      { sourceUrl: 'https://example.com/annual-report' },
    );
    const service = newService(prisma);

    await service.moderate('proposal', 'p1', 'APPROVED', 'admin1');

    expect(tx.source.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { url: 'https://example.com/annual-report' } }),
    );
    const call = tx.citation.createMany.mock.calls[0]![0] as {
      data: Record<string, unknown>[];
      skipDuplicates: boolean;
    };
    expect(call.data).toEqual([
      {
        sourceId: 's1',
        entityType: 'company',
        entityId: 'c1',
        field: 'hq',
        submittedById: 'u1',
      },
      {
        sourceId: 's1',
        entityType: 'company',
        entityId: 'c1',
        field: 'headcount',
        submittedById: 'u1',
      },
    ]);
    // Re-approving the same proposal must not blow up on the unique key.
    expect(call.skipDuplicates).toBe(true);
  });

  it('writes no citation when the proposal cited nothing', async () => {
    const { prisma, tx } = makePrisma({ hq: 'Berlin' });
    const service = newService(prisma);

    await service.moderate('proposal', 'p1', 'APPROVED', 'admin1');

    expect(tx.source.upsert).not.toHaveBeenCalled();
    expect(tx.citation.createMany).not.toHaveBeenCalled();
  });
});

describe('AdminService.moderate (contributor email)', () => {
  const contributor = {
    email: 'ada@example.com',
    name: 'Ada',
    role: 'USER',
    bannedAt: null,
    emailVerifiedAt: new Date('2026-01-01'),
  };
  const round = { id: 'r1', companyId: 'c1', name: 'Series B', date: new Date(), amountUsd: 1n, investors: [] };
  const pendingRound = (submittedBy: Record<string, unknown> | null = contributor) => ({
    moderationStatus: 'PENDING',
    name: 'Series B',
    company: { slug: 'helia', name: 'Helia' },
    submittedBy,
  });

  it('emails the contributor once when their round is approved, after the commit', async () => {
    const { prisma } = makeRowPrisma(round, null, pendingRound());
    const mail = makeMail();
    mail.sendSubmissionApprovedEmail.mockImplementation(async () => {
      // The decision has already committed by the time mail is attempted.
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    await newService(prisma, mail).moderate('round', 'r1', 'APPROVED', 'admin1');

    expect(mail.sendSubmissionApprovedEmail).toHaveBeenCalledTimes(1);
    expect(mail.sendSubmissionApprovedEmail).toHaveBeenCalledWith(
      'ada@example.com',
      'Ada',
      'the Series B round for Helia',
      '/companies/helia',
    );
    expect(mail.sendSubmissionRejectedEmail).not.toHaveBeenCalled();
  });

  it("quotes the moderator's note in a rejection and links back to the form", async () => {
    const { prisma } = makeRowPrisma(round, null, pendingRound());
    const mail = makeMail();

    await newService(prisma, mail).moderate('round', 'r1', 'REJECTED', 'admin1', '  No source.  ');

    expect(mail.sendSubmissionRejectedEmail).toHaveBeenCalledWith(
      'ada@example.com',
      'Ada',
      'the Series B round for Helia',
      'No source.',
      '/companies/helia/contribute',
    );
  });

  it('falls back to a stock reason, and sends a rejected company back to /contribute', async () => {
    const { prisma } = makeRowPrisma(dbCompany(), null, {
      moderationStatus: 'PENDING',
      slug: 'helia',
      name: 'Helia',
      submittedBy: contributor,
    });
    const mail = makeMail();

    await newService(prisma, mail).moderate('company', 'c1', 'REJECTED', 'admin1', '   ');

    expect(mail.sendSubmissionRejectedEmail).toHaveBeenCalledWith(
      'ada@example.com',
      'Ada',
      'a new profile for Helia',
      DEFAULT_REJECTION_REASON,
      '/contribute',
    );
  });

  it('sends one email for an edit proposal, however many fields it changes', async () => {
    const { prisma } = makePrisma({ hq: 'Berlin', headcount: 42, totalRaisedUsd: 5000 });
    prisma.changeProposal.findUnique.mockResolvedValue({
      moderationStatus: 'PENDING',
      changes: { hq: 'Berlin', headcount: 42, totalRaisedUsd: 5000 },
      company: { slug: 'helia', name: 'Helia' },
      submittedBy: contributor,
    });
    const mail = makeMail();

    await newService(prisma, mail).moderate('proposal', 'p1', 'APPROVED', 'admin1');

    expect(mail.sendSubmissionApprovedEmail).toHaveBeenCalledTimes(1);
    expect(mail.sendSubmissionApprovedEmail).toHaveBeenCalledWith(
      'ada@example.com',
      'Ada',
      'an edit to Helia (headquarters, headcount, total raised)',
      '/companies/helia',
    );
  });

  it.each([
    ['an ingested row (no submitter)', null],
    ['an admin', { ...contributor, role: 'ADMIN' }],
    ['a banned user', { ...contributor, bannedAt: new Date() }],
    ['an unconfirmed address', { ...contributor, emailVerifiedAt: null }],
  ])('sends nothing for %s', async (_label, submittedBy) => {
    const { prisma } = makeRowPrisma(round, null, pendingRound(submittedBy));
    const mail = makeMail();

    await newService(prisma, mail).moderate('round', 'r1', 'APPROVED', 'admin1');

    expect(mail.sendSubmissionApprovedEmail).not.toHaveBeenCalled();
  });

  it('sends nothing when the decision repeats the current status', async () => {
    const { prisma } = makeRowPrisma(round, null, {
      ...pendingRound(),
      moderationStatus: 'APPROVED',
    });
    const mail = makeMail();

    await newService(prisma, mail).moderate('round', 'r1', 'APPROVED', 'admin1');

    expect(mail.sendSubmissionApprovedEmail).not.toHaveBeenCalled();
  });

  it('still moderates when mail fails, synchronously or asynchronously', async () => {
    for (const fail of [
      () => {
        throw new Error('boom');
      },
      () => Promise.reject(new Error('down')),
    ]) {
      const { prisma, tx } = makeRowPrisma(round, null, pendingRound());
      const mail = makeMail();
      mail.sendSubmissionApprovedEmail.mockImplementation(fail as () => Promise<undefined>);

      await expect(
        newService(prisma, mail).moderate('round', 'r1', 'APPROVED', 'admin1'),
      ).resolves.toEqual({ id: 'r1', type: 'round', moderationStatus: 'APPROVED' });
      expect(tx.fundingRound.update).toHaveBeenCalled();
    }
    // Let the rejected promise's catch handler run before the test ends.
    await new Promise((r) => setImmediate(r));
  });

  it('sends nothing when the decision fails', async () => {
    const { prisma, tx } = makeRowPrisma(round, null, pendingRound());
    tx.fundingRound.update.mockRejectedValue(new Error('gone'));
    const mail = makeMail();

    await expect(
      newService(prisma, mail).moderate('round', 'r1', 'APPROVED', 'admin1'),
    ).rejects.toThrow('not found');
    expect(mail.sendSubmissionApprovedEmail).not.toHaveBeenCalled();
  });
});

describe('AdminService.listSubmissions (paging)', () => {
  type Row = { id: string; moderationStatus: string; createdAt: Date } & Record<string, unknown>;
  type Where = Record<string, unknown>;

  /** Just enough of Prisma's filter semantics for the queue: equality (null
   *  included), `lt`/`lte` on dates and ids, `{ not: null }`, case-insensitive
   *  `contains`, a relation filter, and `OR`/`AND`. */
  function matches(row: Row, where: Where): boolean {
    return Object.entries(where).every(([key, cond]) => {
      if (key === 'OR') return (cond as Where[]).some((w) => matches(row, w));
      if (key === 'AND') return (cond as Where[]).every((w) => matches(row, w));
      const value = row[key];
      const n = (v: unknown) => (v instanceof Date ? v.getTime() : (v as string));
      if (cond === null) return value === null || value === undefined;
      if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
      if (typeof cond === 'object') {
        const c = cond as { lt?: unknown; lte?: unknown; not?: null; contains?: string };
        if ('not' in c) return value !== null && value !== undefined;
        if (c.contains !== undefined) {
          return typeof value === 'string' && value.toLowerCase().includes(c.contains.toLowerCase());
        }
        if (value === null || value === undefined) return false;
        if (c.lt !== undefined) return n(value) < n(c.lt);
        if (c.lte !== undefined) return n(value) <= n(c.lte);
        return typeof value === 'object' && matches(value as Row, c as Where);
      }
      return value === cond;
    });
  }

  function table(rows: Row[]) {
    return {
      findMany: jest.fn(
        async ({ where, take, orderBy }: { where: Where; take: number; orderBy: Where[] }) => {
          const key = Object.keys(orderBy[0]!)[0]!;
          const t = (r: Row) => (r[key] as Date).getTime();
          return rows
            .filter((r) => matches(r, where))
            // orderBy [<key> desc, id desc]
            .sort((a, b) => t(b) - t(a) || (a.id < b.id ? 1 : -1))
            .slice(0, take);
        },
      ),
      count: jest.fn(async ({ where }: { where: Where }) =>
        rows.filter((r) => matches(r, where)).length,
      ),
    };
  }

  // Only five distinct timestamps across 130 rows, so nearly every page
  // boundary lands inside a tie — the case a createdAt-only cursor gets wrong.
  const at = (i: number) => new Date(Date.UTC(2026, 9, 1 + (i % 5)));
  const exits: Row[] = Array.from({ length: 70 }, (_, i) => ({
    id: `e${String(i).padStart(3, '0')}`,
    moderationStatus: 'APPROVED',
    createdAt: at(i),
    type: 'IPO',
    date: new Date('2024-01-01'),
    valueUsd: null,
    detail: '',
    company: null,
  }));
  const diversity: Row[] = Array.from({ length: 60 }, (_, i) => ({
    id: `d${String(i).padStart(3, '0')}`,
    moderationStatus: 'APPROVED',
    createdAt: at(i),
    label: 'Founders',
    value: '1',
    note: null,
    company: null,
  }));

  // A ninth table: investor-firm edits sort after exits ('investorProposal' > 'exit').
  const investorEdits: Row[] = Array.from({ length: 20 }, (_, i) => ({
    id: `i${String(i).padStart(3, '0')}`,
    moderationStatus: 'APPROVED',
    createdAt: at(i),
    changes: { websiteUrl: 'https://firm.example' },
    previous: { websiteUrl: null },
    note: null,
    sourceUrl: null,
    investor: { slug: 'firm', name: 'Firm Capital', websiteUrl: 'https://firm.example' },
  }));

  function makeService(withInvestorEdits = false) {
    const prisma = {
      company: table([]),
      fundingRound: table([]),
      personRole: table([]),
      investorHolding: table([]),
      acquisitionDeal: table([]),
      exitEvent: table(exits),
      diversitySignal: table(diversity),
      changeProposal: table([]),
      investorChangeProposal: table(withInvestorEdits ? investorEdits : []),
      citation: { findMany: jest.fn(async () => []) },
    };
    return {
      prisma,
      service: new AdminService(prisma as unknown as PrismaService, {} as MailService),
    };
  }

  async function walk(service: AdminService, type?: 'exit') {
    const seen: string[] = [];
    let before: string | undefined;
    for (let pages = 0; pages < 10; pages++) {
      const res = await service.listSubmissions({ status: 'APPROVED', type, before });
      expect(res.items.length).toBeLessThanOrEqual(50);
      seen.push(...res.items.map((i) => i.id));
      if (!res.nextCursor) return { seen, last: res };
      before = res.nextCursor;
    }
    throw new Error('never reached the last page');
  }

  it('walks every row exactly once, newest first, across ties', async () => {
    const { service } = makeService();
    const { seen } = await walk(service);

    expect(seen).toHaveLength(130);
    expect(new Set(seen).size).toBe(130);
    // The total order: createdAt desc, then type asc (diversity < exit), then id desc.
    const expected = [
      ...diversity.map((r) => ({ ...r, type: 'diversity' })),
      ...exits.map((r) => ({ ...r, type: 'exit' })),
    ]
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() ||
          (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) ||
          (a.id < b.id ? 1 : -1),
      )
      .map((r) => r.id);
    expect(seen).toEqual(expected);
  });

  it('pages across all nine tables, investor edits included', async () => {
    const { service } = makeService(true);
    const { seen } = await walk(service);
    expect(seen).toHaveLength(150);
    expect(new Set(seen).size).toBe(150);
    expect(seen.filter((id) => id.startsWith('i'))).toHaveLength(20);

    const res = await service.listSubmissions({ status: 'APPROVED', type: 'investorProposal' });
    expect(res.total).toBe(20);
    expect(res.countsByType.investorProposal).toBe(20);
    expect(res.items[0]).toMatchObject({
      type: 'investorProposal',
      companySlug: null,
      investorSlug: 'firm',
      investorName: 'Firm Capital',
      label: 'Edit websiteUrl · Firm Capital',
      data: {
        investor: { slug: 'firm', name: 'Firm Capital' },
        changes: { websiteUrl: 'https://firm.example' },
        current: { websiteUrl: 'https://firm.example' },
        previous: { websiteUrl: null },
      },
    });
  });

  it('reports true totals, not the page size', async () => {
    const { service } = makeService();
    const res = await service.listSubmissions({ status: 'APPROVED' });
    expect(res.items).toHaveLength(50);
    expect(res.total).toBe(130);
    expect(res.countsByType).toMatchObject({ exit: 70, diversity: 60, company: 0 });
  });

  it('pages one type without reading the other tables', async () => {
    const { service, prisma } = makeService();
    const { seen, last } = await walk(service, 'exit');
    expect(new Set(seen).size).toBe(70);
    expect(seen.every((id) => id.startsWith('e'))).toBe(true);
    expect(last.total).toBe(70);
    expect(prisma.diversitySignal.findMany).not.toHaveBeenCalled();
  });

  it('rejects a malformed cursor', async () => {
    const { service } = makeService();
    await expect(
      service.listSubmissions({ status: 'APPROVED', before: 'nonsense' }),
    ).rejects.toThrow('Invalid cursor');
    await expect(
      service.listSubmissions({
        status: 'APPROVED',
        before: '2026-10-01T00:00:00.000Z_bogus_x1',
      }),
    ).rejects.toThrow('Invalid cursor');
  });

  describe('filters and the decision-time sort', () => {
    const day = (d: number, h = 0) => new Date(Date.UTC(2026, 9, d, h));
    const helia = { slug: 'helia', name: 'Helia Energy' };
    const quill = { slug: 'quill', name: 'Quill' };
    // Contributed, decided: createdAt and reviewedAt disagree on the order, and
    // three reviewedAt values cover 40 rows, so pages break inside ties.
    const contributedRounds: Row[] = Array.from({ length: 40 }, (_, i) => ({
      id: `r${String(i).padStart(3, '0')}`,
      moderationStatus: 'APPROVED',
      createdAt: day(1 + (i % 7)),
      reviewedAt: day(20 + (i % 3)),
      reviewedById: 'admin1',
      submittedById: i % 2 ? 'u1' : 'u2',
      submittedBy: { id: i % 2 ? 'u1' : 'u2', name: 'U', email: 'u@test.dev' },
      name: 'Seed',
      date: new Date('2024-01-01'),
      amountUsd: 1n,
      postMoneyUsd: null,
      lead: null,
      investors: [],
      company: i % 4 === 0 ? helia : quill,
    }));
    const contributedExits: Row[] = Array.from({ length: 30 }, (_, i) => ({
      id: `e${String(i).padStart(3, '0')}`,
      moderationStatus: 'APPROVED',
      createdAt: day(2 + (i % 5)),
      reviewedAt: day(20 + (i % 3)),
      reviewedById: 'admin2',
      submittedById: 'u1',
      type: 'IPO',
      date: new Date('2024-01-01'),
      valueUsd: null,
      detail: '',
      company: quill,
    }));
    // Ingested: no submitter, never decided, and the newest createdAt of all.
    const ingestedRounds: Row[] = Array.from({ length: 30 }, (_, i) => ({
      id: `g${String(i).padStart(3, '0')}`,
      moderationStatus: 'APPROVED',
      createdAt: day(25, i % 4),
      reviewedAt: null,
      reviewedById: null,
      submittedById: null,
      name: 'Form D',
      date: new Date('2024-01-01'),
      amountUsd: 1n,
      postMoneyUsd: null,
      lead: null,
      investors: [],
      company: helia,
    }));

    function filteredService() {
      const prisma = {
        company: table([]),
        fundingRound: table([...contributedRounds, ...ingestedRounds]),
        personRole: table([]),
        investorHolding: table([]),
        acquisitionDeal: table([]),
        exitEvent: table(contributedExits),
        diversitySignal: table([]),
        changeProposal: table([]),
        investorChangeProposal: table([]),
        citation: { findMany: jest.fn(async () => []) },
        user: {
          findMany: jest.fn(async () => [
            { id: 'admin1', name: 'Ada Admin' },
            { id: 'admin2', name: 'Bo Admin' },
          ]),
        },
      };
      return {
        prisma,
        service: new AdminService(prisma as unknown as PrismaService, {} as MailService),
      };
    }

    async function walkAll(service: AdminService, query: Omit<SubmissionQuery, 'before'>) {
      const items: PendingSubmission[] = [];
      let before: string | undefined;
      for (let pages = 0; pages < 10; pages++) {
        const res = await service.listSubmissions({ ...query, before });
        items.push(...res.items);
        if (!res.nextCursor) return { items, first: res };
        before = res.nextCursor;
      }
      throw new Error('never reached the last page');
    }

    it('picks the sort key from status and source', () => {
      expect(submissionSortKey({ status: 'APPROVED', source: 'contributed' })).toBe('reviewedAt');
      expect(submissionSortKey({ status: 'REJECTED', userId: 'u1' })).toBe('reviewedAt');
      expect(submissionSortKey({ status: 'PENDING', source: 'contributed' })).toBe('createdAt');
      expect(submissionSortKey({ status: 'APPROVED', source: 'ingested' })).toBe('createdAt');
      expect(submissionSortKey({ status: 'APPROVED' })).toBe('createdAt');
    });

    it('walks contributed rows newest decision first, across ties and tables, once each', async () => {
      const { service } = filteredService();
      const { items } = await walkAll(service, { status: 'APPROVED', source: 'contributed' });

      expect(items).toHaveLength(70);
      expect(new Set(items.map((i) => i.id)).size).toBe(70);
      const expected = [...items].sort(bySubmissionOrder('reviewedAt')).map((i) => i.id);
      expect(items.map((i) => i.id)).toEqual(expected);
      // Ordered by the decision, not by when it was submitted.
      expect(items[0]!.reviewedAt).toBe(day(22).toISOString());
      expect(items.some((i) => i.id.startsWith('g'))).toBe(false);
    });

    it('names each decider with one lookup per page', async () => {
      const { service, prisma } = filteredService();
      const res = await service.listSubmissions({ status: 'APPROVED', source: 'contributed' });
      expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
      const round = res.items.find((i) => i.type === 'round')!;
      const exit = res.items.find((i) => i.type === 'exit')!;
      expect(round.reviewedBy).toEqual({ id: 'admin1', name: 'Ada Admin' });
      expect(exit.reviewedBy).toEqual({ id: 'admin2', name: 'Bo Admin' });
    });

    it('lists only ingested rows under source=ingested, by createdAt', async () => {
      const { service } = filteredService();
      const { items, first } = await walkAll(service, { status: 'APPROVED', source: 'ingested' });
      expect(items.map((i) => i.id).sort()).toEqual(ingestedRounds.map((r) => r.id).sort());
      expect(first.countsByType).toMatchObject({ round: 30, exit: 0 });
      expect(items.every((i) => i.reviewedBy === null && i.reviewedAt === null)).toBe(true);
    });

    it('lists both under source=all (the /v1 default), counts included', async () => {
      const { service } = filteredService();
      const res = await service.listSubmissions({ status: 'APPROVED', source: 'all' });
      expect(res.total).toBe(100);
      // createdAt order: the ingested rows are newest.
      expect(res.items[0]!.id.startsWith('g')).toBe(true);
    });

    it('narrows to one contributor in every table, counts following', async () => {
      const { service } = filteredService();
      const { items, first } = await walkAll(service, { status: 'APPROVED', userId: 'u2' });
      expect(items).toHaveLength(20);
      expect(items.every((i) => i.submittedBy?.id === 'u2')).toBe(true);
      expect(first.countsByType).toMatchObject({ round: 20, exit: 0 });
    });

    it("matches a child row through its company's name, case-insensitively", async () => {
      const { service } = filteredService();
      const { items, first } = await walkAll(service, {
        status: 'APPROVED',
        source: 'contributed',
        q: 'HELIA',
      });
      expect(items).toHaveLength(10);
      expect(items.every((i) => i.companyName === 'Helia Energy')).toBe(true);
      expect(first.countsByType).toMatchObject({ round: 10, exit: 0 });
    });
  });
});

describe('AdminService.pendingCount', () => {
  it('sums the PENDING aggregate of every reviewable table', async () => {
    const counts: Record<string, number> = {
      company: 2,
      fundingRound: 3,
      personRole: 0,
      investorHolding: 1,
      acquisitionDeal: 0,
      exitEvent: 4,
      diversitySignal: 0,
      changeProposal: 5,
      investorChangeProposal: 1,
    };
    const prisma = Object.fromEntries(
      Object.entries(counts).map(([model, count]) => [
        model,
        {
          aggregate: jest.fn(async () => ({
            _count: { _all: count },
            _min: { createdAt: null },
          })),
        },
      ]),
    );
    await expect(newService(prisma).pendingCount()).resolves.toBe(16);
    expect(prisma.company.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { moderationStatus: 'PENDING' } }),
    );
  });
});

describe('AdminService.moderate (investor proposal)', () => {
  const firm = {
    id: 'inv1',
    slug: 'sequoia',
    name: 'Sequoia Capital',
    legalName: null,
    type: 'Venture',
    hq: 'Menlo Park',
    countryCode: 'US',
    websiteUrl: 'http://old.example',
    linkedinUrl: null,
    domain: 'old.example',
    description: null,
    foundedYear: 1972,
    crdNumber: '12345',
  };

  function makeInvestorPrisma(changes: Record<string, unknown>, submittedBy: unknown = null) {
    const tx = {
      investorChangeProposal: {
        findUniqueOrThrow: jest.fn(async () => ({
          id: 'ip1',
          investorId: 'inv1',
          changes,
          investor: firm,
        })),
        update: jest.fn(async () => ({})),
      },
      investor: { update: jest.fn(async () => ({})) },
      revision: { create: jest.fn(), createMany: jest.fn() },
      citation: { createMany: jest.fn() },
      source: { upsert: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      investorChangeProposal: {
        update: jest.fn(async () => ({})),
        findUnique: jest.fn(async () => ({
          moderationStatus: 'PENDING',
          changes,
          investor: { slug: firm.slug, name: firm.name },
          submittedBy,
        })),
      },
      investor: { update: jest.fn(async () => ({})) },
    };
    return { prisma, tx };
  }

  it('approving applies only the changed fields and keeps the replaced values', async () => {
    const changes = { websiteUrl: 'https://www.sequoiacap.com', hq: 'Menlo Park, CA' };
    const { prisma, tx } = makeInvestorPrisma(changes);
    const result = await newService(prisma).moderate('investorProposal', 'ip1', 'APPROVED', 'a1');

    expect(result).toEqual({ id: 'ip1', type: 'investorProposal', moderationStatus: 'APPROVED' });
    expect(tx.investor.update).toHaveBeenCalledWith({ where: { id: 'inv1' }, data: changes });
    expect(tx.investorChangeProposal.update).toHaveBeenCalledWith({
      where: { id: 'ip1' },
      data: {
        moderationStatus: 'APPROVED',
        reviewedAt: expect.any(Date),
        reviewedById: 'a1',
        previous: { websiteUrl: 'http://old.example', hq: 'Menlo Park' },
        clearedPartnerFields: [],
      },
    });
    // A firm has no company timeline and no firm-level citations.
    expect(tx.revision.create).not.toHaveBeenCalled();
    expect(tx.revision.createMany).not.toHaveBeenCalled();
    expect(tx.citation.createMany).not.toHaveBeenCalled();
  });

  it('never applies a key outside the editable whitelist', async () => {
    const { prisma, tx } = makeInvestorPrisma({ description: 'New', crdNumber: '999' });
    await newService(prisma).moderate('investorProposal', 'ip1', 'APPROVED', 'a1');
    expect(tx.investor.update).toHaveBeenCalledWith({
      where: { id: 'inv1' },
      data: { description: 'New' },
    });
  });

  it('rejecting flips the proposal and leaves the firm untouched', async () => {
    const { prisma, tx } = makeInvestorPrisma({ websiteUrl: 'https://x.example' });
    await newService(prisma).moderate('investorProposal', 'ip1', 'REJECTED', 'a1');
    expect(prisma.investorChangeProposal.update).toHaveBeenCalledWith({
      where: { id: 'ip1' },
      data: { moderationStatus: 'REJECTED', reviewedAt: expect.any(Date), reviewedById: 'a1' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.investor.update).not.toHaveBeenCalled();
    expect(prisma.investor.update).not.toHaveBeenCalled();
  });

  it("emails the contributor a link to the firm's profile", async () => {
    const submitter = {
      email: 'c@test.dev',
      name: 'Cy',
      role: 'CONTRIBUTOR',
      bannedAt: null,
      emailVerifiedAt: new Date(),
    };
    const { prisma } = makeInvestorPrisma(
      { websiteUrl: 'https://www.sequoiacap.com', hq: 'Menlo Park, CA' },
      submitter,
    );
    const mail = makeMail();
    await newService(prisma, mail).moderate('investorProposal', 'ip1', 'APPROVED', 'a1');
    expect(mail.sendSubmissionApprovedEmail).toHaveBeenCalledWith(
      'c@test.dev',
      'Cy',
      "an edit to Sequoia Capital's website and headquarters",
      '/investors/sequoia',
    );

    const rejected = makeInvestorPrisma({ websiteUrl: 'https://x.example' }, submitter);
    const mail2 = makeMail();
    await newService(rejected.prisma, mail2).moderate('investorProposal', 'ip1', 'REJECTED', 'a1');
    expect(mail2.sendSubmissionRejectedEmail).toHaveBeenCalledWith(
      'c@test.dev',
      'Cy',
      "an edit to Sequoia Capital's website",
      DEFAULT_REJECTION_REASON,
      '/developers',
    );
  });
});

describe('AdminService.moderate directory counts', () => {
  /** The id arrays each refresh statement was scoped to, by the table it updates. */
  const isRegistryOnly = (q: { sql: string }) => q.sql.includes('UPDATE "Company"');
  /** The directory-count statements (the indexing-flag refreshes are asserted apart). */
  const scoped = (calls: [{ sql: string; values: unknown[] }][]) =>
    calls
      .filter(([q]) => !isRegistryOnly(q))
      .map(([q]) => ({
        table: q.sql.includes('UPDATE "Person"') ? 'Person' : 'Investor',
        ids: q.values.filter(Array.isArray),
      }));
  /** The scope of each company indexing-flag refresh, by flag: one registry-only
   *  and one thin-profile statement per decision. */
  const registryRefreshes = (calls: [{ sql: string; values: unknown[] }][]) => {
    const flagRefreshes = calls.filter(([q]) => isRegistryOnly(q));
    const thin = flagRefreshes.filter(([q]) => q.sql.includes('"thinProfile"')).map(([q]) => q.values.filter(Array.isArray));
    const registry = flagRefreshes.filter(([q]) => !q.sql.includes('"thinProfile"')).map(([q]) => q.values.filter(Array.isArray));
    expect(thin).toEqual(registry);
    return registry;
  };

  it("refreshes the role's person before and after, so a re-pointed role leaves its old person too", async () => {
    const { prisma } = makeRowPrisma({ id: 'x1', companyId: 'c1', personId: 'h-old', name: 'Jane Smith' }, {
      id: 'h-known',
      suppressedAt: null,
      mergedIntoId: null,
    });
    // The count-scope reads (select: personId) see the role before, then after.
    const seen = ['h-old', 'h-known'];
    prisma.personRole.findUnique.mockImplementation(async (...args: unknown[]) => {
      const select = (args[0] as { select?: { personId?: boolean } }).select;
      return select?.personId ? { personId: seen.shift() } : null;
    });

    await newService(prisma).moderate('person', 'x1', 'APPROVED', 'admin1');

    expect(scoped(prisma.$executeRaw.mock.calls)).toEqual([{ table: 'Person', ids: [['h-old', 'h-known'], []] }]);
  });

  it("refreshes a holding's firm on approval and on rejection", async () => {
    const { prisma } = makeRowPrisma({ id: 'h1', companyId: 'c1', investorId: 'i1' });
    prisma.investorHolding.findUnique.mockImplementation(async (...args: unknown[]) =>
      (args[0] as { select?: { investorId?: boolean } }).select?.investorId ? { investorId: 'i1' } : null,
    );

    await newService(prisma).moderate('investor', 'h1', 'REJECTED', 'admin1');

    expect(scoped(prisma.$executeRaw.mock.calls)).toEqual([{ table: 'Investor', ids: [['i1'], []] }]);
  });

  it("refreshes a company's people and firms: its status gates every role and holding on it", async () => {
    const { prisma } = makeRowPrisma({ id: 'c1' });

    await newService(prisma).moderate('company', 'c1', 'APPROVED', 'admin1');

    expect(scoped(prisma.$executeRaw.mock.calls)).toEqual([
      { table: 'Person', ids: [[], ['c1']] },
      { table: 'Investor', ids: [[], ['c1']] },
    ]);
    // …and its registry-only flag.
    expect(registryRefreshes(prisma.$executeRaw.mock.calls)).toEqual([[['c1']]]);
  });

  it.each(['round', 'acquisition', 'exit', 'diversity'] as const)(
    'runs no count refresh for a %s, only its company’s registry-only flag',
    async (type) => {
      const { prisma } = makeRowPrisma({ id: 'x1', companyId: 'c1' });
      // The companyOf read (select: companyId) names the row's company.
      const delegates = prisma as unknown as Record<string, { findUnique: jest.Mock }>;
      const table = { round: 'fundingRound', acquisition: 'acquisitionDeal', exit: 'exitEvent', diversity: 'diversitySignal' }[type];
      delegates[table]!.findUnique.mockImplementation(async (...args: unknown[]) =>
        (args[0] as { select?: { companyId?: boolean } }).select?.companyId ? { companyId: 'c1' } : null,
      );
      await newService(prisma).moderate(type, 'x1', 'REJECTED', 'admin1');
      expect(scoped(prisma.$executeRaw.mock.calls)).toEqual([]);
      expect(registryRefreshes(prisma.$executeRaw.mock.calls)).toEqual([[['c1']]]);
    },
  );

  it('runs no refresh for a proposal', async () => {
    const { prisma } = makePrisma({ name: 'Helia Labs' });
    await newService(prisma).moderate('proposal', 'p1', 'APPROVED', 'admin1');
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('still reports the decision when the refresh fails', async () => {
    const { prisma } = makeRowPrisma({ id: 'c1' });
    prisma.$executeRaw.mockRejectedValue(new Error('db down'));

    await expect(newService(prisma).moderate('company', 'c1', 'APPROVED', 'admin1')).resolves.toEqual({
      id: 'c1',
      type: 'company',
      moderationStatus: 'APPROVED',
    });
  });
});

describe('AdminService.moderate (retracting an approval)', () => {
  const approvedRound = {
    moderationStatus: 'APPROVED',
    name: 'Series B',
    company: { slug: 'helia', name: 'Helia' },
    submittedBy: null,
  };
  const round = {
    id: 'r1',
    companyId: 'c1',
    name: 'Series B',
    date: new Date('2024-03-01'),
    amountUsd: 75_000_000n,
    postMoneyUsd: null,
    lead: null,
    investors: [],
  };

  it('writes one RETRACT entry carrying what the profile showed', async () => {
    const { prisma, tx } = makeRowPrisma(round, null, approvedRound);

    await newService(prisma).moderate('round', 'r1', 'REJECTED', 'admin1');

    expect(tx.revision.create).toHaveBeenCalledTimes(1);
    const data = revisionData(tx.revision.create.mock.calls[0]![0]);
    expect(data).toMatchObject({
      companyId: 'c1',
      entityType: 'round',
      entityId: 'r1',
      field: '',
      action: 'RETRACT',
      actor: 'ADMIN',
      actorUserId: 'admin1',
    });
    expect(data.before).toMatchObject({ name: 'Series B', amountUsd: 75_000_000 });
    // No after-state: the row left the profile. JsonNull, never SQL NULL.
    expect(data.after).not.toBeNull();
    expect(tx.fundingRound.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { moderationStatus: 'REJECTED', reviewedAt: expect.any(Date), reviewedById: 'admin1' },
      }),
    );
  });

  it('leaves the Person a retracted role resolved', async () => {
    const { prisma, tx } = makeRowPrisma(
      { id: 'x1', companyId: 'c1', personId: 'h1', name: 'Jane Smith' },
      null,
      { ...approvedRound, role: 'CEO' },
    );
    await newService(prisma).moderate('person', 'x1', 'REJECTED', 'admin1');
    expect(tx.person.findFirst).not.toHaveBeenCalled();
    expect(tx.personRole.update).toHaveBeenCalledTimes(1);
    expect(revisionData(tx.revision.create.mock.calls[0]![0])).toMatchObject({ action: 'RETRACT' });
  });

  /** A Prisma double for rejecting an APPROVED edit proposal. */
  function makeRevertPrisma(opts: {
    changes: Record<string, unknown>;
    company?: Record<string, unknown>;
    revisions: { field: string; before: unknown; after: unknown }[];
    proposal?: Record<string, unknown>;
    partnerIdentifiers?: number;
    otherProposals?: { changes: Record<string, unknown> }[];
  }) {
    const company = { ...dbCompany(), partnerFields: [], partnerOnly: false, ...opts.company };
    const tx = {
      changeProposal: {
        findUniqueOrThrow: jest.fn(async () => ({
          id: 'p1',
          companyId: 'c1',
          changes: opts.changes,
          sourceUrl: null,
          submittedById: 'u1',
          clearedPartnerFields: [],
          company,
          ...opts.proposal,
        })),
        findMany: jest.fn(async () => opts.otherProposals ?? []),
        update: jest.fn(async () => ({})),
      },
      company: { update: jest.fn(async () => ({})) },
      revision: {
        // Newest first, as the query orders them.
        findMany: jest.fn(async () => opts.revisions),
        createMany: jest.fn(async () => ({})),
      },
      entityIdentifier: { count: jest.fn(async () => opts.partnerIdentifiers ?? 0) },
      source: { findUnique: jest.fn(async () => ({ id: 's1' })) },
      citation: { deleteMany: jest.fn(async () => ({ count: 1 })) },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      $executeRaw: jest.fn(async () => 0),
      changeProposal: {
        update: jest.fn(async () => ({})),
        findUnique: jest.fn(async () => ({
          moderationStatus: 'APPROVED',
          changes: opts.changes,
          company: { slug: 'helia', name: 'Helia' },
          submittedBy: null,
        })),
      },
    };
    return { prisma, tx };
  }

  const companyUpdate = (tx: ReturnType<typeof makeRevertPrisma>['tx']) =>
    (tx.company.update.mock.calls[0]![0] as unknown as { data: Record<string, unknown> }).data;

  it('restores only the fields still showing its value, money back to BigInt', async () => {
    const { prisma, tx } = makeRevertPrisma({
      changes: { hq: 'Berlin', headcount: 42, totalRaisedUsd: 5000 },
      // headcount was edited again after the approval.
      company: { hq: 'Berlin', headcount: 50, totalRaisedUsd: 5000n },
      revisions: [
        { field: 'hq', before: 'SF', after: 'Berlin' },
        { field: 'headcount', before: 10, after: 42 },
        { field: 'totalRaisedUsd', before: 1000, after: 5000 },
      ],
    });

    const result = await newService(prisma).moderate('proposal', 'p1', 'REJECTED', 'admin1');

    expect(result).toEqual({
      id: 'p1',
      type: 'proposal',
      moderationStatus: 'REJECTED',
      revertedFields: ['hq', 'totalRaisedUsd'],
      skippedFields: ['headcount'],
    });
    expect(companyUpdate(tx)).toEqual({ hq: 'SF', totalRaisedUsd: 1000n });
    const rows = (tx.revision.createMany.mock.calls[0]![0] as unknown as {
      data: Record<string, unknown>[];
    }).data;
    expect(rows).toEqual([
      expect.objectContaining({
        field: 'hq',
        before: 'Berlin',
        after: 'SF',
        action: 'RETRACT',
        actor: 'ADMIN',
        actorUserId: 'admin1',
        proposalId: 'p1',
      }),
      expect.objectContaining({ field: 'totalRaisedUsd', before: 5000, after: 1000 }),
    ]);
    expect(tx.changeProposal.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { moderationStatus: 'REJECTED', reviewedAt: expect.any(Date), reviewedById: 'admin1' },
    });
  });

  it('restores a null it replaced as SQL null on the row and JsonNull in the history', async () => {
    const { prisma, tx } = makeRevertPrisma({
      changes: { lastValuationUsd: 9000 },
      company: { lastValuationUsd: 9000n },
      revisions: [{ field: 'lastValuationUsd', before: null, after: 9000 }],
    });
    await newService(prisma).moderate('proposal', 'p1', 'REJECTED', 'admin1');
    expect(companyUpdate(tx)).toEqual({ lastValuationUsd: null });
    const [row] = (tx.revision.createMany.mock.calls[0]![0] as unknown as {
      data: Record<string, unknown>[];
    }).data;
    expect(row!.after).not.toBeNull();
    expect(row!.before).toBe(9000);
  });

  it('goes back past a re-approval that changed nothing', async () => {
    const { prisma, tx } = makeRevertPrisma({
      changes: { hq: 'Berlin' },
      company: { hq: 'Berlin' },
      revisions: [
        { field: 'hq', before: 'Berlin', after: 'Berlin' },
        { field: 'hq', before: 'SF', after: 'Berlin' },
      ],
    });
    await newService(prisma).moderate('proposal', 'p1', 'REJECTED', 'admin1');
    expect(companyUpdate(tx)).toEqual({ hq: 'SF' });
  });

  it('re-marks the partner fields the approval cleared, only for fields it reverts', async () => {
    const { prisma, tx } = makeRevertPrisma({
      changes: { hq: 'Berlin', headcount: 42 },
      company: { hq: 'Berlin', headcount: 50, partnerFields: ['description'] },
      revisions: [
        { field: 'hq', before: 'SF', after: 'Berlin' },
        { field: 'headcount', before: 10, after: 42 },
      ],
      proposal: { clearedPartnerFields: ['hq', 'headcount'] },
    });
    await newService(prisma).moderate('proposal', 'p1', 'REJECTED', 'admin1');
    expect(companyUpdate(tx)).toEqual({ hq: 'SF', partnerFields: ['description', 'hq'] });
    expect(tx.entityIdentifier.count).not.toHaveBeenCalled();
  });

  it('fails closed for an approval that predates the record: a partner-touched row re-marks every restored value', async () => {
    const { prisma, tx } = makeRevertPrisma({
      changes: { hq: 'Berlin', lastValuationUsd: 9000 },
      company: { hq: 'Berlin', lastValuationUsd: 9000n },
      revisions: [
        { field: 'hq', before: 'SF', after: 'Berlin' },
        { field: 'lastValuationUsd', before: null, after: 9000 },
      ],
      proposal: { clearedPartnerFields: null },
      partnerIdentifiers: 1,
    });
    await newService(prisma).moderate('proposal', 'p1', 'REJECTED', 'admin1');
    // A restored null has nothing to mask.
    expect(companyUpdate(tx)).toMatchObject({ partnerFields: ['hq'] });
  });

  it('marks nothing for a legacy approval on a row the partner never touched', async () => {
    const { prisma, tx } = makeRevertPrisma({
      changes: { hq: 'Berlin' },
      company: { hq: 'Berlin' },
      revisions: [{ field: 'hq', before: 'SF', after: 'Berlin' }],
      proposal: { clearedPartnerFields: null },
    });
    await newService(prisma).moderate('proposal', 'p1', 'REJECTED', 'admin1');
    expect(companyUpdate(tx)).toEqual({ hq: 'SF' });
  });

  it("deletes the reverted fields' citations, keeping any another approved edit also cites", async () => {
    const { prisma, tx } = makeRevertPrisma({
      changes: { hq: 'Berlin', headcount: 42, founded: 2019 },
      company: { hq: 'Berlin', headcount: 42, founded: 2020 },
      revisions: [
        { field: 'hq', before: 'SF', after: 'Berlin' },
        { field: 'headcount', before: 10, after: 42 },
        { field: 'founded', before: 2016, after: 2019 },
      ],
      proposal: { sourceUrl: 'https://example.com/report' },
      otherProposals: [{ changes: { headcount: 42 } }],
    });
    await newService(prisma).moderate('proposal', 'p1', 'REJECTED', 'admin1');
    expect(tx.citation.deleteMany).toHaveBeenCalledWith({
      where: {
        sourceId: 's1',
        entityType: 'company',
        entityId: 'c1',
        field: { in: ['hq'] },
        submittedById: 'u1',
      },
    });
  });

  it('touches nothing but the status when every field moved on', async () => {
    const { prisma, tx } = makeRevertPrisma({
      changes: { hq: 'Berlin' },
      company: { hq: 'Paris' },
      revisions: [{ field: 'hq', before: 'SF', after: 'Berlin' }],
    });
    const result = await newService(prisma).moderate('proposal', 'p1', 'REJECTED', 'admin1');
    expect(result).toMatchObject({ revertedFields: [], skippedFields: ['hq'] });
    expect(tx.company.update).not.toHaveBeenCalled();
    expect(tx.revision.createMany).not.toHaveBeenCalled();
    expect(tx.changeProposal.update).toHaveBeenCalled();
  });

  it('re-approving a reverted edit applies the diff again', async () => {
    const { prisma, tx } = makePrisma({ hq: 'Berlin' }, { moderationStatus: 'REJECTED' });
    await newService(prisma).moderate('proposal', 'p1', 'APPROVED', 'admin1');
    expect(tx.company.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { hq: 'Berlin' } });
  });

  describe('investor edits', () => {
    function makeInvestorRevert(opts: {
      changes: Record<string, unknown>;
      investor: Record<string, unknown>;
      previous: Record<string, unknown> | null;
      cleared?: string[] | null;
    }) {
      const investor = {
        id: 'inv1',
        slug: 'sequoia',
        name: 'Sequoia Capital',
        legalName: null,
        type: 'Venture',
        hq: 'Menlo Park',
        countryCode: 'US',
        websiteUrl: null,
        linkedinUrl: null,
        domain: null,
        description: null,
        foundedYear: 1972,
        partnerFields: [],
        partnerOnly: false,
        ...opts.investor,
      };
      const tx = {
        investorChangeProposal: {
          findUniqueOrThrow: jest.fn(async () => ({
            id: 'ip1',
            investorId: 'inv1',
            changes: opts.changes,
            previous: opts.previous,
            clearedPartnerFields: opts.cleared === undefined ? [] : opts.cleared,
            investor,
          })),
          update: jest.fn(async () => ({})),
        },
        investor: { update: jest.fn(async () => ({})) },
        entityIdentifier: { count: jest.fn(async () => 0) },
        revision: { create: jest.fn(), createMany: jest.fn() },
      };
      const prisma = {
        $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
        investorChangeProposal: {
          update: jest.fn(),
          findUnique: jest.fn(async () => ({
            moderationStatus: 'APPROVED',
            changes: opts.changes,
            investor: { slug: 'sequoia', name: 'Sequoia Capital' },
            submittedBy: null,
          })),
        },
      };
      return { prisma, tx };
    }

    it('restores `previous` for unchanged fields and re-marks the cleared ones', async () => {
      const { prisma, tx } = makeInvestorRevert({
        changes: { websiteUrl: 'https://new.example', hq: 'Menlo Park, CA' },
        investor: { websiteUrl: 'https://new.example', hq: 'Palo Alto', partnerFields: ['type'] },
        previous: { websiteUrl: 'http://old.example', hq: 'Menlo Park' },
        cleared: ['websiteUrl'],
      });
      const result = await newService(prisma).moderate('investorProposal', 'ip1', 'REJECTED', 'a1');
      expect(result).toMatchObject({ revertedFields: ['websiteUrl'], skippedFields: ['hq'] });
      expect(tx.investor.update).toHaveBeenCalledWith({
        where: { id: 'inv1' },
        data: { websiteUrl: 'http://old.example', partnerFields: ['type', 'websiteUrl'] },
      });
      expect(tx.investorChangeProposal.update).toHaveBeenCalledWith({
        where: { id: 'ip1' },
        data: { moderationStatus: 'REJECTED', reviewedAt: expect.any(Date), reviewedById: 'a1' },
      });
      expect(tx.revision.createMany).not.toHaveBeenCalled();
    });

    it('fails closed for a partner-only firm approved before the record', async () => {
      const { prisma, tx } = makeInvestorRevert({
        changes: { description: 'New' },
        investor: { description: 'New', partnerOnly: true },
        previous: { description: 'Partner copy' },
        cleared: null,
      });
      await newService(prisma).moderate('investorProposal', 'ip1', 'REJECTED', 'a1');
      expect(tx.investor.update).toHaveBeenCalledWith({
        where: { id: 'inv1' },
        data: { description: 'Partner copy', partnerFields: ['description'] },
      });
    });
  });
});
