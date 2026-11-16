import { describe, it, expect, afterEach } from 'vitest';
import '../../src/list-page';
import type { UListPage } from '../../src/list/UListPage';

/**
 * `u-list-page` 가 «화면이 준 높이» 를 채우는가 — 자료가 적어도 같은 모양의 화면.
 *
 * 부모가 높이를 주는 화면(셸의 콘텐츠 영역 — 세로 flex 열)에서 카드 면이 내용 높이로 줄면, 자료 유무에 따라 같은 화면이
 * 줄었다 늘었다 한다. 컴포넌트의 **기본 거동**이어야 하는 이유: 부모가 높이를 주지 않으면 flex 비율은 아무 효과가 없어
 * (내용 높이 그대로) 기본으로 켜도 기존 화면은 변하지 않는다 — 켜고 끄는 속성을 두면 화면마다 갈린다.
 *
 * | 계약 | 재는 것 |
 * |---|---|
 * | 채운다 | 높이를 가진 세로 flex 부모 안에서 card 면의 아래 끝이 부모의 아래 끝에 닿는다 — 자료가 적을 때(뷰가 낮을 때) |
 * | 변하지 않는다 | 부모가 높이를 주지 않으면 card 면은 내용 높이 그대로다 |
 * | 안 가린다 | 채워진 면 안에서 툴바는 위에, 페이저는 면의 아래에 붙는다(뷰가 남은 높이를 받는다) |
 */
afterEach(() => document.body.replaceChildren());

const rect = (el: Element) => el.getBoundingClientRect();
const part = (page: UListPage, name: string) => page.shadowRoot!.querySelector(`[part~="${name}"]`) as HTMLElement;

async function mount(parentStyle: string): Promise<{ parent: HTMLElement; page: UListPage }> {
  document.body.innerHTML = `
    <div id="parent" style="${parentStyle}">
      <u-list-page appearance="card" style="--list-page-gap: 10px">
        <div slot="toolbar" style="height:28px">toolbar</div>
        <div slot="view" style="height:60px">few rows</div>
        <div slot="pager" style="height:24px">pager</div>
      </u-list-page>
    </div>`;
  const page = document.querySelector('u-list-page') as UListPage;
  await page.updateComplete;
  await new Promise((r) => requestAnimationFrame(() => r(null)));
  await page.updateComplete;
  return { parent: document.getElementById('parent') as HTMLElement, page };
}

describe('u-list-page 카드 — 화면이 준 높이를 채운다', () => {
  it('높이를 가진 세로 flex 부모 안에서 카드 면의 아래 끝이 부모의 아래 끝에 닿는다', async () => {
    const { parent, page } = await mount('display:flex; flex-direction:column; height:520px; width:600px');
    const gap = rect(parent).bottom - rect(part(page, 'surface')).bottom;
    expect(Math.abs(gap), `카드 아래 끝과 부모 아래 끝의 간격 ${gap}px`).toBeLessThanOrEqual(1);
  });

  it('부모가 높이를 주지 않으면 카드 면은 내용 높이 그대로다', async () => {
    const { page } = await mount('width:600px');
    const h = rect(part(page, 'surface')).height;
    expect(h, `카드 높이 ${h}px`).toBeLessThan(200);
  });

  it('채워진 면 안에서 페이저는 면의 아래에 붙는다', async () => {
    const { page } = await mount('display:flex; flex-direction:column; height:520px; width:600px');
    const surface = rect(part(page, 'surface'));
    const pager = rect(part(page, 'pager'));
    expect(Math.abs(surface.bottom - 1 - pager.bottom), `페이저 아래 끝과 면 아래 끝의 간격 ${surface.bottom - pager.bottom}px`).toBeLessThanOrEqual(2);
  });
});
