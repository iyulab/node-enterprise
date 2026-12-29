/**
 * `createCriteria` — 목록에 «지금 걸린 기준» 을 이름으로 들고 있는 한 곳.
 *
 * 상태 탭 · 분류 막대 · 걸린 조각 · 주소 · «이 하나를 풀면 N건» 은 전부 같은 기준 집합을 읽고 쓴다. 그 집합이 없으면 화면마다
 * 거르는 함수와 주소 문자열을 손으로 짓는다. 여기서는 값과 뜻(`test` · `label`)만 갖고, 무엇을 그릴지는 모른다.
 *
 * - 값은 글자(`string`)이거나 여럿(`string[]` — `many: true`)이다. 빈 값은 «걸리지 않음» 이다. 범위처럼 짝인 값은 한 글자열로 적는다
 *   (`2026-01-01/2026-02-01`) — 주소에 그대로 선다.
 * - 가진 행을 직접 거르는 목록은 `test` 를 주고 `filter` · `passes` · `relax` 를 쓴다. 서버가 거르는 목록은 `createQuerySource` 의
 *   `criteria` 로 주면 조회 함수가 `criteria` 를 받고, 바뀔 때마다 첫 쪽부터 다시 읽는다.
 */

/** 기준의 값 — 하나 또는 여럿. */
export type CriterionValue = string | string[];

/** 기준 하나의 뜻. */
export interface CriterionSpec<T = unknown> {
  /** 값이 여럿인가 — 그러면 값은 `string[]` 이고 `toggle` 이 하나씩 넣고 뺀다. */
  many?: boolean;
  /** 처음 값 — 주소에 이 이름이 있으면 `bindCriteriaToLocation` 이 덮는다. */
  initial?: CriterionValue;
  /** 이 행이 이 기준에 맞는가 — 걸려 있을 때만 부른다. 없으면 `filter` 는 이 기준을 건너뛴다(서버가 거른다). `many` 면 `values` 를 본다. */
  test?(row: T, value: string, values: string[]): boolean;
  /** 걸린 기준을 사람에게 말하는 글 — `Category: Contract or Permit`. 없으면 값을 그대로 쓴다. */
  label?(value: string, values: string[]): string;
}

/** 이름 있는 기준의 집합. */
export interface Criteria<T = unknown, K extends string = string> {
  /** 정한 이름들 — 정한 차례 그대로. */
  readonly names: readonly K[];
  /** 지금 걸린 이름들 — 정한 차례 그대로. */
  readonly active: K[];
  /** 걸린 기준과 값 — 질의에 그대로 싣는다. 걸리지 않은 이름은 없다. 바뀔 때만 새 객체다. */
  readonly values: Readonly<Partial<Record<K, CriterionValue>>>;
  /** 처음 값 — 없는 이름은 처음에 걸리지 않은 것이다. */
  readonly initial: Readonly<Partial<Record<K, CriterionValue>>>;
  /** 값 하나 — 걸리지 않았으면 빈 글자. `many` 면 쉼표로 이은 글자. */
  get(name: K): string;
  /** 값 전부 — 걸리지 않았으면 빈 배열. */
  getAll(name: K): string[];
  /** 값을 건다 — 빈 글자 · 빈 배열이면 푼다. */
  set(name: K, value: CriterionValue): void;
  /** 여러 기준을 한 번에 — 알림도 한 번이다. 적지 않은 이름은 그대로다. */
  assign(values: Partial<Record<K, CriterionValue>>): void;
  /** 여럿인 기준에 값 하나를 넣거나 뺀다. 하나인 기준이면 같은 값을 다시 주었을 때 푼다. */
  toggle(name: K, value: string): void;
  /** 기준 하나를, 이름을 주지 않으면 전부 푼다. */
  clear(name?: K): void;
  /** 걸린 기준을 말하는 글. */
  label(name: K): string;
  /** 이 행이 걸린 기준에 전부 맞는가. `without` 은 세지 않을 기준 — 자기 기준을 뺀 건수를 셀 때. */
  passes(row: T, without?: K | readonly K[]): boolean;
  /** 맞는 행들. */
  filter<R extends T>(rows: readonly R[], without?: K | readonly K[]): R[];
  /** 결과가 비었을 때의 길 — 기준 하나만 풀면 몇 건이 되는가. 0건인 것은 뺀다. */
  relax(rows: readonly T[]): { name: K; label: string; count: number }[];
  /** 바뀔 때마다 부른다. 돌려주는 함수가 그만둔다. */
  subscribe(listener: () => void): () => void;
}

/**
 * 이름 있는 기준의 집합을 만든다.
 *
 * ```ts
 * const criteria = createCriteria<Order>()({
 *   q: { test: (o, q) => o.title.includes(q), label: (q) => `Text: “${q}”` },
 *   category: { many: true, test: (o, _v, all) => all.includes(o.category), label: (_v, all) => `Category: ${all.join(' or ')}` },
 * });
 * criteria.toggle('category', 'Contract');
 * criteria.filter(orders);               // the list
 * criteria.filter(orders, 'category');   // what the category counts are taken over
 * ```
 */
export function createCriteria<T = Record<string, unknown>>() {
  return <K extends string>(specs: Record<K, CriterionSpec<T>>): Criteria<T, K> => {
    const names = Object.keys(specs) as K[];
    const listeners = new Set<() => void>();
    let values: Partial<Record<K, CriterionValue>> = {};

    const known = (name: K) => {
      if (!Object.hasOwn(specs, name)) throw new Error(`[@iyulab/enterprise] createCriteria: "${name}" is not one of its names (${names.join(', ')}).`);
    };
    const list = (value: CriterionValue | undefined): string[] => (value === undefined || value === '' ? [] : Array.isArray(value) ? value : [value]);
    /** 값을 그 기준의 모양으로 — 빈 것과 겹친 것은 버린다. */
    const shape = (name: K, value: CriterionValue | undefined): CriterionValue | undefined => {
      const all = [...new Set(list(value).filter((v) => v !== ''))];
      if (!all.length) return undefined;
      return specs[name].many ? all : all[0];
    };

    function assign(patch: Partial<Record<K, CriterionValue>>) {
      const next: Partial<Record<K, CriterionValue>> = {};
      for (const name of Object.keys(patch) as K[]) known(name);
      for (const name of names) {
        const value = Object.hasOwn(patch, name) ? shape(name, patch[name]) : values[name];
        if (value !== undefined) next[name] = value;
      }
      if (JSON.stringify(next) === JSON.stringify(values)) return;
      values = next;
      for (const listener of [...listeners]) listener();
    }
    const getAll = (name: K) => { known(name); return [...list(values[name])]; };
    const get = (name: K) => getAll(name).join(',');

    const passes = (row: T, without?: K | readonly K[]) => names.every((name) => {
      const all = list(values[name]);
      if (!all.length || without === name || (Array.isArray(without) && without.includes(name))) return true;
      return specs[name].test?.(row, all.join(','), all) ?? true;
    });
    const label = (name: K) => { const all = getAll(name); return specs[name].label?.(all.join(','), all) ?? all.join(', '); };

    assign(Object.fromEntries(names.map((n) => [n, specs[n].initial ?? ''])) as Partial<Record<K, CriterionValue>>);
    const criteria: Criteria<T, K> = {
      names,
      initial: values,
      get active() { return names.filter((name) => values[name] !== undefined); },
      get values() { return values; },
      get, getAll, assign, label, passes,
      set: (name, value) => assign({ [name]: value } as Partial<Record<K, CriterionValue>>),
      toggle(name, value) {
        const now = getAll(name);
        const has = now.includes(value);
        criteria.set(name, has ? now.filter((v) => v !== value) : specs[name].many ? [...now, value] : value);
      },
      clear(name) {
        if (name !== undefined) return criteria.set(name, '');
        assign(Object.fromEntries(names.map((n) => [n, ''])) as Partial<Record<K, CriterionValue>>);
      },
      filter: (rows, without) => rows.filter((row) => passes(row, without)),
      relax: (rows) => criteria.active
        .map((name) => ({ name, label: label(name), count: rows.reduce((n, row) => n + Number(passes(row, name)), 0) }))
        .filter((way) => way.count > 0),
      subscribe(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
    return criteria;
  };
}

/** 걸린 기준을 보이고 푸는 데 드는 만큼 — `u-list-page` 의 `criteria`. `createCriteria` 의 결과가 이 모양이다. */
export interface AppliedCriteria {
  readonly active: readonly string[];
  label(name: string): string;
  clear(name?: string): void;
  subscribe(listener: () => void): () => void;
}

/** `bindCriteriaToLocation` 의 설정. */
export interface CriteriaLocationOptions<K extends string = string> {
  /** 기준 이름 → 주소의 이름. 적지 않은 것은 이름 그대로다. `null` 이면 주소에 두지 않는다. */
  params?: Partial<Record<K, string | null>>;
  /** 바뀐 기준을 주소에 적는 법. `replace`(기본 — 뒤로 가기가 조각마다 서지 않는다) · `push`. */
  history?: 'replace' | 'push';
}

/** 주소와의 묶음 — 부르면 푼다. */
export interface CriteriaLocationBinding {
  (): void;
  /**
   * 주소를 다시 읽는다 — 주소에 있는 기준은 그 값으로, 없는 것은 처음 값으로. 라우터가 링크를 따라 같은 화면의 다른 주소로
   * 갔을 때 부른다: 브라우저는 뒤로 · 앞으로만 알리고 `pushState` 는 알리지 않는다.
   */
  read(): void;
}

/**
 * 기준을 주소의 질의 문자열에 묶는다 — 새로 고침 · 공유한 주소 · 뒤로 가기가 같은 목록을 연다. 묶는 순간 주소에 있는 이름은 주소가
 * 이기고, 그 뒤로는 기준이 바뀌면 주소를, 뒤로 · 앞으로 가면 기준을 고친다. 주소의 다른 이름과 `#` 은 남는다.
 *
 * - 여럿인 기준은 같은 이름을 되풀이해 적는다(`?category=A&category=B`) — 값에 쉼표가 들어도 안전하다.
 * - 처음 값 그대로인 기준은 적지 않고, 처음 값이 있는데 푼 기준은 빈 값으로 적는다(`?status=`) — 적지 않으면 새로 고칠 때
 *   처음 값이 되살아난다.
 *
 * - 화면이 그대로인 채 라우터가 주소를 바꾸면(기준이 든 링크 — `<a href="?status=late">`) 돌려받은 것의 `read()` 를 부른다.
 *
 * @returns 묶음을 푸는 함수 — `read()` 는 주소를 다시 읽는다
 */
export function bindCriteriaToLocation<T, K extends string>(criteria: Criteria<T, K>, options: CriteriaLocationOptions<K> = {}): CriteriaLocationBinding {
  const param = (name: K): string | null => {
    const as = options.params?.[name];
    return as === undefined ? name : as;
  };
  const bound = criteria.names.filter((name) => param(name) !== null);
  const same = (a: CriterionValue | undefined, b: CriterionValue | undefined) => JSON.stringify(a) === JSON.stringify(b);
  let reading = false;
  /** 주소 → 기준. 주소에 없는 이름은 `absent` 가 정한다: 그대로 두거나(묶을 때) 처음 값으로(뒤로 · 앞으로). */
  const fromLocation = (absent: 'keep' | 'initial') => {
    const query = new URLSearchParams(location.search);
    const next: Partial<Record<K, CriterionValue>> = {};
    for (const name of bound) {
      if (query.has(param(name)!)) next[name] = query.getAll(param(name)!);
      else if (absent === 'initial') next[name] = criteria.initial[name] ?? '';
    }
    reading = true;
    try { criteria.assign(next); } finally { reading = false; }
  };
  const toLocation = () => {
    if (reading) return;
    const url = new URL(location.href);
    for (const name of bound) {
      const as = param(name)!;
      url.searchParams.delete(as);
      if (same(criteria.values[name], criteria.initial[name])) continue;
      const all = criteria.getAll(name);
      for (const value of all.length ? all : ['']) url.searchParams.append(as, value);
    }
    if (url.href === location.href) return;
    history[options.history === 'push' ? 'pushState' : 'replaceState'](history.state, '', url);
  };
  const onPopState = () => fromLocation('initial');

  fromLocation('keep');
  const unsubscribe = criteria.subscribe(toLocation);
  window.addEventListener('popstate', onPopState);
  return Object.assign(() => {
    unsubscribe();
    window.removeEventListener('popstate', onPopState);
  }, { read: onPopState });
}
