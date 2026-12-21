import { Injectable, Logger } from '@nestjs/common';
import { DiscoveredKind, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ActivityService } from '../activity/activity.service';
import { ProviderAccountsService } from './provider-accounts.service';
import { ProviderRateLimiter } from './rate-limiter.service';
import { probe } from './hostinger.client';
import { keysOf, listOf, mapResource, pageInfoOf, type PageInfo } from './resource-mapping';
import { notFound } from '../common/errors';
import type { Principal } from '../common/principal';

/**
 * Pulls what exists on the provider account into WebEdge's own database.
 *
 * The point is that pages stop asking the provider. A page load reads local
 * state — never a live provider call — so the inventory has to be here before
 * anything can show it, and a sync is the only thing that fetches.
 *
 * **Read-only.** Every call is a GET. Nothing on the provider is created,
 * changed or deleted, which is what makes it safe to run against a live account
 * under the rule that nothing outside production is written to unless its name
 * starts with `wetest-`.
 *
 * **Nothing discovered belongs to a customer.** Rows land in
 * `DiscoveredResource`, which is infrastructure, not in `Domain` or `Website`,
 * which are customer-owned and carry a non-null tenant. Attaching one to a
 * customer is a separate, deliberate act by a staff member — and it has to be,
 * because attaching the wrong domain to the wrong customer is a tenancy breach
 * that nothing downstream can undo.
 */

const SOURCES: Array<{ kind: DiscoveredKind; area: string; path: string }> = [
  { kind: DiscoveredKind.DOMAIN, area: 'domains', path: '/api/domains/v1/portfolio' },
  { kind: DiscoveredKind.WEBSITE, area: 'websites', path: '/api/hosting/v1/websites' },
  { kind: DiscoveredKind.WEBSITE, area: 'agency websites', path: '/api/agency-hosting/v1/websites' },
  { kind: DiscoveredKind.VPS, area: 'vps', path: '/api/vps/v1/virtual-machines' },
  { kind: DiscoveredKind.SUBSCRIPTION, area: 'billing', path: '/api/billing/v1/subscriptions' },
];

/**
 * Which fields each kind of resource is expected to have.
 *
 * A hosting website has no expiry — the subscription that pays for it does —
 * so reporting a missing `expiresAt` there is a false alarm, and a false alarm
 * on a diagnostic is worse than none: it teaches whoever reads it to ignore the
 * line where a real gap will appear.
 *
 * Confirmed against a live account: the websites payload carries
 * `client_id, created_at, domain, horizons_uuid, is_enabled, order_id,
 * parent_domain, root_directory, username, vhost_type, website_type` — a name
 * and a status flag, and nothing resembling an expiry.
 */
const EXPECTED_FIELDS: Record<DiscoveredKind, string[]> = {
  [DiscoveredKind.DOMAIN]: ['name', 'status', 'expiresAt'],
  [DiscoveredKind.WEBSITE]: ['name', 'status'],
  [DiscoveredKind.VPS]: ['name', 'status'],
  [DiscoveredKind.SUBSCRIPTION]: ['name', 'status', 'expiresAt'],
};

export type SyncedSource = {
  area: string;
  kind: DiscoveredKind;
  ok: boolean;
  status: number | null;
  /** Records the provider returned. Null when the response was unreadable. */
  received: number | null;
  stored: number;
  /** Records with no stable key, which cannot be tracked across syncs. */
  skipped: number;
  /** Stored rows whose name could not be resolved. */
  unnamed: number;
  /**
   * Target fields no row in this source resolved.
   *
   * A field missing from one record is that record's gap; a field missing from
   * every record means the candidate key list does not cover this product. The
   * second is a mapping defect and needs to be visible as one — the symptom
   * otherwise is a column that is simply blank everywhere, which reads as the
   * provider having nothing to say.
   */
  unresolved: string[];
  /** The payload's own keys, present whenever something went unresolved. */
  payloadKeys?: string[];
  /**
   * The provider claimed more records than it served.
   *
   * Its own flag rather than something to infer from `detail`, because "this
   * inventory is short" is a different fact from "this product is not on the
   * account" and a page that renders both as prose cannot sort them.
   */
  truncated?: boolean;
  detail?: string;
};

export type SyncReport = {
  accountId: string;
  syncedAt: Date;
  sources: SyncedSource[];
  totalStored: number;
};

@Injectable()
export class ProviderSyncService {
  private readonly logger = new Logger(ProviderSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly accounts: ProviderAccountsService,
    private readonly rateLimiter: ProviderRateLimiter,
  ) {}

  async sync(principal: Principal, accountId: string): Promise<SyncReport> {
    const account = await this.prisma.hostingAccount.findUnique({
      where: { id: accountId },
      select: { id: true, accountName: true },
    });
    if (!account) throw notFound('provider account');

    const token = await this.accounts.activeToken(accountId);
    const syncedAt = new Date();
    const sources: SyncedSource[] = [];

    for (const source of SOURCES) {
      await this.rateLimiter.acquire(accountId);
      sources.push(await this.syncSource(accountId, token, source, syncedAt));
    }

    const totalStored = sources.reduce((sum, source) => sum + source.stored, 0);
    const anyRead = sources.some((source) => source.ok);

    await this.prisma.hostingAccount.update({
      where: { id: accountId },
      data: {
        lastSyncedAt: syncedAt,
        lastErrorAt: anyRead ? null : syncedAt,
        lastError: anyRead ? null : (sources.find((s) => !s.ok)?.detail ?? 'Nothing could be read.'),
        // Capacity from the provider's own count, not from anything typed in.
        websiteSlotsUsed: sources
          .filter((source) => source.kind === DiscoveredKind.WEBSITE && source.ok)
          .reduce((sum, source) => sum + source.stored, 0),
      },
    });

    await this.activity.record(principal, {
      action: 'admin.provider_account.synced',
      resourceType: 'hosting_account',
      resourceId: accountId,
      newValue: {
        totalStored,
        sources: sources.map((s) => ({ area: s.area, ok: s.ok, stored: s.stored })),
      },
    });

    return { accountId, syncedAt, sources, totalStored };
  }

  private async syncSource(
    accountId: string,
    token: string,
    source: { kind: DiscoveredKind; area: string; path: string },
    syncedAt: Date,
  ): Promise<SyncedSource> {
    const outcome = await probe(token, source.area, source.path);

    if (!outcome.ok) {
      // A product the account does not have answers 404, which is not a fault
      // and not an empty inventory either. It is recorded as what it was.
      return {
        area: source.area,
        kind: source.kind,
        ok: false,
        status: outcome.status,
        received: null,
        stored: 0,
        skipped: 0,
        unnamed: 0,
        unresolved: [],
        detail: outcome.detail,
      };
    }

    // Re-fetched rather than threaded through `probe`, which deliberately
    // returns a count and not a body — its job is answering "does this work",
    // and widening it to carry payloads would put provider data on a path that
    // exists to be safe to log.
    const fetched = await this.fetchRows(token, source.path);
    if (fetched === null) {
      return {
        area: source.area,
        kind: source.kind,
        ok: true,
        status: outcome.status,
        received: null,
        stored: 0,
        skipped: 0,
        unnamed: 0,
        unresolved: [],
        detail: 'The provider answered, but nothing list-shaped was found in the response.',
      };
    }

    const { rows, total, truncated } = fetched;

    let stored = 0;
    let skipped = 0;
    let unnamed = 0;
    /** Fields resolved by at least one record in this source. */
    const resolvedSomewhere = new Set<string>();

    for (const row of rows) {
      const mapped = mapResource(row);
      if (!mapped) {
        // No stable key, so it cannot be matched on a later sync. Storing it
        // would duplicate the row on every run.
        skipped += 1;
        continue;
      }
      if (mapped.name === null) unnamed += 1;
      for (const field of mapped.mapped) resolvedSomewhere.add(field);

      await this.prisma.discoveredResource.upsert({
        where: {
          hostingAccountId_kind_providerKey: {
            hostingAccountId: accountId,
            kind: source.kind,
            providerKey: mapped.providerKey,
          },
        },
        create: {
          hostingAccountId: accountId,
          kind: source.kind,
          providerKey: mapped.providerKey,
          name: mapped.name,
          status: mapped.status,
          expiresAt: mapped.expiresAt,
          raw: mapped.raw as Prisma.InputJsonValue,
          mapped: mapped.mapped,
          lastSeenAt: syncedAt,
        },
        update: {
          name: mapped.name,
          status: mapped.status,
          expiresAt: mapped.expiresAt,
          raw: mapped.raw as Prisma.InputJsonValue,
          mapped: mapped.mapped,
          lastSeenAt: syncedAt,
          // firstSeenAt is deliberately untouched: it is when this resource
          // first appeared on the account, which a re-sync does not change.
        },
      });
      stored += 1;
    }

    // Only meaningful when something was stored: nothing resolved out of
    // nothing is not a mapping gap.
    const unresolved =
      stored > 0
        ? EXPECTED_FIELDS[source.kind].filter((field) => !resolvedSomewhere.has(field))
        : [];

    return {
      area: source.area,
      kind: source.kind,
      ok: true,
      status: outcome.status,
      received: rows.length,
      stored,
      skipped,
      unnamed,
      unresolved,
      // The fix, handed over: the provider's own key names, so the candidate
      // list is corrected against what was actually sent rather than guessed
      // at a second time. Shown whenever anything went unread — including a
      // field that no record resolved, which is the case a count of unnamed
      // rows alone does not catch.
      payloadKeys:
        unnamed > 0 || skipped > 0 || unresolved.length > 0 ? keysOf(rows) : undefined,
      // Said out loud, because the alternative is an inventory that is short
      // and looks complete. The count the provider claimed is named next to
      // the count we actually have, so the gap is a number somebody can act
      // on rather than an absence nobody notices.
      truncated: truncated || undefined,
      detail: truncated
        ? `The provider reported ${total} records but served ${rows.length}. ` +
          'The rest could not be read, so this inventory is incomplete. Re-run the sync.'
        : undefined,
    };
  }

  /**
   * The raw list, every page of it.
   *
   * Separate from `probe` so the safe path stays payload-free.
   *
   * Paginated because the provider paginates and does not say so in the rows.
   * `/api/hosting/v1/websites` answers 25 records with
   * `meta: { total: 32 }` beside them; a single request stored 25 websites and
   * reported success, and the seven that were missing were visible nowhere.
   * An inventory with a silent gap is worse than one that fails, because
   * nothing sends anyone to look.
   *
   * Products that answer with a bare array carry no `meta`, so they make one
   * request and stop — a null total is "no claim was made", never "there is
   * nothing more".
   *
   * `truncated` is the honest outcome when the provider promised more than it
   * delivered: a page that failed, or one that came back empty while the total
   * still said there was more. It is reported rather than retried forever, and
   * never rounded down to a smaller inventory that looks whole.
   */
  private async fetchRows(
    token: string,
    path: string,
  ): Promise<{ rows: unknown[]; total: number | null; truncated: boolean } | null> {
    const first = await this.fetchPage(token, path, 1);
    if (first === null) return null;

    const rows = [...first.rows];
    const total = first.page.total;

    // Nothing claimed, or everything already here.
    if (total === null || rows.length >= total) {
      return { rows, total, truncated: false };
    }

    // Bounded. A provider that keeps reporting a total it will not serve must
    // not turn a sync into an endless loop, and 50 pages of the largest page
    // size this API offers is far past any real account.
    const MAX_PAGES = 50;
    for (let page = (first.page.currentPage ?? 1) + 1; page <= MAX_PAGES; page += 1) {
      const next = await this.fetchPage(token, path, page);

      // A failed page is a gap we know about. Keep what we have and say so,
      // rather than discarding a partial inventory or presenting it as whole.
      if (next === null) return { rows, total, truncated: true };

      // An empty page while the total still says there is more means the two
      // disagree. Believe the rows, report the disagreement.
      if (next.rows.length === 0) return { rows, total, truncated: rows.length < total };

      rows.push(...next.rows);
      if (rows.length >= total) return { rows, total, truncated: false };
    }

    return { rows, total, truncated: rows.length < total };
  }

  /** One page. Null when the response could not be read at all. */
  private async fetchPage(
    token: string,
    path: string,
    page: number,
  ): Promise<{ rows: unknown[]; page: PageInfo } | null> {
    // Page one is requested without the parameter so that an endpoint which
    // does not paginate is called exactly as it always was.
    const url = new URL(`https://developers.hostinger.com${path}`);
    if (page > 1) {
      url.searchParams.set('page', String(page));
      url.searchParams.set('per_page', '100');
    }

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'User-Agent': 'WebEdge/1.0',
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) return null;

      const body = await response.json();
      const rows = listOf(body);
      if (rows === null) return null;
      return { rows, page: pageInfoOf(body) };
    } catch (error) {
      // Never the raw message: a fetch rejection can quote the request, and the
      // request carries the Authorization header.
      this.logger.error(
        `Sync fetch failed for ${path}: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return null;
    }
  }
}
