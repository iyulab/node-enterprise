import { describe, it, expect, afterEach, vi } from 'vitest'
import { Locale } from '@iyulab/components'
import { createODataService, ApiError, wasNotified } from '../src/data/ODataService'

/** No response is a failure like any other: one error type, words in the app's language. */
const BASE = 'https://app.test'
const offline = new TypeError('Failed to fetch')
const goOffline = () => vi.stubGlobal('fetch', vi.fn(() => Promise.reject(offline)))
const rejection = (p: Promise<unknown>) => p.then(() => { throw new Error('resolved') }, (e: unknown) => e)
const TEXT = 'Could not reach the server. Check your connection.'

afterEach(() => {
  vi.unstubAllGlobals()
  Locale.set('en')
})

type Service = ReturnType<typeof createODataService>
const calls: Record<string, (s: Service) => Promise<unknown>> = {
  odataGet: (s) => s.odataGet('Orders'),
  odataGetPage: (s) => s.odataGetPage('Orders'),
  odataGetNextPage: (s) => s.odataGetNextPage(`${BASE}/$data/Orders?$skiptoken=2`),
  odataGetById: (s) => s.odataGetById('Orders', '1'),
  odataCount: (s) => s.odataCount('Orders'),
  odataPost: (s) => s.odataPost('Orders', {}),
  odataPatch: (s) => s.odataPatch('Orders', '1', {}),
  odataDelete: (s) => s.odataDelete('Orders', '1'),
  apiGet: (s) => s.apiGet('orders'),
  apiPost: (s) => s.apiPost('orders'),
  apiPut: (s) => s.apiPut('orders'),
  apiPatch: (s) => s.apiPatch('orders'),
  apiDelete: (s) => s.apiDelete('orders'),
}

describe('createODataService — no response', () => {
  for (const [name, call] of Object.entries(calls)) {
    it(`${name} throws an ApiError with status 0 and the transport's exception as cause`, async () => {
      goOffline()
      const e = (await rejection(call(createODataService({ baseUrl: BASE })))) as ApiError
      expect(e).toBeInstanceOf(ApiError)
      expect([e.status, e.message, e.code]).toEqual([0, TEXT, undefined])
      expect(e.cause).toBe(offline)
    })
  }

  it('a write tells the user once, in the language set after the service was made', async () => {
    goOffline()
    const error = vi.fn()
    const svc = createODataService({ baseUrl: BASE, notify: { error } })
    Locale.set('ko')
    const e = await rejection(svc.apiPost('orders'))
    expect(error.mock.calls).toEqual([['서버에 연결하지 못했습니다. 네트워크 연결을 확인하세요.']])
    expect(wasNotified(e)).toBe(true)
  })

  it('messages.networkError of the service comes first', async () => {
    goOffline()
    const svc = createODataService({ baseUrl: BASE, messages: { networkError: 'Offline' } })
    expect(((await rejection(svc.apiGet('orders'))) as ApiError).message).toBe('Offline')
  })

  it('a connection that closes while the body is read is the same failure, and no write is reported as done', async () => {
    const cut = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }), { status: 200 })
    vi.stubGlobal('fetch', () => Promise.resolve(cut()))
    const onMutated = vi.fn()
    const svc = createODataService({ baseUrl: BASE, onMutated })
    for (const call of [calls.odataGet, calls.apiPost]) {
      const e = (await rejection(call(svc))) as ApiError
      expect(e).toBeInstanceOf(ApiError)
      expect([e.status, e.message]).toEqual([0, TEXT])
    }
    expect(onMutated).not.toHaveBeenCalled()
  })

  it('NEGATIVE: a cancelled call still rejects with the reason', async () => {
    vi.stubGlobal('fetch', (_: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const error = vi.fn()
    const ac = new AbortController()
    const p = rejection(createODataService({ baseUrl: BASE, notify: { error } }).apiPost('orders', {}, { signal: ac.signal }))
    await Promise.resolve()
    ac.abort()
    expect(await p).toBe(ac.signal.reason)
    expect(error).not.toHaveBeenCalled()
  })

  it('NEGATIVE: a mistake in the call is not a network failure', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const loop: Record<string, unknown> = {}
    loop.self = loop
    const svc = createODataService({ baseUrl: BASE })
    expect(await rejection(svc.apiPost('orders', loop))).not.toBeInstanceOf(ApiError)
    expect(await rejection(svc.apiGet('orders', { headers: { 'bad name': 'x' } }))).not.toBeInstanceOf(ApiError)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('NEGATIVE: fetchRaw applies no policy', async () => {
    goOffline()
    expect(await rejection(createODataService({ baseUrl: BASE }).fetchRaw(`${BASE}/health`))).toBe(offline)
  })
})
