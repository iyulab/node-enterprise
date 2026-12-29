# Binding a list: `bindSource`

```ts
import { bindSource, SourceBinding } from '@iyulab/enterprise';
```

A list screen is the same wiring whichever view shows it. `flex-table`, `u-rich-table`, `u-data-view` (cards) and
`u-pagination` take the same state properties and fire the same events, and the data sources of
`@iyulab/flex-table` (`createODataSource`, `createArraySource`) and `createQuerySource` of this package hold that state. `bindSource(source, element)` joins
the two:

| Direction | Name | Source side |
|---|---|---|
| writes | `data` · `totalCount` · `loading` · `error` · `sortCriteria` · `filters` · `page` · `pageSize` | `getState()` (`filters` only from a source that holds them) |
| writes | `dataMode = 'server'` (when the element has it) | the source runs the query; the view must not filter or page its one page again |
| listens | `sort-change { criteria }` | `setSort(criteria)` |
| listens | `page-change { page, pageSize? }` | `setPage(page)`, or `setPageSize(pageSize)` when the size changed (back to page 0) |
| listens | `search { query }` | `setSearch(query)` — a list search box: `u-input type="search"` fires this when a search is committed (Enter, clear, Escape; `@iyulab/components` 2.17) |
| listens | `filter-change { filters }` | `setFilters(filters)` — a table's column filters (`flex-table`, `u-rich-table` — the same filter models) become the query; a source without `setFilters` is left alone |

It writes only the properties the element has and can set (a card view has no sort; a pager has no `data`), and only
when the source value changed. It does not bind selection (`selection-change`) or opening a row (`row-activate`) —
those belong to the screen, so listen on the view directly.

```ts
import { createODataSource } from '@iyulab/flex-table/odata';

const orders = createODataSource<Order>('/api/orders', { pageSize: 20 });
const unbind = [table, pager, searchBox].map((el) => bindSource(orders, el));
table.addEventListener('row-activate', (e) => openOrder(e.detail.id));
// later: unbind.forEach((u) => u());
```

`bindSource` subscribes to the source, so an OData source starts loading when the first element is bound. The source
is known by its shape (`ViewSource`) — this package does not depend on `@iyulab/flex-table`.

## A list that is not OData: `createQuerySource`

```ts
import { createQuerySource } from '@iyulab/enterprise'; // also from '@iyulab/enterprise/list-page'
```

A source from one query function — REST, GraphQL, RPC. It holds the page, sort, search, filters, loading and error; you
turn the conditions into a request and the answer into `{ data, totalCount }`:

```ts
type Counts = { open: number; closed: number };

const orders = createQuerySource<Order, Counts>(async ({ page, pageSize, sortCriteria, search, signal }) => {
  const [sort] = sortCriteria;
  const query = new URLSearchParams({ page: `${page + 1}`, pageSize: `${pageSize}`, q: search });
  if (sort) query.set('sort', `${sort.key}:${sort.direction}`);
  const res = await fetch(`/api/orders?${query}`, { signal });
  if (!res.ok) throw new Error(`Could not read the orders (${res.status})`);
  const { items, total, counts } = await res.json();
  return { data: items, totalCount: total, extra: counts };
}, { pageSize: 20 });

document.querySelector('u-list-page')!.source = orders;
orders.refresh(); // after a save: the same conditions again
```

- `page` counts from **0** here and in the state; add 1 for an API that counts from 1.
- The last conditions win: a new request aborts the previous `signal`, and a late answer is dropped.
- A new sort, search, filter or page size goes back to the first page. If the page shown no longer exists, the last one is read.
- `extra` carries what comes with the rows (counts per status, totals) to `getState().extra`.
- What the function throws is `getState().error`, as it is.
- Requests go out only while something listens (a bound element, or your own `subscribe`), and calls in the same tick are
  one request. Conditions of the screen's own (a status tab, a category) are
  [named criteria](#named-criteria-createcriteria); for a value kept elsewhere, call `setPage(0)` and `refresh()`.
- **Export all**: `await orders.fetchAll({ maxRows, signal, onProgress, pageSize })` reads every row of the current search,
  sort, filters and criteria, page by page, without touching what the list shows. It asks for the page size of the list, at
  least 100, and goes on with smaller pages if the server gives fewer. More rows than `maxRows` (100,000) rejects with
  `RowLimitError` (`total`, `maxRows`, a `message` to show); nothing is cut silently. Hand the rows to the table:
  `table.exportToFile('xlsx', 'orders.xlsx', { rows })`.
- Options, read once: `pageSize` (20), `initialPage`, `initialSort`, `initialSearch`, `initialFilters`, and `criteria` (below).
- React: keep one source per screen — `const [orders] = useState(() => createQuerySource(load))` — and read it with
  `useSyncExternalStore(orders.subscribe, orders.getState)`.

## Named criteria: `createCriteria`

```ts
import { createCriteria, bindCriteriaToLocation } from '@iyulab/enterprise'; // also from '@iyulab/enterprise/list-page'
```

Status tabs, category bars, the chips of what is applied, the address and «without this one, 12 orders» all read and write
the same set of conditions. `createCriteria` holds that set by name:

```ts
const criteria = createCriteria<Order>()({
  status: { initial: 'open', label: (v) => `Status: ${v}`, test: (o, v) => o.status === v },
  category: { many: true, label: (_v, all) => `Category: ${all.join(' or ')}`, test: (o, _v, all) => all.includes(o.category) },
});
bindCriteriaToLocation(criteria);

const orders = createQuerySource<Order>(async ({ page, criteria, signal }) => { /* criteria.status, criteria.category */ }, { criteria });
listPage.source = orders;
listPage.criteria = criteria; // the chips of what is applied

criteria.set('status', 'closed');       // a tab
criteria.toggle('category', 'Repair');  // a bar
```

| Call | Does |
|---|---|
| `set(name, value)` · `assign({ … })` · `toggle(name, value)` · `clear(name?)` | change it — an empty value clears the criterion; `assign` changes several with one notice |
| `get(name)` · `getAll(name)` · `values` · `active` · `label(name)` | read it — `values` holds only what is applied and is a new object only after a change |
| `subscribe(listener)` | hear every change; returns the function that stops |
| `filter(rows)` · `passes(row)` | for a list whose rows are all in the browser: the rows that meet every criterion with a `test` |
| `filter(rows, 'category')` | the same with one criterion left out — take the counts of the category bars over this, so choosing one does not empty the others |
| `relax(rows)` | for an empty result: which single criterion to clear, and how many rows that gives (`{ name, label, count }`) |

- A value is a string, or several with `many: true`. Write a pair as one string (`2026-01-01/2026-02-01`).
- With a query source the criteria go to your function and a change goes back to the first page. Counts per value then come
  from the server (`extra`); `filter` and `relax` need the rows.
- `bindCriteriaToLocation(criteria, { params, history })` keeps them in the query string, so a reload, a shared link and
  Back open the same list. What the address says wins at the start. Several values repeat the name (`?category=A&category=B`),
  and an initial value the reader has cleared is written empty (`?status=`). `params` renames a criterion or leaves it out
  (`null`); `history: 'push'` makes each change a step for Back (default `replace`). It returns the function that stops it —
  call it when the screen goes away. When a router follows a link that carries criteria (`?status=late`) and the screen stays,
  the browser says nothing: call `read()` on what was returned, e.g. from the property the route hands its query to.

## The list skeleton: `u-list-page`

```ts
import '@iyulab/enterprise/list-page'; // registers <u-list-page>
```

A list screen as slots — header, filters, applied, toolbar, view, pager, loading, empty, error — with a source bound to the
view and the pager. The skeleton does not draw a table: whatever sits in `slot="view"` does, as long as it speaks the view
vocabulary above.

```html
<u-list-page view="table" appearance="card">
  <u-page-header slot="header" title="Orders"></u-page-header>
  <u-input slot="filters" type="search" label="Search orders"></u-input>
  <u-chip slot="applied" removable>Status: Open</u-chip>
  <flex-table slot="view" view-name="table"></flex-table>
  <u-data-view slot="view" view-name="card"></u-data-view>
  <u-pagination slot="pager"></u-pagination>
  <div slot="loading"><u-skeleton></u-skeleton><u-skeleton></u-skeleton><u-skeleton></u-skeleton></div>
  <u-empty-state slot="empty" title="No orders"></u-empty-state>
  <u-empty-state slot="error" variant="error" title="Could not load orders"></u-empty-state>
</u-list-page>
```

```ts
const page = document.querySelector('u-list-page')!;
page.source = createODataSource<Order>('/api/orders', { pageSize: 20 });
```

| Part of the screen | How |
|---|---|
| Binding | every element in `slot="view"` and `slot="pager"` is bound with `bindSource` — including views added later. The slotted element takes the source if it can — a view needs a writable `data`, a pager a writable `page` — otherwise the first element inside it that can (a layout around the table). When neither does, the skeleton logs one `[@iyulab/enterprise]` warning naming it |
| List with a side preview | put the layout in `slot="view"` — `<u-master-detail-layout slot="view">` with the table as its default content and the preview in `slot="detail"`. The skeleton binds the table inside, and the preview starts level with the table, below the filters and the toolbar. Fill the preview from the table's `selection-change` or `row-activate` — the skeleton does not wire selection to the preview |
| Table ↔ cards | give each view a `view-name` and set `view` on the skeleton; the others get `hidden` (the skeleton owns `hidden` on its views). Without `view` the first view shows. Hidden views stay bound, so switching is instant |
| Search | a `search { query }` from the header, filters or toolbar becomes `setSearch(query)`. A searchable `u-select` fires `query-change` (components 3.0) while it narrows its own options — a different name, so it is not a list search and a searchable select can sit in `filters` |
| First load | `slot="loading"` replaces the view and the pager while `status` is `loading` — the first load, or a new search from an empty list. Rows of `u-skeleton` keep the height steady. While rows are shown, reading again leaves them in place. Leave the slot out and the view shows its own message |
| Empty and error | `slot="error"` replaces the view and the pager while the source has an error; `slot="empty"` while the result is empty. Leave a slot out and the view shows its own message (both tables draw one) |
| Status | the `status` attribute is `loading` (first load, no rows yet), `error`, `empty` or `ready` — for CSS and tests |
| Selected | `:state(selected)` is set while the visible view reports a selection (`selection-change` with a non-empty `selectedIds`) — style the card toolbar as a bulk-action bar with `u-list-page:state(selected)::part(toolbar)`. A hidden view's selection does not count; the skeleton only reads the selection, it does not bind it. Engines without `:state()` ignore the rule |
| Applied conditions | `slot="applied"` holds the conditions in force — `u-chip removable` per condition — in a wrapping row under the filters, more tightly spaced than the filters. When the last chip goes the row folds and leaves no gap. Removing the condition when its chip is removed is the screen's job (listen to the chip's `remove`). With `criteria` set and the slot empty, the skeleton draws the row itself: a removable chip per [criterion](#named-criteria-createcriteria) in force, and «Clear all» from two on |
| One surface | `appearance="card"` puts the toolbar, the view (or the loading / empty / error panel) and the pager on one surface: one border, lines between the regions instead of gaps, the pager padded. The toolbar runs edge to edge — an action row (`u-action-bar`) or a toolbar pattern brings its own padding and its selected tint. A view that draws its own frame (`flex-table`, `u-rich-table`) loses it inside the surface. The header, filters and applied conditions stay outside. Default `plain` |
| Spacing | `--list-page-gap` (default `var(--u-space-md)`) — between the regions, and between the elements of the `filters` region, which sit in a row that wraps when narrow, aligned at the bottom so a labelled field and an unlabelled button share a line. `toolbar` gives its element the full width — an action row (`u-action-bar`) goes there. Regions with nothing in them take no space. Parts: `region` plus `header`, `filters`, `applied`, `toolbar`, `view`, `pager`, `status`, and `surface` (the box around toolbar · view · status · pager — it is a box only with `appearance="card"`) |

Selection and opening a row stay on the view (`selection-change`, `row-activate`) — the skeleton reads the selection
only for `:state(selected)` and fires no events of its own. For a layout the slots do not fit, use `bindSource` alone.

React: `ListPage` from `@iyulab/enterprise/react` (a thin wrapper — `@lit/react` is an optional peer):

```tsx
<ListPage source={orders} view={view}>
  <flex-table slot="view" view-name="table" />
  <u-pagination slot="pager" />
</ListPage>
```

## Lit

`SourceBinding` binds the elements a host renders, rebinds when they change and unbinds when the host disconnects:

```ts
class OrdersPage extends LitElement {
  private orders = createODataSource<Order>('/api/orders', { pageSize: 20 });
  private binding = new SourceBinding(this, this.orders,
    () => this.renderRoot.querySelectorAll('flex-table, u-pagination'));

  render() {
    return html`<flex-table .columns=${columns}></flex-table><u-pagination></u-pagination>`;
  }
}
```

With an `ODataService`, give the source the service's base URL and session policy — `svc.sourceDefaults` is
`{ baseUrl, onUnauthorized }`, so an expired session goes to sign-in from the list as it does from a write:

```ts
const orders = createODataSource<Order>('/$data/Orders', { ...svc.sourceDefaults, pageSize: 20 });
```

## React

With `ListPage`, the source comes from the hook — options stay props (a changed `fixedFilter` goes back to page 0), and the
screen reads the state from the same result:

```tsx
const orders = useODataSource<Order>('/api/orders', {
  ...svc.sourceDefaults, // the service's base URL and 401 policy
  pageSize: 20,
  fixedFilter: status ? { Status: status } : undefined,
});

<ListPage source={orders.source} view={view}>
  <PageHeader slot="header" title="Orders" subtitle={`${orders.totalCount} orders`} />
  <URichTableReact slot="view" view-name="table" columns={columns} hidePagination />
  <UPagination slot="pager" />
</ListPage>
```

Leave `data` off the views: the skeleton binds them, and the wrappers pass on only the props given (`@iyulab/data-components` 0.47).

Without the skeleton, bind in an effect against the element refs:

```tsx
useEffect(() => {
  const offs = [tableRef.current, pagerRef.current].filter(Boolean).map((el) => bindSource(orders, el!));
  return () => offs.forEach((off) => off());
}, [orders]);
```

## Export the whole result

The bound table holds one page. To export what the list shows, read the source's whole result and hand it to the
table (`@iyulab/flex-table` 0.60):

```ts
await table.exportToFile('xlsx', 'orders.xlsx', { rows: await orders.fetchAll() });
```
