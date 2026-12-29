import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { userEvent } from 'vitest/browser';
import { Locale } from '@iyulab/components/utilities/locale';
import '../../src/list-page';
import { bindCriteriaToLocation, createCriteria, type CriteriaLocationOptions } from '../../src/list-page';
import type { UListPage } from '../../src/list/UListPage';

/**
 * Named criteria on the page: the row of chips `u-list-page` draws from them, and the address they are kept in.
 * Chips are clicked and focused for real, and Back is the browser's own.
 */
const make = (initial?: string) => createCriteria()({
  status: { initial, label: (v) => `Status: ${v}` },
  category: { many: true, label: (_v, all) => `Category: ${all.join(' or ')}` },
  q: { label: (v) => `Text: ${v}` },
});
type Three = ReturnType<typeof make>;

describe('u-list-page criteria', () => {
  let page: UListPage;
  let criteria: Three;
  const region = () => page.renderRoot.querySelector<HTMLElement>('[part~="applied"]')!;
  const chips = () => [...region().querySelectorAll<HTMLElement>('u-chip')];
  const texts = () => chips().map((c) => c.textContent!.trim());
  const remove = (i: number) => chips()[i].shadowRoot!.querySelector<HTMLElement>('[part="remove"]')!;
  const settle = async () => { await page.updateComplete; await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); };

  beforeEach(async () => {
    Locale.set('en');
    criteria = make();
    page = document.createElement('u-list-page');
    page.criteria = criteria;
    document.body.append(page);
    await settle();
  });
  afterEach(() => page.remove());

  it('draws a chip per criterion in force, in their order, and takes no space without any', async () => {
    expect(region().hidden).toBe(true);
    criteria.toggle('category', 'A');
    criteria.toggle('category', 'B');
    await settle();
    expect(region().getBoundingClientRect().height).toBeGreaterThan(0);
    expect(texts()).toEqual(['Category: A or B']);
    expect(region().querySelector('u-button.clear')).toBeNull();
    criteria.set('status', 'open');
    await settle();
    expect(texts()).toEqual(['Status: open', 'Category: A or B']);
    criteria.clear();
    await settle();
    expect(region().hidden).toBe(true);
  });

  it('removing a chip clears its criterion and leaves the focus on the chip that took its place', async () => {
    criteria.assign({ status: 'open', category: ['A'], q: 'x' });
    await settle();
    await userEvent.click(remove(1));
    await settle();
    expect(criteria.active).toEqual(['status', 'q']);
    expect(texts()).toEqual(['Status: open', 'Text: x']);
    expect(chips()[1].matches(':focus-within')).toBe(true);
    await userEvent.keyboard('{Enter}');
    await settle();
    expect(criteria.active).toEqual(['status']);
    expect(chips()[0].matches(':focus-within')).toBe(true);
    criteria.set('category', ['B']);
    await settle();
    expect(texts()).toEqual(['Status: open', 'Category: B']);
  });

  it('a criterion the screen puts straight back keeps its chip', async () => {
    criteria.set('status', 'open');
    criteria.subscribe(() => { if (!criteria.get('status')) criteria.set('status', 'open'); });
    await settle();
    await userEvent.click(remove(0));
    await settle();
    expect(criteria.active).toEqual(['status']);
    expect(texts()).toEqual(['Status: open']);
  });

  it('«Clear all» clears them, in the language of the app', async () => {
    criteria.assign({ status: 'open', q: 'x' });
    Locale.set('ko');
    await settle();
    const button = region().querySelector<HTMLElement>('u-button.clear')!;
    expect(button.textContent!.trim()).toBe('모두 지우기');
    await userEvent.click(button);
    await settle();
    expect(criteria.active).toEqual([]);
  });

  it('what the screen puts in the slot is shown instead', async () => {
    criteria.set('status', 'open');
    const own = document.createElement('u-chip');
    own.slot = 'applied';
    own.textContent = 'Mine';
    page.append(own);
    await settle();
    expect(chips()).toHaveLength(0);
    expect(own.getBoundingClientRect().height).toBeGreaterThan(0);
    own.remove();
    await settle();
    expect(texts()).toEqual(['Status: open']);
  });

  it('other criteria take the place of the first ones, and a page that left does not listen', async () => {
    const other = make('closed');
    page.criteria = other;
    await settle();
    expect(texts()).toEqual(['Status: closed']);
    page.remove();
    other.set('q', 'later');
    document.body.append(page);
    await settle();
    expect(texts()).toEqual(['Status: closed', 'Text: later']);
  });
});

describe('bindCriteriaToLocation', () => {
  const start = location.href;
  let stop: (() => void) | undefined;
  const open = (query: string) => { const url = new URL(start); url.search = query; url.hash = ''; history.replaceState(null, '', url); };
  const bind = (criteria: Three, options?: CriteriaLocationOptions<'status' | 'category' | 'q'>) => { stop = bindCriteriaToLocation(criteria, options); return criteria; };
  const back = () => new Promise<void>((done) => { window.addEventListener('popstate', () => setTimeout(done), { once: true }); history.back(); });
  afterEach(() => { stop?.(); stop = undefined; history.replaceState(null, '', start); });

  it('reads the address, writes the changes, and leaves the rest of the address alone', () => {
    open('?keep=1&category=A&category=B%2C%20C');
    history.replaceState({ mine: 1 }, '', `${location.href}#part`);
    const criteria = bind(make());
    expect(criteria.getAll('category')).toEqual(['A', 'B, C']);
    criteria.toggle('category', 'A');
    criteria.set('q', 'bolt & nut');
    const now = new URLSearchParams(location.search);
    expect(now.get('keep')).toBe('1');
    expect(now.getAll('category')).toEqual(['B, C']);
    expect(now.get('q')).toBe('bolt & nut');
    expect(location.hash).toBe('#part');
    expect(history.state).toEqual({ mine: 1 });
    stop!();
    criteria.clear();
    expect(new URLSearchParams(location.search).get('q')).toBe('bolt & nut');
  });

  it('an initial value the reader cleared stays cleared after a reload', () => {
    open('');
    const criteria = bind(make('open'));
    expect(criteria.get('status')).toBe('open');
    expect(location.search).toBe('');
    criteria.clear('status');
    expect(location.search).toBe('?status=');
    stop!();
    expect(bind(make('open')).get('status')).toBe('');
  });

  it('with history: push, Back returns to the conditions before', async () => {
    open('');
    const criteria = bind(make('open'), { history: 'push' });
    criteria.set('status', 'closed');
    criteria.set('q', 'x');
    await back();
    expect(criteria.values).toEqual({ status: 'closed' });
    await back();
    expect(criteria.values).toEqual({ status: 'open' });
  });

  it('read() takes the address a router moved to on the same screen, and writes nothing back', () => {
    open('?keep=1&category=A&q=bolt');
    const criteria = make('open');
    const binding = bindCriteriaToLocation(criteria);
    stop = binding;
    history.pushState({ at: 7 }, '', '?keep=1&status=closed');
    expect(criteria.getAll('category')).toEqual(['A']);
    let changes = 0;
    criteria.subscribe(() => { changes++; });
    binding.read();
    expect(criteria.values).toEqual({ status: 'closed' });
    expect(changes).toBe(1);
    expect(location.search).toBe('?keep=1&status=closed');
    expect(history.state).toEqual({ at: 7 });
    history.pushState(null, '', '?keep=1');
    binding.read();
    expect(criteria.values).toEqual({ status: 'open' });
  });

  it('params renames one and keeps another out of the address', () => {
    open('?text=pump&status=closed');
    const criteria = bind(make(), { params: { q: 'text', status: null } });
    expect(criteria.values).toEqual({ q: 'pump' });
    criteria.assign({ q: 'valve', status: 'open' });
    expect(new URLSearchParams(location.search).get('text')).toBe('valve');
    expect(new URLSearchParams(location.search).get('status')).toBe('closed');
  });
});
