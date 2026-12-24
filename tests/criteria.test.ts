import { describe, it, expect, vi } from 'vitest';
import { createCriteria } from '../src/list/criteria';
import { createQuerySource, type ViewQuery } from '../src/list/querySource';

/** The named conditions of a list: one set that the tabs, chips, counts and the query all read. */
type Order = { id: number; status: string; category: string };
const ORDERS: Order[] = [
  { id: 1, status: 'open', category: 'A' },
  { id: 2, status: 'open', category: 'B' },
  { id: 3, status: 'closed', category: 'A' },
  { id: 4, status: 'closed', category: 'C, D' },
];
const make = (initial?: string) => createCriteria<Order>()({
  status: { initial, test: (o, v) => o.status === v, label: (v) => `Status: ${v}` },
  category: { many: true, test: (o, _v, all) => all.includes(o.category), label: (_v, all) => `Category: ${all.join(' or ')}` },
  note: {},
});
const ids = (rows: Order[]) => rows.map((o) => o.id);
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('createCriteria', () => {
  it('filters by every criterion in force, and by all but one for the counts beside it', () => {
    const c = make();
    expect(ids(c.filter(ORDERS))).toEqual([1, 2, 3, 4]);
    c.set('status', 'open');
    c.toggle('category', 'A');
    expect(ids(c.filter(ORDERS))).toEqual([1]);
    expect(ids(c.filter(ORDERS, 'category'))).toEqual([1, 2]);
    expect(ids(c.filter(ORDERS, ['status', 'category']))).toEqual([1, 2, 3, 4]);
    c.toggle('category', 'B');
    expect(ids(c.filter(ORDERS))).toEqual([1, 2]);
  });

  it('a criterion without a test narrows nothing here — the server does', () => {
    const c = make();
    c.set('note', 'x');
    expect(c.active).toEqual(['note']);
    expect(c.filter(ORDERS)).toHaveLength(4);
  });

  it('toggles a value in and out, keeps values with commas whole, and drops empty and repeated ones', () => {
    const c = make();
    c.toggle('category', 'C, D');
    expect(ids(c.filter(ORDERS))).toEqual([4]);
    c.toggle('category', 'C, D');
    expect(c.active).toEqual([]);
    c.set('category', ['A', '', 'A']);
    expect(c.getAll('category')).toEqual(['A']);
    c.toggle('status', 'open');
    c.toggle('status', 'closed');
    expect(c.get('status')).toBe('closed');
    c.toggle('status', 'closed');
    expect(c.get('status')).toBe('');
  });

  it('tells its listeners once per change and not when nothing changed', () => {
    const c = make('open');
    const heard = vi.fn();
    const stop = c.subscribe(heard);
    c.set('status', 'open');
    expect(heard).not.toHaveBeenCalled();
    const before = c.values;
    c.assign({ status: 'closed', category: ['A', 'B'] });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(c.values).not.toBe(before);
    c.clear();
    expect(c.values).toEqual({});
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    c.set('status', 'open');
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('says what each one means, and which single one to clear when nothing is left', () => {
    const c = make('open');
    c.set('category', ['C, D']);
    expect(c.active.map(c.label)).toEqual(['Status: open', 'Category: C, D']);
    expect(c.filter(ORDERS)).toEqual([]);
    expect(c.relax(ORDERS)).toEqual([
      { name: 'status', label: 'Status: open', count: 1 },
      { name: 'category', label: 'Category: C, D', count: 2 },
    ]);
    c.assign({ status: 'gone', category: ['A'] });
    expect(c.relax(ORDERS).map((w) => w.name)).toEqual(['status']);
  });

  it('a name it does not have is an error, not a silent filter that never applies', () => {
    expect(() => make().set('stauts' as 'status', 'open')).toThrow(/"stauts" is not one of its names \(status, category, note\)/);
  });
});

describe('createQuerySource with criteria', () => {
  function setup() {
    const criteria = make('open');
    const asked: ViewQuery[] = [];
    const source = createQuerySource<Order>(async (query) => { asked.push(query); return { data: ORDERS, totalCount: 100 }; }, { criteria, initialPage: 2 });
    return { criteria, asked, source };
  }

  it('hands them to the query and reads from the first page after a change', async () => {
    const { criteria, asked, source } = setup();
    source.subscribe(() => {});
    await tick();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ page: 2, criteria: { status: 'open' } });
    criteria.set('status', 'closed');
    criteria.toggle('category', 'A');
    await tick();
    expect(asked).toHaveLength(2);
    expect(asked[1]).toMatchObject({ page: 0, criteria: { status: 'closed', category: ['A'] } });
  });

  it('does not ask while no one listens, and catches up from the first page when someone does', async () => {
    const { criteria, asked, source } = setup();
    source.subscribe(() => {})();
    criteria.set('status', 'closed');
    await tick();
    expect(asked).toHaveLength(0);
    source.subscribe(() => {});
    await tick();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ page: 0, criteria: { status: 'closed' } });
  });

  it('a source without criteria gets an empty set', async () => {
    const asked: ViewQuery[] = [];
    createQuerySource<Order>(async (query) => { asked.push(query); return { data: [], totalCount: 0 }; }).subscribe(() => {});
    await tick();
    expect(asked[0].criteria).toEqual({});
  });
});
