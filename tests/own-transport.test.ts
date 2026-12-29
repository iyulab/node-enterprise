import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAuthClient } from '../src/auth/AuthClient'
import { createODataService } from '../src/data/ODataService'

// 화면과 API 의 오리진이 다른 앱은 토큰을 싣고 서버로 돌리는 함수를 클라이언트에 준다 — 전역 `fetch` 는 그대로 둔다.
describe('요청을 보내는 함수를 준다', () => {
  const global = vi.fn(() => Promise.reject(new Error('the global fetch was used')))
  const seen: string[] = []
  const send = async (input: string, init: RequestInit) => {
    seen.push(`${init.method ?? 'GET'} ${input}`)
    return new Response(JSON.stringify({ value: [{ Id: 1 }], Id: 1 }), { headers: { 'content-type': 'application/json' } })
  }
  beforeEach(() => { seen.length = 0; global.mockClear(); vi.stubGlobal('fetch', global) })
  afterEach(() => vi.unstubAllGlobals())

  it('데이터 서비스의 읽기 · 쓰기 · fetchRaw 가 모두 그 함수로 간다', async () => {
    const svc = createODataService({ baseUrl: 'https://api.test', fetch: send })
    await svc.odataGet('Orders')
    await svc.apiPost('orders/1/close', {})
    await svc.fetchRaw(svc.apiUrl('file'))
    expect(seen).toEqual(['GET https://api.test/$data/Orders', 'POST https://api.test/api/orders/1/close', 'GET https://api.test/api/file'])
    expect(global).not.toHaveBeenCalled()
  })

  it('표의 소스에 줄 기본값에 같은 함수가 실리고, 주지 않은 서비스에는 자리가 없다', () => {
    expect(createODataService({ baseUrl: '', fetch: send }).sourceDefaults.fetcher).toBe(send)
    expect('fetcher' in createODataService({ baseUrl: '' }).sourceDefaults).toBe(false)
  })

  it('로그인 · 세션 조회 · 로그아웃이 그 함수로 간다', async () => {
    const auth = createAuthClient<{ Id: number }, { u: string }>({ meUrl: '/me', loginUrl: '/in', logoutUrl: '/out', baseUrl: 'https://api.test', fetch: send })
    expect((await auth.fetchMe()).status).toBe('authenticated')
    expect((await auth.login({ u: 'a' })).ok).toBe(true)
    expect((await auth.logout()).ok).toBe(true)
    expect(seen).toEqual(['GET https://api.test/me', 'POST https://api.test/in', 'POST https://api.test/out'])
    expect(global).not.toHaveBeenCalled()
  })
})
