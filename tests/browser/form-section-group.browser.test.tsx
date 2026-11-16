import { describe, it, expect, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ReactNode } from 'react';
import { FormSection } from '../../src/react';

/**
 * **`FormSection` 은 제목 있는 절을 «이름 붙은 묶음» 으로 보조기술에 전한다** · **제목 색은 토큰으로 바꾼다**.
 *
 * 절 제목이 글자일 뿐이면(`div`) 스크린리더는 필드 묶음의 이름을 모른다 — 하우스 가이드의 `fieldset` + `legend` 와 같은
 * 정보를 `role="group"` + `aria-labelledby` 로 싣는다(모양은 그대로 — `fieldset` 의 렌더 특례를 들이지 않는다).
 * 제목 색은 `--form-section-title-color`(없으면 종전의 강조색 파생값)라서 하우스 같은 테마가 CSS 만으로 중립 잉크로 바꾼다 —
 * 인라인 스타일은 소비자 CSS 가 이길 수 없지만 `var()` 는 값을 바깥에서 준다.
 */
let root: Root | undefined;
let container: HTMLDivElement | undefined;
afterEach(() => { act(() => root?.unmount()); container?.remove(); document.documentElement.style.removeProperty('--form-section-title-color'); });

async function mount(node: ReactNode): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(node); });
  return container;
}

describe('FormSection', () => {
  it('a titled section is a group named by its title', async () => {
    const host = await mount(<FormSection title="Contact"><input aria-label="Email" /></FormSection>);
    const group = host.querySelector('[role="group"]') as HTMLElement;
    expect(group, 'a titled section carries role=group').not.toBeNull();
    const labelId = group.getAttribute('aria-labelledby');
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId!)?.textContent).toBe('Contact');
  });

  it('two sections get two different names', async () => {
    const host = await mount(<><FormSection title="Contact"><i /></FormSection><FormSection title="Billing"><i /></FormSection></>);
    const ids = [...host.querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-labelledby'));
    expect(new Set(ids).size).toBe(2);
  });

  it('NEGATIVE — a section without a title is not a group', async () => {
    const host = await mount(<FormSection><input aria-label="Email" /></FormSection>);
    expect(host.querySelector('[role="group"]')).toBeNull();
  });

  it('the title colour follows --form-section-title-color', async () => {
    document.documentElement.style.setProperty('--form-section-title-color', 'rgb(1, 2, 3)');
    const host = await mount(<FormSection title="Contact"><i /></FormSection>);
    const title = document.getElementById((host.querySelector('[role="group"]') as HTMLElement).getAttribute('aria-labelledby')!)!;
    expect(getComputedStyle(title).color).toBe('rgb(1, 2, 3)');
  });
});
