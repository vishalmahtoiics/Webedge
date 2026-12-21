import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { AdminDomainsService } from '../src/domains/admin-domains.service';
import type { PrismaService } from '../src/prisma/prisma.service';

/**
 * One domain name, one row — even when the provider sends it twice.
 *
 * Verified against a live account: a portfolio lists the same domain under two
 * ids, once as `type: domain` carrying an expiry and once as
 * `type: free_domain` with `expires_at: null`. Both are genuine portfolio
 * items, so a sync that stored only one of them would be dropping a record it
 * could read. Both are stored, and this page folds them.
 *
 * Which of the two the folded row points at is not cosmetic. Assigning a
 * discovered domain to a customer reads `expiresAt` off the row it was handed
 * and writes it onto the customer's `Domain`. Point it at the free-domain twin
 * and a domain that expires next February is recorded as never expiring —
 * decided, before this, by whatever order the provider happened to list them
 * in.
 *
 * Against the real database, because the fold is over two Prisma queries and a
 * map; a mock of those queries would be a mock of the thing under test.
 */
describe('domain list merge', () => {
  const prisma = new PrismaClient() as PrismaService;
  const domains = new AdminDomainsService(prisma);

  const suffix = Date.now().toString(36);
  const name = `twin-${suffix}.test`;
  let accountId: string;
  let customerId: string;

  const discovered = (providerKey: string, expiresAt: Date | null, lastSeenAt: Date) =>
    prisma.discoveredResource.create({
      data: {
        hostingAccountId: accountId,
        kind: 'DOMAIN',
        providerKey,
        name,
        status: 'active',
        expiresAt,
        firstSeenAt: lastSeenAt,
        lastSeenAt,
        raw: {},
      },
    });

  const rowFor = async () => {
    const { items } = await domains.list({ search: name, take: 50 });
    return items.filter((item) => item.name === name);
  };

  beforeAll(async () => {
    await prisma.$connect();
    const account = await prisma.hostingAccount.create({
      data: { accountName: `Merge test ${suffix}`, productFamily: 'shared', status: 'ACTIVE' },
    });
    accountId = account.id;

    const customer = await prisma.customer.create({
      data: {
        fullName: 'Merge Fixture',
        email: `merge-${suffix}@isolation.test`,
        status: 'ACTIVE',
        billingState: '27',
      },
    });
    customerId = customer.id;
  });

  afterEach(async () => {
    await prisma.discoveredResource.deleteMany({ where: { hostingAccountId: accountId } });
    await prisma.domain.deleteMany({ where: { name } });
  });

  afterAll(async () => {
    await prisma.domain.deleteMany({ where: { customerId } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.hostingAccount.deleteMany({ where: { id: accountId } });
    await prisma.$disconnect();
  });

  it('shows one row for a name the provider sent twice', async () => {
    // Two rows for one domain is how somebody deletes the one they were not
    // looking at.
    await discovered('21089467', null, new Date('2026-12-01T00:00:00Z'));
    await discovered('21089474', new Date('2027-02-20T05:22:12Z'), new Date('2026-12-02T00:00:00Z'));

    expect(await rowFor()).toHaveLength(1);
  });

  it('keeps the expiry when the twin that carries one is listed first', async () => {
    await discovered('21089474', new Date('2027-02-20T05:22:12Z'), new Date('2026-12-02T00:00:00Z'));
    await discovered('21089467', null, new Date('2026-12-01T00:00:00Z'));

    const [row] = await rowFor();
    expect(row.expiresAt, 'a null from the twin must not erase it').toEqual(
      new Date('2027-02-20T05:22:12Z'),
    );
    expect(row.discoveredId).not.toBeNull();
  });

  it('keeps the expiry when the twin that carries one is listed last', async () => {
    // The same assertion in the other order. This is the one that was decided
    // by luck: whichever row arrived last used to win outright.
    await discovered('21089467', null, new Date('2026-12-01T00:00:00Z'));
    await discovered('21089474', new Date('2027-02-20T05:22:12Z'), new Date('2026-12-02T00:00:00Z'));

    const [row] = await rowFor();
    expect(row.expiresAt).toEqual(new Date('2027-02-20T05:22:12Z'));
  });

  it('points the assignment at the twin that carries the expiry, in either order', async () => {
    // What the row points at is what an assignment copies onto the customer's
    // domain, so it must be the informative one and not the last one seen.
    const withExpiry = await discovered(
      '21089474',
      new Date('2027-02-20T05:22:12Z'),
      new Date('2026-12-02T00:00:00Z'),
    );
    await discovered('21089467', null, new Date('2026-12-09T00:00:00Z'));

    const [row] = await rowFor();
    expect(row.discoveredId).toBe(withExpiry.id);
  });

  it('reports the most recent sighting across both twins', async () => {
    // A duplicate seen earlier must not make a live domain look stale.
    await discovered('21089474', new Date('2027-02-20T05:22:12Z'), new Date('2026-12-09T00:00:00Z'));
    await discovered('21089467', null, new Date('2026-12-01T00:00:00Z'));

    const [row] = await rowFor();
    expect(row.lastSeenAt).toEqual(new Date('2026-12-09T00:00:00Z'));
  });

  it('still folds a sold domain together with both account rows', async () => {
    // The original case, which must keep working: sold and present upstream is
    // one row reading `both`, not two — and not three now that the provider
    // contributes a pair.
    await prisma.domain.create({
      data: { name, customerId, status: 'ACTIVE', dnsManaged: false },
    });

    await discovered('21089474', new Date('2027-02-20T05:22:12Z'), new Date('2026-12-02T00:00:00Z'));
    await discovered('21089467', null, new Date('2026-12-01T00:00:00Z'));

    const rows = await rowFor();
    expect(rows).toHaveLength(1);
    expect(rows[0].origin).toBe('both');
    expect(rows[0].domainId).not.toBeNull();
    expect(rows[0].expiresAt).toEqual(new Date('2027-02-20T05:22:12Z'));
  });
});
