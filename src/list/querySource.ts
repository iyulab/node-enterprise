import type { CriterionValue } from './criteria.js';
import type { ViewFetchAllOptions, ViewFilters, ViewSortCriterion, ViewSource, ViewSourceState } from './bindSource.js';
import { messages } from '../helpers/messages.js';

/** 조회 함수가 받는 조건 — 지금 화면이 보여 달라는 한 쪽. */
export interface ViewQuery {
  /** 0부터 센다 — 1부터 세는 API 에는 `page + 1` 로 보낸다. */
  page: number;
  pageSize: number;
  sortCriteria: ViewSortCriterion[];
  search: string;
  filters: ViewFilters;
  /** 걸린 기준 — `criteria` 설정을 준 소스에서만 차고, 아니면 빈 객체다. */
  criteria: Readonly<Partial<Record<string, CriterionValue>>>;
  /** 조건이 바뀌었거나 화면이 떠나 이 요청이 쓸모없어지면 끊긴다 — `fetch` 에 그대로 넘긴다. */
  signal: AbortSignal;
}

/** 조회 함수의 답 — 한 쪽의 행과 조건에 맞는 전체 건수. */
export interface ViewQueryResult<T, X = unknown> {
  data: T[];
  totalCount: number;
  /** 응답에 딸려 온 값(상태별 건수 · 합계) — 소스 상태의 `extra` 가 된다. */
  extra?: X;
}

/** `createQuerySource` 의 설정 — 만들 때만 읽는다. */
export interface QuerySourceOptions {
  /** 한 쪽의 행 수. 기본 20. */
  pageSize?: number;
  /** 처음 보일 쪽(0부터). 기본 0. */
  initialPage?: number;
  initialSort?: ViewSortCriterion[];
  initialSearch?: string;
  initialFilters?: ViewFilters;
  /** 이름 있는 기준(`createCriteria`) — 바뀌면 첫 쪽부터 다시 읽고, 조회 함수가 `criteria` 로 받는다. */
  criteria?: {
    readonly values: Readonly<Partial<Record<string, CriterionValue>>>;
    subscribe(listener: () => void): () => void;
  };
}

/** 조회 소스의 상태 — 바뀔 때마다 새 객체다. */
export interface QuerySourceState<T, X = unknown> extends ViewSourceState<T> {
  /** 조회 중이거나 아직 한 번도 답을 받지 않았으면 참 — 그래서 `!loading && totalCount === 0` 이 곧 «결과 없음» 이다. */
  loading: boolean;
  /** 마지막 요청의 실패 — 조회 함수가 던진 `Error` 그대로(상태 코드 등을 읽을 수 있다), 없으면 `null`. */
  error: { message: string } | null;
  filters: ViewFilters;
  /** 마지막으로 성공한 응답의 `extra`. */
  extra?: X;
}

/** 조회 소스 `fetchAll` 의 설정. */
export interface QueryFetchAllOptions extends ViewFetchAllOptions {
  /** 한 번에 청할 행 수. 기본은 화면의 쪽 크기, 적어도 100. 서버가 이보다 적게 주면 준 만큼을 쪽 크기로 이어 읽는다. */
  pageSize?: number;
}

/** 조건에 맞는 행이 `fetchAll` 의 상한을 넘었다 — 잘라서 주지 않고 거절한 것이다. `message` 는 화면에 그대로 그릴 문장이다. */
export class RowLimitError extends Error {
  /** 조건에 맞는 전체 건수. */
  readonly total: number;
  readonly maxRows: number;
  constructor(maxRows: number, total: number) {
    super(messages.text('tooManyRows', { maxRows }));
    this.name = 'RowLimitError';
    this.total = total;
    this.maxRows = maxRows;
  }
}

/** 조회 함수로 만든 소스. */
export interface QuerySource<T, X = unknown> extends ViewSource<T> {
  getState(): QuerySourceState<T, X>;
  setFilters(filters: ViewFilters): void;
  /** 같은 조건으로 다시 읽는다 — 저장 · 삭제 뒤. */
  refresh(): void;
  /**
   * 지금 조건(검색 · 정렬 · 필터 · 기준)의 결과 전체를 첫 쪽부터 이어 읽는다 — 목록이 보여 주는 것을 전부 내보낼 때.
   * 화면의 상태는 건드리지 않고, 듣는 이가 없어도 읽는다. 조회 함수의 실패는 그대로, 상한을 넘으면 `RowLimitError` 로 거절한다.
   */
  fetchAll(options?: QueryFetchAllOptions): Promise<T[]>;
}

/**
 * 조회 함수 하나로 목록 소스를 만든다 — REST · GraphQL · RPC 처럼 OData 가 아닌 목록. `u-list-page` 의 `source` 나 `bindSource` 에 준다.
 *
 * 쪽 · 정렬 · 검색 · 필터 · 불러오는 중 · 오류를 들고, 조건이 바뀌면 `load` 를 부른다:
 * - 요청은 **구독자가 있을 때만** 나간다(첫 구독이 시작하고, 마지막 해지가 진행 중 요청을 끊는다). 같은 틱의 조작은 한 요청이다.
 * - 새 요청은 앞 요청의 `signal` 을 끊고, 신호를 무시한 늦은 응답도 버린다 — 늘 마지막 조건의 결과가 남는다.
 * - 정렬 · 검색 · 필터 · 쪽 크기가 바뀌면 첫 쪽으로 간다. 건수가 줄어 지금 쪽이 없어졌으면 마지막 쪽을 다시 읽는다.
 *
 * ```ts
 * const orders = createQuerySource<Order>(async ({ page, pageSize, search, sortCriteria: [sort], signal }) => {
 *   const query = new URLSearchParams({ page: `${page + 1}`, size: `${pageSize}`, q: search, sort: sort ? `${sort.key}:${sort.direction}` : '' });
 *   const res = await fetch(`/api/orders?${query}`, { signal });
 *   if (!res.ok) throw new Error(`Orders could not be read (${res.status})`);
 *   const { items, total } = await res.json();
 *   return { data: items, totalCount: total };
 * });
 * ```
 */
export function createQuerySource<T = Record<string, unknown>, X = unknown>(
  load: (query: ViewQuery) => Promise<ViewQueryResult<T, X>>,
  options: QuerySourceOptions = {},
): QuerySource<T, X> {
  let state: QuerySourceState<T, X> = {
    data: [], totalCount: 0, loading: true, error: null,
    page: options.initialPage ?? 0, pageSize: options.pageSize ?? 20,
    sortCriteria: options.initialSort ?? [], search: options.initialSearch ?? '', filters: options.initialFilters ?? {},
  };
  const listeners = new Set<() => void>();
  let controller: AbortController | null = null;
  let scheduled = false;
  /** 마지막으로 요청한 조건 — 같으면 다시 내지 않는다(`refresh` 와 마지막 해지가 지운다). */
  let lastRequest: string | null = null;
  const { criteria } = options;
  /** 마지막으로 본 기준 — `values` 는 바뀔 때만 새 객체다. */
  let seenCriteria = criteria?.values;
  let unwatchCriteria: (() => void) | undefined;

  /** 기준이 바뀌었으면 첫 쪽부터 — 아무도 듣지 않는 동안 바뀐 것은 다시 들을 때 안다. */
  function readCriteria() {
    if (criteria?.values === seenCriteria) return;
    seenCriteria = criteria?.values;
    set({ page: 0 });
    schedule();
  }

  function set(patch: Partial<QuerySourceState<T, X>>) {
    const keys = Object.keys(patch) as (keyof QuerySourceState<T, X>)[];
    if (keys.every((k) => patch[k] === state[k])) return;
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (listeners.size === 0) return;
      const { page, pageSize, sortCriteria, search, filters } = state;
      const applied = criteria?.values ?? {};
      const request = JSON.stringify([page, pageSize, sortCriteria, search, filters, applied]);
      if (request === lastRequest) return;
      lastRequest = request;
      void run({ page, pageSize, sortCriteria, search, filters, criteria: applied });
    });
  }

  async function run(query: Omit<ViewQuery, 'signal'>) {
    controller?.abort();
    const { signal } = (controller = new AbortController());
    set({ loading: true, error: null });
    try {
      const { data, totalCount, extra } = await load({ ...query, signal });
      if (signal.aborted) return;
      // 결과는 우리 요청 없이도 준다(다른 사람이 지웠다) — 없는 쪽에 머물면 «행 0 · 건수는 있음» 이 된다. 낮추기만 하므로 돌지 않는다.
      const lastPage = Math.max(0, Math.ceil(totalCount / query.pageSize) - 1);
      if (query.page > lastPage) {
        set({ totalCount, extra, page: lastPage });
        schedule();
      } else {
        set({ data, totalCount, extra, loading: false });
      }
    } catch (err) {
      if (signal.aborted) return;
      set({ data: [], totalCount: 0, loading: false, error: err instanceof Error ? err : { message: String(err) } });
    }
  }

  /** 조건을 바꾸고 첫 쪽으로 — 값이 같으면 아무 일도 없다. */
  function change(patch: Partial<Pick<QuerySourceState<T, X>, 'pageSize' | 'sortCriteria' | 'search' | 'filters'>>) {
    const keys = Object.keys(patch) as (keyof typeof patch)[];
    if (keys.every((k) => JSON.stringify(patch[k]) === JSON.stringify(state[k]))) return;
    set({ ...patch, page: 0 });
    schedule();
  }

  async function fetchAll({ maxRows = 100_000, signal = new AbortController().signal, onProgress, pageSize }: QueryFetchAllOptions = {}): Promise<T[]> {
    // 읽는 동안 화면의 조건이 바뀌어도 부른 때의 조건으로 끝까지 간다.
    const { sortCriteria, search, filters } = state;
    const conditions = { sortCriteria, search, filters, criteria: criteria?.values ?? {} };
    let size = pageSize ?? Math.max(state.pageSize, 100);
    const rows: T[] = [];
    for (let page = 0; ; page++) {
      signal.throwIfAborted();
      const { data, totalCount } = await load({ page, pageSize: size, ...conditions, signal });
      signal.throwIfAborted();
      for (const row of data) rows.push(row);
      if (Math.max(totalCount, rows.length) > maxRows) throw new RowLimitError(maxRows, Math.max(totalCount, rows.length));
      onProgress?.(rows.length, totalCount);
      if (rows.length >= totalCount) return rows;
      // 더 있다는데 오지 않는다 — 모자란 채로 주면 내보낸 파일이 조용히 짧아진다.
      if (data.length === 0) throw new Error(messages.text('incompleteRows', { loaded: rows.length, total: totalCount }));
      // 서버가 한 쪽의 크기를 제한하면 둘째 쪽의 자리는 준 만큼에서 시작한다.
      if (page === 0 && data.length < size) size = data.length;
    }
  }

  return {
    getState: () => state,
    fetchAll,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        unwatchCriteria = criteria?.subscribe(readCriteria);
        readCriteria();
        schedule();
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        unwatchCriteria?.();
        controller?.abort();
        controller = null;
        lastRequest = null;
      };
    },
    setPage(page) {
      set({ page });
      schedule();
    },
    setPageSize: (pageSize) => change({ pageSize }),
    setSort: (sortCriteria) => change({ sortCriteria }),
    setSearch: (search) => change({ search }),
    setFilters: (filters) => change({ filters }),
    refresh() {
      lastRequest = null;
      schedule();
    },
  };
}
