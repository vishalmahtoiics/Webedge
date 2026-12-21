import { describe, expect, it } from 'vitest';
import { listOf, pageInfoOf } from './resource-mapping';

/**
 * Reading how much the provider says there is.
 *
 * The provider paginates inconsistently and says nothing about it in the rows.
 * Observed on a live account holding 32 websites:
 * `GET /api/hosting/v1/websites` returned 25 of them under `data`, with
 * `meta: { current_page: 1, per_page: 25, total: 32 }` beside them. The same
 * account's `/api/vps/v1/virtual-machines` returned a bare `[]` and
 * `/api/domains/v1/portfolio` a bare array of ten — no wrapper, no meta.
 *
 * So a sync cannot assume either shape, and the difference between "no total
 * was claimed" and "the total is zero" has to survive: the first means stop
 * after one request, the second would mean an empty account.
 */
describe('provider page info', () => {
  it('reads the total, page size and page number from a wrapped response', () => {
    const body = { data: [{}], meta: { current_page: 1, per_page: 25, total: 32 } };

    expect(pageInfoOf(body)).toEqual({ total: 32, perPage: 25, currentPage: 1 });
    expect(listOf(body)).toHaveLength(1);
  });

  it('claims nothing for a bare array', () => {
    // `/api/vps/v1/virtual-machines` and `/api/domains/v1/portfolio` both do
    // this. A null total means "no claim", so one request is the whole answer.
    expect(pageInfoOf([])).toEqual({ total: null, perPage: null, currentPage: null });
    expect(pageInfoOf([{ domain: 'example.test' }])).toEqual({
      total: null,
      perPage: null,
      currentPage: null,
    });
  });

  it('distinguishes an absent total from a total of zero', () => {
    // The whole point. Were these to collapse into one value, an account with
    // nothing on it and a response nobody could read would be the same row.
    expect(pageInfoOf({ data: [], meta: { total: 0 } }).total).toBe(0);
    expect(pageInfoOf({ data: [], meta: {} }).total).toBeNull();
    expect(pageInfoOf({ data: [] }).total).toBeNull();
  });

  it('refuses a total that is not a whole count', () => {
    // A string, a float or a negative is the provider saying something this
    // code does not understand. Coercing it would produce a page loop driven
    // by a number nobody meant.
    for (const total of ['32', 32.5, -1, null, {}, []]) {
      expect(pageInfoOf({ data: [], meta: { total } }).total, String(total)).toBeNull();
    }
  });

  it('accepts camelCase meta as well as snake_case', () => {
    expect(pageInfoOf({ data: [], meta: { perPage: 25, currentPage: 2 } })).toEqual({
      total: null,
      perPage: 25,
      currentPage: 2,
    });
  });

  it('is not fooled by a meta that is not an object', () => {
    for (const meta of ['x', 5, [], null]) {
      expect(pageInfoOf({ data: [], meta }).total, String(meta)).toBeNull();
    }
  });
});
