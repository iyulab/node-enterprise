import { describe, it, expect, vi } from 'vitest';
import { createQuerySource, RowLimitError, type ViewQuery, type ViewQueryResult } from '../src/list/querySource';

/** A list source from one query function: paging, sorting, search and filters in, one page of rows out. */
type Row = { id: number };
type Pending = { query: ViewQuery; resolve(r: ViewQueryResult<Row, string>): void; reject(e: unknown): void };

const tick = () => new Promise((r) => setTimeout(r, 0));
const rows = (...ids: number[]) => ids.map((id) => ({ id }));

function setup(options = {}) {
  const calls: Pending[] = [];
  const source = createQuerySource<Row, string>((query) => new Promise((resolve, reject) => { calls.push({ query, resolve, reject }); }), options);
  return { calls, source };
}

async function loaded(options = {}, total = 100) {
  const s = setup(options);
  const unsubscribe = s.source.subscribe(() => {});
  await tick();
  s.calls[0].resolve({ data: rows(1), totalCount: total, extra: 'first' });
  await tick();
  return { ...s, unsubscribe };
}

describe('createQuerySource', () => {
  it('asks once someone listens, with the starting conditions, and is loading until the answer', async () => {
    const { calls, source } = setup({ pageSize: 10, initialPage: 2, initialSearch: 'a', initialSort: [{ key: 'id', direction: 'desc' }] });
    await tick();
    expect(calls).toHaveLength(0);
    expect(source.getState().loading).toBe(true);
    source.subscribe(() => {});
    source.subscribe(() => {});
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0].query).toMatchObject({ page: 2, pageSize: 10, search: 'a', filters: {}, sortCriteria: [{ key: 'id', direction: 'desc' }] });
    calls[0].resolve({ data: rows(1, 2), totalCount: 22, extra: 'x' });
    await tick();
    expect(source.getState()).toMatchObject({ data: rows(1, 2), totalCount: 22, extra: 'x', loading: false, error: null, page: 2 });
  });

  it.each([
    ['setSearch', 'b', { search: 'b' }],
    ['setSort', [{ key: 'id', direction: 'asc' }], { sortCriteria: [{ key: 'id', direction: 'asc' }] }],
    ['setPageSize', 50, { pageSize: 50 }],
    ['setFilters', { id: { type: 'text' } }, { filters: { id: { type: 'text' } } }],
  ] as const)('%s goes back to the first page in one request; the same value again asks nothing', async (method, value, expected) => {
    const { calls, source } = await loaded({ initialPage: 3 });
    (source[method] as (v: unknown) => void)(value);
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1].query).toMatchObject({ page: 0, ...expected });
    calls[1].resolve({ data: rows(9), totalCount: 100 });
    await tick();
    source.setPage(2);
    await tick();
    (source[method] as (v: unknown) => void)(structuredClone(value));
    await tick();
    expect(calls).toHaveLength(3);
    expect(source.getState().page).toBe(2);
  });

  it('keeps the rows while it reads again', async () => {
    const { source } = await loaded();
    source.setPage(1);
    await tick();
    expect(source.getState()).toMatchObject({ loading: true, data: rows(1), page: 1 });
  });

  it('the last conditions win: the earlier request is aborted and its late answer or failure is dropped', async () => {
    const { calls, source } = await loaded();
    source.setSearch('a');
    await tick();
    source.setSearch('ab');
    await tick();
    expect(calls[1].query.signal.aborted).toBe(true);
    calls[2].resolve({ data: rows(2), totalCount: 1 });
    await tick();
    calls[1].resolve({ data: rows(666), totalCount: 666 });
    await tick();
    expect(source.getState()).toMatchObject({ data: rows(2), totalCount: 1, loading: false });
    source.setSearch('abc');
    await tick();
    source.setSearch('abcd');
    await tick();
    calls[3].reject(new Error('late'));
    await tick();
    expect(source.getState()).toMatchObject({ loading: true, error: null });
  });

  it('changes in the same tick are one request — a new condition of the screen is setPage(0) and refresh()', async () => {
    const { calls, source } = await loaded({ initialPage: 2 });
    source.setPage(0);
    source.refresh();
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1].query.page).toBe(0);
  });

  it('refresh reads the same conditions again', async () => {
    const { calls, source } = await loaded({ initialPage: 1 });
    source.refresh();
    await tick();
    expect(calls).toHaveLength(2);
    expect({ ...calls[1].query, signal: null }).toEqual({ ...calls[0].query, signal: null });
  });

  it('reads the last page when the one shown no longer exists, staying in «loading» on the way', async () => {
    const { calls, source } = await loaded({ initialPage: 4, pageSize: 20 });
    source.refresh();
    await tick();
    const seen: boolean[] = [];
    source.subscribe(() => seen.push(source.getState().loading));
    calls[1].resolve({ data: [], totalCount: 41 });
    await tick();
    expect(calls[2].query.page).toBe(2);
    expect(seen).not.toContain(false);
    calls[2].resolve({ data: rows(41), totalCount: 41 });
    await tick();
    expect(source.getState()).toMatchObject({ page: 2, data: rows(41), loading: false });
  });

  it('an empty result is page 0, not loading, no rows', async () => {
    const { calls, source } = setup({ initialPage: 0 });
    source.subscribe(() => {});
    await tick();
    calls[0].resolve({ data: [], totalCount: 0 });
    await tick();
    expect(calls).toHaveLength(1);
    expect(source.getState()).toMatchObject({ page: 0, totalCount: 0, loading: false });
  });

  it('a failure is the error that was thrown; the extra of the last answer stays; the next answer clears it', async () => {
    const { calls, source } = await loaded();
    const failure = Object.assign(new Error('No access'), { status: 403 });
    source.refresh();
    await tick();
    calls[1].reject(failure);
    await tick();
    expect(source.getState()).toMatchObject({ data: [], totalCount: 0, loading: false, extra: 'first' });
    expect(source.getState().error).toBe(failure);
    source.refresh();
    await tick();
    calls[2].reject('offline');
    await tick();
    expect(source.getState().error).toEqual({ message: 'offline' });
    source.refresh();
    await tick();
    calls[3].resolve({ data: rows(3), totalCount: 1 });
    await tick();
    expect(source.getState()).toMatchObject({ error: null, data: rows(3) });
  });

  it('a query function that throws at once is a failure too', async () => {
    const source = createQuerySource<Row>(() => { throw new Error('bad'); });
    source.subscribe(() => {});
    await tick();
    expect(source.getState()).toMatchObject({ loading: false, error: { message: 'bad' } });
  });

  it('when the last listener leaves the request is aborted; listening again reads again', async () => {
    const { calls, source, unsubscribe } = await loaded();
    source.refresh();
    await tick();
    unsubscribe();
    expect(calls[1].query.signal.aborted).toBe(true);
    source.setSearch('x');
    await tick();
    expect(calls).toHaveLength(2);
    source.subscribe(() => {});
    await tick();
    expect(calls[2].query.search).toBe('x');
  });

  it('hands out the same state object until something changes', async () => {
    const { source } = await loaded();
    const before = source.getState();
    const listener = vi.fn();
    source.subscribe(listener);
    source.setPage(before.page);
    await tick();
    expect(source.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });
});

/** Everything the list shows, read page by page: the way to export a list that is not OData. */
describe('createQuerySource fetchAll', () => {
  const all = rows(...Array.from({ length: 250 }, (_, i) => i));
  /** A server that gives at most `cap` rows a page. */
  function server(cap = Infinity, total = all.length) {
    const queries: ViewQuery[] = [];
    const source = createQuerySource<Row>(async (query) => {
      queries.push(query);
      const size = Math.min(cap, query.pageSize);
      return { data: all.slice(query.page * size, (query.page + 1) * size), totalCount: total };
    }, { pageSize: 20, initialPage: 3, initialSearch: 'a', initialSort: [{ key: 'id', direction: 'desc' }] });
    return { queries, source };
  }

  it('reads every page under the conditions of the list and leaves its state alone', async () => {
    const { queries, source } = server();
    source.setFilters({ id: { type: 'number' } });
    const before = source.getState();
    const progress = vi.fn();
    expect(await source.fetchAll({ onProgress: progress })).toEqual(all);
    expect(queries.map((q) => [q.page, q.pageSize])).toEqual([[0, 100], [1, 100], [2, 100]]);
    expect(queries[2]).toMatchObject({ search: 'a', filters: { id: { type: 'number' } }, sortCriteria: [{ key: 'id', direction: 'desc' }], criteria: {} });
    expect(progress.mock.calls).toEqual([[100, 250], [200, 250], [250, 250]]);
    expect(source.getState()).toBe(before);
  });

  it('follows a server that gives fewer rows a page than asked', async () => {
    const { queries, source } = server(60);
    expect(await source.fetchAll({ pageSize: 200 })).toEqual(all);
    expect(queries.map((q) => [q.page, q.pageSize])).toEqual([[0, 200], [1, 60], [2, 60], [3, 60], [4, 60]]);
  });

  it('keeps the conditions it started with when the list changes meanwhile', async () => {
    const { queries, source } = server();
    const reading = source.fetchAll();
    source.setSearch('b');
    await reading;
    expect(queries.map((q) => q.search)).toEqual(['a', 'a', 'a']);
  });

  it('refuses more rows than the limit after one request, and gives exactly the limit', async () => {
    const { queries, source } = server();
    const error = await source.fetchAll({ maxRows: 249 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RowLimitError);
    expect(error).toMatchObject({ name: 'RowLimitError', total: 250, maxRows: 249 });
    expect((error as Error).message).toContain('249');
    expect(queries).toHaveLength(1);
    expect(await source.fetchAll({ maxRows: 250 })).toHaveLength(250);
  });

  it('refuses a result that stops short of its count', async () => {
    await expect(server(Infinity, 300).source.fetchAll()).rejects.toThrow('250');
  });

  it('an empty result is an empty list; a failure of the query function comes through as it is', async () => {
    expect(await createQuerySource<Row>(async () => ({ data: [], totalCount: 0 })).fetchAll()).toEqual([]);
    const failure = new Error('down');
    await expect(createQuerySource<Row>(async () => { throw failure; }).fetchAll()).rejects.toBe(failure);
  });

  it('stops when aborted, also with a query function that ignores the signal', async () => {
    const { queries, source } = server();
    const controller = new AbortController();
    const reading = source.fetchAll({ signal: controller.signal, onProgress: () => controller.abort() });
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(queries).toHaveLength(1);
  });
});
