import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import '../../src/list-page';
import type { UListPage } from '../../src/list/UListPage';

/**
 * Chromium 90–124 의 `CustomStateSet` 은 `--` 로 시작하지 않는 이름을 `SyntaxError` 로 거부한다. 그런 엔진을 이 창에서
 * 흉내 낸다 — `add`/`delete` 가 접두 없는 이름에 던지게 고친다(지금 Chromium 은 접두 있는 이름도 같은 집합에 담으므로
 * «`--이름` 이 섰는가» 를 `:state(--이름)` 으로 읽는다). `u-list-page` 가 `selected` 를 싣고 끌 때 던지던 예외를 지킨다.
 */
class SelectView extends HTMLElement {
  select(ids: string[]) {
    this.dispatchEvent(new CustomEvent('selection-change', {
      detail: { selectedIds: ids, selectedRows: ids.map((id) => ({ id })) }, bubbles: true, composed: true,
    }));
  }
}
if (!customElements.get('select-view-prefix')) customElements.define('select-view-prefix', SelectView);

describe('u-list-page `selected` on an engine that only takes `--`-prefixed names (Chromium 90–124)', () => {
  const originalAdd = CustomStateSet.prototype.add;
  const originalDelete = CustomStateSet.prototype.delete;
  let errors: unknown[] = [];
  const onError = (e: ErrorEvent) => { errors.push(e.error ?? e.message); e.preventDefault(); };

  function reject(name: unknown): void {
    if (typeof name === 'string' && !name.startsWith('--')) {
      throw new DOMException(`Failed to execute 'add' on 'CustomStateSet': The specified value '${name}' must start with '--'.`, 'SyntaxError');
    }
  }

  beforeEach(() => {
    document.body.replaceChildren();
    errors = [];
    window.addEventListener('error', onError);
    CustomStateSet.prototype.add = function (this: CustomStateSet, value: string) { reject(value); return originalAdd.call(this, value); };
    CustomStateSet.prototype.delete = function (this: CustomStateSet, value: string) { reject(value); return originalDelete.call(this, value); };
  });

  afterEach(() => {
    CustomStateSet.prototype.add = originalAdd;
    CustomStateSet.prototype.delete = originalDelete;
    window.removeEventListener('error', onError);
    document.body.replaceChildren();
  });

  const settle = async (page: UListPage) => {
    await page.updateComplete;
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await page.updateComplete;
  };

  it('publishes `selected` while the visible view has a selection, without throwing', async () => {
    document.body.innerHTML = `
      <u-list-page appearance="card">
        <div slot="toolbar">toolbar</div>
        <select-view-prefix slot="view" view-name="table"></select-view-prefix>
      </u-list-page>`;
    const page = document.querySelector('u-list-page') as UListPage;
    await settle(page);
    const view = document.querySelector('select-view-prefix') as SelectView;

    view.select(['a']);
    await settle(page);
    expect(errors).toEqual([]);
    expect(page.matches(':state(--selected)')).toBe(true);

    view.select([]);
    await settle(page);
    expect(errors).toEqual([]);
    expect(page.matches(':state(--selected)')).toBe(false);
  });
});
