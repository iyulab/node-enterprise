import { html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import '@iyulab/components/button';
import '@iyulab/components/chip';
import { UElement } from '@iyulab/components/base';
import { messages } from '../helpers/messages.js';
import { bindSource, type ViewSource } from './bindSource.js';
import type { AppliedCriteria } from './criteria.js';
import { writable } from './viewProperty.js';
import { styles } from './UListPage.styles.js';
import { enumeratedValues } from "@iyulab/components/utilities/enumerated";
import { setCustomState } from "@iyulab/components/utilities/custom-state";

/** 목록이 지금 보이는 상태 — 호스트의 `status` 속성으로 반영된다. */
export type ListPageStatus = 'loading' | 'error' | 'empty' | 'ready';
/** 외형 — `plain`(기본: 영역이 간격만 두고 쌓인다) · `card`(툴바 · 뷰 · 페이저를 한 면에 — 테두리 하나, 영역 사이 선). */
export type ListPageAppearance = 'plain' | 'card';

/** 소스가 묶이는 영역 — 뷰와 페이저. 나머지 영역(머리 · 필터 · 툴바)은 소스를 받지 않는다. */
const BOUND_SLOTS = ['view', 'pager'] as const;
/** 뷰 어휘 경고를 이미 낸 요소 — 같은 요소에 두 번 말하지 않는다. */
const warnedVocabulary = new WeakSet<Element>();
/** 그려지지 않는 자식 경고를 이미 낸 요소. */
const warnedUnslotted = new WeakSet<Element>();
/** 모든 영역 — 채워지지 않은 영역은 상자째 빠진다. */
const SLOTS = ['header', 'filters', 'applied', 'toolbar', 'view', 'pager', 'loading', 'empty', 'error'] as const;
type SlotName = typeof SLOTS[number];

/**
 * 목록 화면의 골격 — 머리 · 필터 · 툴바 · 뷰 · 페이저 · 로딩/빈/오류 영역을 슬롯으로 두고, 프레임워크 중립 소스를 뷰와 페이저에
 * 묶는다(`bindSource`).
 *
 * 골격은 **표를 그리지 않는다.** 무엇을 그릴지는 `slot="view"` 에 놓인 요소가 정한다 — «뷰 어휘»(`data` · `loading` · `error` ·
 * `sortCriteria` · `page` · `pageSize` · `totalCount` 를 받고 `sort-change` · `page-change` 를 내는 것)를 말하는 요소면 무엇이든
 * (flex-table · u-rich-table · u-data-view). 페이저(`slot="pager"`, 예: `u-pagination`)도 같은 소스에 묶인다.
 *
 * - **뷰 전환**: 뷰 요소마다 `view-name` 을 주고 골격의 `view` 에 보일 이름을 준다 — 나머지 뷰에는 골격이 `hidden` 을 건다
 *   (뷰 요소의 `hidden` 은 골격이 소유한다). `view` 가 없으면 첫 뷰가 보인다. 숨은 뷰도 소스에 묶인 채라 전환이 즉시다.
 * - **검색**: 머리 · 필터 · 툴바 영역의 요소가 낸 `search {query}` 를 소스의 `setSearch` 로 돌린다. 검색 가능한 선택
 *   (`u-select searchable`)이 선택지를 거르며 내는 같은 이름의 이벤트는 목록 검색어가 아니다 — 필터에 그대로 둔다.
 * - **빈·오류**: 소스가 오류면 `slot="error"`, 결과가 비면 `slot="empty"` 를 뷰와 페이저 대신 보인다. 그 슬롯이 비어 있으면
 *   뷰가 자기 표시(두 표가 이미 그리는 오류·빈 문구)를 그대로 보인다.
 * - **첫 불러오기**: 아직 행이 없는 동안 `slot="loading"`(예: `u-skeleton` 줄)을 같은 규칙으로 보인다. 이미 행이 있으면 새로 고치는
 *   동안에도 뷰가 그대로다.
 * - **상태**: 호스트 `status` 속성(`loading` · `error` · `empty` · `ready`) — 소비자 CSS 와 시험이 읽는다.
 * - **적용된 조건**: `slot="applied"` 에 지금 걸린 조건(예: `u-chip removable`)을 둔다 — 필터 아래 한 줄로 감기고,
 *   마지막 칩이 빠지면 영역째 접힌다. 칩을 지웠을 때 조건을 푸는 것은 화면의 몫이다(칩의 `remove` 를 듣는다).
 *   `criteria`(`createCriteria`)를 주고 슬롯을 비워 두면 골격이 이 줄을 그린다 — 기준마다 지울 수 있는 칩, 둘부터는 «모두 지우기».
 * - **카드**: `appearance="card"` 면 툴바 · 뷰(또는 빈·오류) · 페이저가 한 면에 놓인다 — 테두리 하나, 영역 사이 선.
 *   뷰가 자기 테두리를 그리면(`flex-table` · `u-rich-table`) 면 안에서는 그 테두리를 걷는다.
 *
 * - **선택 상태**: 보이는 뷰가 `selection-change {selectedIds}` 로 하나라도 골랐다고 말하는 동안 `:state(selected)` 가 켜진다 —
 *   카드 툴바를 일괄 동작 막대로 칠하는 손잡이다(`u-list-page:state(selected)::part(toolbar)`). 숨은 뷰의 선택은 세지 않는다.
 *
 * 선택과 행 열기는 묶지 않는다 — 소스의 것이 아니라 화면의 것이라, 뷰에서 직접 듣는다(골격은 선택을 읽어 상태로만 낸다).
 * 레이아웃이 전혀 다르면 이 요소 없이 `bindSource` 만 쓴다.
 *
 * @slot header - 화면 머리(예: `u-page-header` — 그 `actions` 슬롯에 화면 고유 버튼)
 * @slot filters - 화면 고유 검색 조건 — `search {query}` 를 내면 소스 검색어가 된다
 * @slot applied - 지금 걸린 조건(칩) — 비면 `criteria` 의 칩 줄이 서고, 그것도 없으면 영역째 접힌다
 * @slot toolbar - 뷰 위의 동작 줄
 * @slot view - 뷰 요소(여럿이면 `view-name` 으로 고른다) — 뷰를 감싼 레이아웃도 된다(소스는 그 안의 첫 뷰에)
 * @slot pager - 페이저(예: `u-pagination`) — 소스에 묶인다
 * @slot loading - 처음 불러오는 동안(행이 아직 없음) 뷰 대신 보일 것
 * @slot empty - 결과가 없을 때 뷰 대신 보일 것
 * @slot error - 소스가 오류일 때 뷰 대신 보일 것
 *
 * @csspart region - 각 영역의 상자(영역 이름 part 와 함께 붙는다)
 * @csspart header
 * @csspart filters
 * @csspart applied
 * @csspart surface - 툴바 · 뷰 · 빈·오류 · 페이저를 담는 상자(`appearance="card"` 의 면 — `plain` 에서는 상자를 만들지 않는다)
 * @csspart toolbar
 * @csspart view
 * @csspart pager
 * @csspart status - 로딩·빈·오류 영역
 *
 * @cssprop --list-page-gap - 영역 사이 간격(기본 `var(--u-space-md)`)
 */
@customElement('u-list-page')
export class UListPage extends UElement {
  /** 목록 밖의 값은 어떤 규칙에도 안 걸려 조용히 기본 모양이 된다 — 개발 모드에서 한 번 알린다(`UElement.enumerated`). */
  static override enumerated = {
    ...super.enumerated,
    appearance: enumeratedValues<ListPageAppearance>()(['plain', 'card']),
    status: enumeratedValues<ListPageStatus>()(['loading', 'error', 'empty', 'ready']),
  };

  static styles = [super.styles, styles];

  /** 목록의 데이터 소스 — `createQuerySource`(조회 함수) · `createODataSource` · `createArraySource`(flex-table)의 모양(`ViewSource`). */
  @property({ attribute: false }) source?: ViewSource;

  /** 이름 있는 기준(`createCriteria`) — `applied` 슬롯이 비어 있으면 걸린 것을 지울 수 있는 칩으로 보인다. */
  @property({ attribute: false }) criteria?: AppliedCriteria;

  /** 보일 뷰의 `view-name`. 없으면 첫 뷰. */
  @property({ type: String, reflect: true }) view?: string;

  /** 외형 — `plain`(기본) · `card`(툴바 · 뷰 · 페이저를 한 면에). */
  @property({ type: String, reflect: true }) appearance: ListPageAppearance = 'plain';

  /** 목록 상태 — 소스에서 도출되며 속성으로 반영된다(읽기 전용으로 쓴다). */
  @property({ type: String, reflect: true }) status: ListPageStatus = 'ready';

  /** 채워진 영역. */
  @state() private filled = new Set<SlotName>();

  private bound = new Map<Element, () => void>();
  private unsubscribe?: () => void;
  private unwatchCriteria?: () => void;

  /** 뷰마다 마지막으로 말한 선택 수 — `selection-change {selectedIds}` 에서. 보이는 뷰의 것만 `:state(selected)` 를 켠다. */
  private selections = new WeakMap<Element, number>();
  /** 지금 보이는 뷰(`applyView`). */
  private activeView?: Element;

  /**
   * `:state(selected)` 을 싣는 자리 — 보이는 뷰에 선택이 있는 동안(`u-select:state(open)` 과 같은 관례).
   * ⚠생성자에서 한 번만 붙인다 — 같은 인스턴스에 두 번 부르면 `NotSupportedError` 다.
   */
  private readonly internals: ElementInternals | undefined =
    typeof this.attachInternals === 'function' ? this.attachInternals() : undefined;

  constructor() {
    super();
    this.addEventListener('search', this.onSearch);
    this.addEventListener('selection-change', this.onSelectionChange);
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.attachSource();
    this.watchCriteria();
    // 자식의 `slot` 변경도 본다 — `subtree` 가 없으면 관찰은 호스트 자신의 속성뿐이다. React 래퍼(@lit/react)는 `slot` 을
    // 요소 속성으로 레이아웃 효과에서 — 삽입 «뒤» 에 — 준다: 연결 순간에 재면 모든 자식이 «슬롯 없음» 이었다(참조 앱 실측 여덟 줄).
    this.childWatch.observe(this, { childList: true, attributes: true, subtree: true, attributeFilter: ['slot'] });
    // 같은 커밋의 레이아웃 효과가 끝난 뒤에 잰다.
    queueMicrotask(() => { if (this.isConnected) this.warnUnslotted(); });
  }

  disconnectedCallback(): void {
    this.childWatch.disconnect();
    this.detachSource();
    this.unwatchCriteria?.();
    super.disconnectedCallback();
  }

  /** 자식이 들어오거나 `slot` 이 바뀌면 — 골격이 그리지 않는 자식을 잰다. */
  private childWatch = new MutationObserver(() => this.warnUnslotted());

  /**
   * 골격은 이름 있는 영역만 그린다(기본 슬롯이 없다) — `slot` 이 없거나 모르는 이름인 자식은 화면에 나오지 않고 오류도 없다.
   * 골격 안에 슬롯 없이 둔 서랍 · 대화상자는 `open` 이 되어도 보이지 않는다. 요소마다 한 번 말한다.
   */
  private warnUnslotted() {
    for (const el of this.children) {
      const slot = el.getAttribute('slot');
      if ((slot !== null && (SLOTS as readonly string[]).includes(slot)) || warnedUnslotted.has(el)) continue;
      warnedUnslotted.add(el);
      console.warn(
        `[@iyulab/enterprise] u-list-page: <${el.localName}> ${slot === null ? 'has no slot' : `has slot="${slot}", which the page does not have`}, so it is never `
        + `rendered — give it one of ${SLOTS.map((n) => `"${n}"`).join(', ')}, or put it beside the u-list-page (a drawer or dialog can sit anywhere).`,
      );
    }
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('source') && this.isConnected) {
      this.detachSource();
      this.attachSource();
    }
    if (changed.has('criteria') && this.isConnected) this.watchCriteria();
  }

  protected updated(changed: PropertyValues<this>): void {
    if (changed.has('view')) this.applyView();
  }

  render() {
    const panel = this.panel();
    const region = (name: SlotName) => html`
      <div part="region ${name}" ?hidden=${!this.filled.has(name)}>
        <slot name=${name} @slotchange=${this.onSlotChange}></slot>
      </div>
    `;
    return html`
      ${region('header')}
      ${region('filters')}
      <div part="region applied" ?hidden=${!this.filled.has('applied') && !this.criteria?.active.length}>
        <slot name="applied" @slotchange=${this.onSlotChange}></slot>
        ${this.filled.has('applied') ? nothing : this.renderCriteria()}
      </div>
      <div part="surface">
        ${region('toolbar')}
        <div part="region view" ?hidden=${panel !== null || !this.filled.has('view')}>
          <slot name="view" @slotchange=${this.onSlotChange}></slot>
        </div>
        <div part="region status" ?hidden=${panel === null}>
          <slot name="loading" ?hidden=${panel !== 'loading'} @slotchange=${this.onSlotChange}></slot>
          <slot name="empty" ?hidden=${panel !== 'empty'} @slotchange=${this.onSlotChange}></slot>
          <slot name="error" ?hidden=${panel !== 'error'} @slotchange=${this.onSlotChange}></slot>
        </div>
        <div part="region pager" ?hidden=${panel !== null || !this.filled.has('pager')}>
          <slot name="pager" @slotchange=${this.onSlotChange}></slot>
        </div>
      </div>
    `;
  }

  /** 걸린 기준의 칩 줄 — 하나뿐이면 그 칩이 곧 «모두 지우기» 다. */
  private renderCriteria() {
    const { criteria } = this;
    const active = criteria?.active ?? [];
    if (!criteria || !active.length) return nothing;
    return html`
      ${repeat(active, (name) => name, (name) => html`
        <u-chip removable .value=${name} @remove=${this.onCriterionRemove}>${criteria.label(name)}</u-chip>
      `)}
      ${active.length > 1 ? html`
        <u-button class="clear" size="sm" appearance="plain" @click=${this.onCriteriaClear}>${messages.text('clearCriteria')}</u-button>
      ` : nothing}
    `;
  }

  /** 칩은 막지 않으면 스스로 빠진다 — 그리는 쪽은 우리라, 막고 기준을 푼다. 포커스는 그 자리에 온 칩(없으면 앞 칩)으로. */
  private onCriterionRemove = async (e: Event) => {
    e.preventDefault();
    const chip = e.currentTarget as HTMLElement & { value: string };
    const chips = () => [...this.renderRoot.querySelectorAll<HTMLElement>('u-chip')];
    const at = chips().indexOf(chip);
    const focused = chip.matches(':focus-within');
    this.criteria?.clear(chip.value);
    if (!focused) return;
    await this.updateComplete;
    const left = chips();
    (left[at] ?? left[at - 1])?.shadowRoot?.querySelector<HTMLElement>('[part="remove"]')?.focus();
  };

  private onCriteriaClear = () => this.criteria?.clear();

  private watchCriteria() {
    this.unwatchCriteria?.();
    this.unwatchCriteria = this.criteria?.subscribe(() => this.requestUpdate());
    this.requestUpdate();
  }

  /** 뷰 대신 보일 영역 — 그 상태이고 그 슬롯이 채워졌을 때만. */
  private panel(): 'loading' | 'empty' | 'error' | null {
    const { status } = this;
    return status !== 'ready' && this.filled.has(status) ? status : null;
  }

  private assigned(name: SlotName): Element[] {
    const slot = this.renderRoot.querySelector<HTMLSlotElement>(`slot[name="${name}"]`);
    return slot ? slot.assignedElements({ flatten: true }) : [];
  }

  private onSlotChange = () => {
    const filled = new Set<SlotName>();
    for (const name of SLOTS) if (this.assigned(name).length) filled.add(name);
    this.filled = filled;
    this.syncBindings();
    this.applyView();
  };

  /** 뷰 요소의 `hidden` — 보일 뷰 하나만 연다. */
  private applyView() {
    const views = this.assigned('view');
    const active = (this.view && views.find((v) => v.getAttribute('view-name') === this.view)) || views[0];
    for (const v of views) v.toggleAttribute('hidden', v !== active);
    this.activeView = active;
    this.applySelected();
  }

  /** 보이는 뷰의 선택 수 → `:state(selected)`. */
  private applySelected() {
    const count = this.activeView ? this.selections.get(this.activeView) ?? 0 : 0;
    setCustomState(this.internals, 'selected', count > 0);
  }

  /**
   * 뷰 영역의 요소가 낸 `selection-change {selectedIds}` → 그 뷰의 선택 수. 선택을 소스에 묶지 않는다 — 읽어서 상태로만 낸다.
   * 뷰 밖(머리 · 필터 · 툴바)에서 난 같은 이름의 이벤트는 목록의 선택이 아니다.
   * ⚠뷰 영역은 슬롯 배정이 아니라 자식의 `slot` 으로 가른다 — 골격이 처음 그려지기 전(슬롯이 아직 없을 때) 뷰가 알린 초기 선택도
   *   잃지 않는다. 직계 자식의 `slot="view"` 가 곧 그 슬롯의 배정이다.
   */
  private onSelectionChange = (e: Event) => {
    const ids = (e as CustomEvent<{ selectedIds?: unknown }>).detail?.selectedIds;
    if (!Array.isArray(ids)) return;
    const child = e.composedPath().find((n) => n instanceof Element && n.parentElement === this) as Element | undefined;
    if (!child || child.slot !== 'view') return;
    this.selections.set(child, ids.length);
    if (child === this.activeView) this.applySelected();
  };

  private attachSource() {
    const source = this.source;
    if (!source) return;
    this.unsubscribe = source.subscribe(() => this.readStatus());
    this.readStatus();
    this.syncBindings();
  }

  private detachSource() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const unbind of this.bound.values()) unbind();
    this.bound.clear();
  }

  /** 소스 상태 → `status`. 처음 불러오는 동안만 `loading` — 이미 행이 있으면 새로 고치는 동안에도 `ready` 다. */
  private readStatus() {
    const s = this.source?.getState();
    if (!s) return;
    this.status = s.error ? 'error'
      : s.loading && s.data.length === 0 ? 'loading'
      : !s.loading && s.data.length === 0 && s.totalCount === 0 ? 'empty'
      : 'ready';
  }

  /** 뷰·페이저 영역의 요소를 소스에 묶는다 — 새로 온 것은 묶고 떠난 것은 푼다. */
  private syncBindings() {
    const source = this.source;
    if (!source || !this.isConnected) return;
    const now = new Set(BOUND_SLOTS.flatMap((name) => this.assigned(name)));
    for (const [el, unbind] of this.bound) {
      if (!now.has(el)) { unbind(); this.bound.delete(el); }
    }
    for (const el of now) {
      if (this.bound.has(el)) continue;
      const target = this.bindTarget(el);
      if (target === undefined) {
        // 슬롯 요소나 그 안의 커스텀 요소가 아직 정의되지 않았다 — 정의된 뒤 다시 고른다(업그레이드 전에는 속성이 없다).
        this.bound.set(el, () => {});
        void Promise.all(this.undefinedTags(el).map((t) => customElements.whenDefined(t))).then(() => {
          if (!this.bound.has(el)) return;
          this.bound.delete(el);
          this.syncBindings();
        });
        continue;
      }
      this.bound.set(el, bindSource(source, target ?? el));
      if (target === null) this.warnVocabulary(el);
    }
  }

  /**
   * 소스를 꽂을 요소 — 슬롯 요소 자신이 뷰 어휘를 말하면 그것, 아니면 그 안(라이트 DOM)의 첫 뷰. 레이아웃이 뷰를 감싸고 슬롯에
   * 들어온 구성(`<u-master-detail-layout slot="view">` 안의 표 + `slot="detail"` 미리보기)에서 미리보기가 필터 줄이 아니라
   * 뷰의 높이부터 선다. 뷰는 쓸 수 있는 `data`, 페이저는 `page`.
   * @returns 찾은 요소 · `null`(없다 — 경고) · `undefined`(아직 정의되지 않은 커스텀 요소가 있어 판정하지 않는다)
   */
  private bindTarget(el: Element): Element | null | undefined {
    const key = el.getAttribute('slot') === 'pager' ? 'page' : 'data';
    if (writable(el, key)) return el;
    for (const d of el.querySelectorAll('*')) if (writable(d, key)) return d;
    return this.undefinedTags(el).length ? undefined : null;
  }

  /** 요소와 그 안에서 아직 정의되지 않은 커스텀 요소 이름. */
  private undefinedTags(el: Element): string[] {
    const tags = new Set<string>();
    for (const e of [el, ...el.querySelectorAll('*')]) {
      if (e.localName.includes('-') && !customElements.get(e.localName)) tags.add(e.localName);
    }
    return [...tags];
  }

  /**
   * 슬롯 요소에도 그 안에도 뷰 어휘가 없다 — 소스가 아무것도 쓰지 못해 표는 빈 채로, 페이저는 건수를 말한 채로 남는다. 오류가
   * 없어 아무도 모르므로 한 번 말한다.
   */
  private warnVocabulary(el: Element) {
    if (warnedVocabulary.has(el)) return;
    warnedVocabulary.add(el);
    const slot = el.getAttribute('slot');
    const key = slot === 'pager' ? 'page' : 'data';
    console.warn(
      `[@iyulab/enterprise] u-list-page: <${el.localName}> in slot="${slot}" has no writable \`${key}\`, and neither does anything inside it, `
      + `so the list source cannot reach it — put a ${slot === 'pager' ? 'pager' : 'table or u-data-view'} in the slot (a layout around it is fine).`,
    );
  }

  /**
   * 머리 · 필터 · 툴바에서 온 `search {query}` → 소스 검색어. 뷰·페이저의 것은 그 묶음이 이미 듣는다.
   * `u-select` 의 선택지 질의는 `query-change`(components 3.0) 라 여기까지 오지 않는다 — 종전의 이름 겹침 가드는 걷었다.
   */
  private onSearch = (e: Event) => {
    const source = this.source;
    const query = (e as CustomEvent<{ query?: unknown }>).detail?.query;
    if (!source || typeof query !== 'string') return;
    const path = e.composedPath();
    const at = path.findIndex((n) => n instanceof Element && n.parentElement === this);
    if (at < 0) return;
    const child = path[at] as Element;
    if (this.bound.has(child)) return;
    source.setSearch(query);
  };
}

declare global {
  interface HTMLElementTagNameMap {
    'u-list-page': UListPage;
  }
}
