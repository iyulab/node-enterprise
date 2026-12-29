/**
 * OData v4 + custom REST 서비스 팩토리.
 *
 * 여러 소비앱이 글자 단위로 동일하게 재작성하던 OData/REST CRUD 래퍼 —
 * 401 세션 처리, 에러 메시지 추출, 성공 토스트, 빈-바디(204) 안전 파싱 — 를
 * 범용 primitive 로 승격한 것. 도메인/로케일 요소(엔티티 목록, 한국어 문구,
 * 도메인 액션)는 라이브러리에 넣지 않고 주입(config)으로 앱 adapter 에 남긴다.
 *
 * @example
 * const svc = createODataService({
 *   baseUrl: window.location.origin,
 *   onUnauthorized: () => { window.location.href = '/' },
 *   notify: { success: (m) => app.success(m), error: (m) => app.error(m) },
 *   messages: { saved: '저장되었습니다', updated: '수정되었습니다', deleted: '삭제되었습니다' },
 * })
 * const rows = await svc.odataGet<BankAccount>('BankAccounts', { $top: '20' })
 */
import { CanceledError, HttpClient, IncompleteResponseError, type HttpResponse, type RequestOptions } from '@iyulab/http-client'
import buildQuery from 'odata-query'
import { parseBody, readErrorEnvelope, showsServerMessage } from './error-envelope'
import { messages as registry, type EnterpriseMessageKey } from '../helpers/messages'

/**
 * OData v4 오류 봉투의 `error.details` 항목 — 필드별 검증 실패 상세.
 *
 * 규격(OData JSON Format v4.0)상 각 항목은 `code`/`message` 를 **반드시** 갖고
 * `target`(오류가 난 속성 이름)은 **선택**이다 — 필수로 선언하면 target 을 생략한
 * 서버 응답에서 타입이 거짓말을 하게 된다.
 */
export interface ApiErrorDetail {
  code: string
  message: string
  target?: string
}

/**
 * 서비스가 `notify.error` 로 **사용자에게 이미 알린** 실패들 — 이 모듈만 채운다.
 * ⚠에러 객체의 필드로 두지 않는다: 소비자가 세우거나 지울 수 있으면 표식이 «알렸다» 를 뜻하지 않게 된다.
 */
const notifiedFailures = new WeakSet<object>()

/**
 * 이 실패를 서비스가 `notify.error` 로 이미 사용자에게 알렸는가.
 *
 * 쓰기(`odataPost/Patch/Delete`·`apiPost/Put/Patch/Delete`) 실패는 알린 뒤 다시 던지고, 읽기·`*Quiet`·401 은
 * 알리지 않는다 — 그 정책의 결과를 경계(전역 `unhandledrejection` 핸들러·error boundary)가 서비스 인스턴스
 * 없이 읽는 자리다: `if (!wasNotified(err)) toast(message)`. `ApiError` 는 같은 사실을 `err.notified` 로도 준다.
 * `ApiError` 가 아닌 것(읽을 수 없는 본문 등)도 쓰기 경로에서 알렸다면 `true` 다.
 */
export function wasNotified(error: unknown): boolean {
  return typeof error === 'object' && error !== null && notifiedFailures.has(error)
}

/** `ApiError` 의 선택 필드. */
export interface ApiErrorInit {
  /** 서버의 거절 코드 — `ApiError.code`. */
  code?: string
  /** 검증을 마친 `error.details` 항목 — `ApiError.details`. */
  details?: ApiErrorDetail[]
  /** 실패 응답의 본문 — `ApiError.body`. */
  body?: unknown
  /** 응답 없이 실패했을 때(네트워크·오프라인) 전송이 던진 예외 — 표준 `Error.cause` 로 실린다. 진단용이다. */
  cause?: unknown
}

/**
 * API 호출 실패 에러 — HTTP status 를 실어 호출부가 상태별 분기(예: 404 도메인 문구)를 할 수 있게 한다.
 * `Error` 를 상속하므로 기존 `e instanceof Error`/`e.message` 소비처는 그대로 동작한다.
 */
export class ApiError extends Error {
  /** HTTP 상태. 응답을 (다) 받지 못한 실패는 `0` 이고 전송이 던진 예외가 `cause` 에 있다. */
  readonly status: number
  /**
   * 서버가 정한 거절 코드 — OData v4 오류 봉투의 `error.code`(없으면 최상위 `code` → `Code`). 같은 상태 안에서
   * 실패를 가른다(예: 403 중 «비밀번호 변경 필요»). 서버가 주지 않았으면 undefined.
   */
  readonly code?: string
  /** OData v4 오류 봉투의 `error.details`(필드별 검증 상세) — 서버 응답에 없거나 파싱 실패면 undefined. */
  readonly details?: ApiErrorDetail[]
  /**
   * 실패 응답의 본문 — JSON 이면 파싱한 값, 아니면 텍스트. 비었으면 undefined. 거절이 싣는 «충돌의 현재 상태»
   * (409 의 새 판정, 412 의 현재 표현 등)를 같은 요청을 다시 보내지 않고 읽는 자리다. 모양은 서버 계약이라
   * `unknown` 이다 — 호출부가 좁힌다. `formatError` 가 받는 `body` 와 같은 값이다.
   *
   * 표준 `cause` 처럼 **열거되지 않는다** — 에러를 직렬화(로그 · 원격 보고)해도 본문(서버의 `innererror` 같은 디버깅
   * 정보 포함)이 따라 나가지 않는다. 읽기는 `err.body` 로 그대로 된다.
   */
  declare readonly body?: unknown
  constructor(message: string, status: number, init: ApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'ApiError'
    this.status = status
    this.code = init.code
    this.details = init.details
    Object.defineProperty(this, 'body', { value: init.body, enumerable: false })
  }

  /**
   * 서비스가 이 실패를 `notify.error` 로 **이미 사용자에게 알렸는가** — 경계가 «알리지 않은 것만» 알리는 근거.
   * `notify.error` 를 설정하지 않은 서비스에서는 알린 것이 없으므로 항상 `false` 다. 읽기 전용이다.
   */
  get notified(): boolean {
    return notifiedFailures.has(this)
  }
}

/**
 * 서비스가 토스트/에러에 쓰는 사용자 대면 문구. 설정에서 주지 않은 문구는 패키지 로캘 레지스트리(`messages` —
 * 영어 · 한국어 내장, `Locale.set()` 을 따른다)에서 그때그때 읽는다.
 */
export interface ODataServiceMessages {
  /** POST 성공 토스트 */
  saved: string
  /** PATCH 성공 토스트 */
  updated: string
  /** DELETE 성공 토스트 */
  deleted: string
  /** 401 세션 만료 시 throw 되는 에러 메시지 */
  sessionExpired: string
  /** status별 매핑이 없을 때의 폴백 */
  requestFailed: string
  /** 응답을 받지 못함(네트워크 · 오프라인 · 응답 도중 끊김) — `status` 0 인 `ApiError` 의 문구 */
  networkError: string
  /** 서버 문장을 보이지 않을 때(없음 · 200자 초과 · `serverMessages` 정책) status → 친화 메시지 */
  http: Record<number, string>
}

/**
 * 서버가 준 거절 문장(`error.message`)을 사용자에게 보이는 규칙.
 * - `'always'`(기본): 보인다 — OData JSON Format §21.2 에서 `code` 는 언어 독립 식별자, `message` 는 사람이 읽는 문장이다.
 *   범주 코드(`Forbidden`)에 구체 문장(«'maintenance.read' 권한이 필요합니다.»)을 싣는 서버가 정석이다.
 * - `'domain-codes'`: 거절 코드가 HTTP 상태 이름을 되풀이할 뿐이면(`Forbidden` · `NotFound` · `InternalServerError` …)
 *   그 문장은 프레임워크 상투어로 보고 로캘 문구(`messages.http`)를 쓴다. 도메인 코드(`KeyNotFound`)의 문장은 보인다.
 *   본문 없던 실패에 영어 기본 봉투를 싣는 서버를 그대로 쓰는 앱이 고른다.
 *
 * 어느 쪽이든 200자를 넘는 문장(내부 스택 등)은 보이지 않고, `code` · `body` 는 `ApiError` 에 실린다.
 */
export type ServerMessages = 'always' | 'domain-codes'

/** 레지스트리 문구 — 등록되지 않은 키면 undefined(`text()` 는 키를 그대로 돌려준다). */
function registryText(key: EnterpriseMessageKey): string | undefined {
  const v = registry.text(key)
  return v === key ? undefined : v
}

/**
 * 엔티티의 ETag(`@odata.etag`) — 조건부 쓰기(`ODataRequestOptions.ifMatch`)에 그대로 넘긴다.
 * 동시성 토큰을 선언한 엔티티만 갖는다. 없으면 `undefined`.
 *
 * ⚠값은 불투명하다 — 행 버전 필드(`RowVersion` 등)를 읽거나 비교하지 말고 이 값을 돌려보낸다.
 */
export function etagOf(entity: unknown): string | undefined {
  if (typeof entity !== 'object' || entity === null) return undefined
  const v = (entity as Record<string, unknown>)['@odata.etag']
  return typeof v === 'string' && v ? v : undefined
}

/**
 * 한 호출에만 적용되는 요청 옵션 — 서비스 전역 정책(`ODataServiceConfig`)의 호출 단위 예외와,
 * 그 호출 하나에만 뜻이 있는 HTTP 표준 축(취소 신호 · 조건부 쓰기).
 *
 * 🔴**옵션을 생략한 호출은 이 타입이 생기기 전과 한 글자도 다르게 동작하지 않는다.** 기본값은
 * 항상 «config 그대로» 이고, 요청에 아무것도 더하지 않는다.
 */
export interface ODataRequestOptions {
  /**
   * 이 호출을 취소할 표준 신호(`fetch` 의 `signal` 과 같다). 취소되면 **`signal.reason` 을 그대로**
   * 던진다(기본은 `AbortError` 인 `DOMException`) — `ApiError` 가 아니고, `notify.error` 도
   * `onMutated` 도 부르지 않는다: 사용자가 버린 요청은 실패가 아니다.
   * 새 입력이 앞선 요청을 버리는 화면(연속 클릭 · 입력 중 조회)이 쓰는 자리다.
   */
  signal?: AbortSignal
  /**
   * 조건부 쓰기 — `If-Match` 헤더로 보낼 ETag. 읽을 때 받은 값(`etagOf(entity)`)을 그대로 넘긴다.
   * 그 사이 다른 사람이 레코드를 바꿨으면 서버가 412 로 거절하고, 서비스는
   * `ApiError(…, 412)` 를 던진다(서버 문장이 없으면 `messages.http[412]`). 값을 계산하거나 비교하지 말 것 — 불투명하다.
   */
  ifMatch?: string
  /**
   * 이 호출에만 더할 요청 머리글 — 용도 표지(«이 조회는 내보내기다») · 추적 · 멱등 키처럼 호출 하나에만 뜻이 있는 것.
   * 서비스가 정하는 머리글(`Content-Type` 등)과 이름이 같으면 이것이 이긴다. `ifMatch` 를 함께 주면 `If-Match` 는
   * `ifMatch` 가 정한다(같은 축을 두 자리에서 다르게 말하지 않게). 서버 주도 페이징을 따라가는 읽기는 페이지마다 싣는다.
   */
  headers?: HeadersInit
  /**
   * `false` → 이 호출의 401 을 «세션 만료» 로 취급하지 않는다: 전역 `onUnauthorized` 를
   * 부르지 않고, `messages.sessionExpired` 로 덮어쓰지도 않으며, **서버가 준 메시지**로
   * `ApiError(…, 401)` 을 던진다. 기본값(생략 시)은 전역 정책 그대로다.
   *
   * ⚠**로그인 자체가 이 옵션이 태어난 자리다** — 401 이 「세션이 끊겼다」가 아니라
   * 「자격 증명이 틀렸다」를 뜻하는 유일한 호출이라, 전역 훅이 발화하면 로그인 화면에서
   * 로그인 화면으로 리다이렉트되고 화면이 실패 사유를 **지어내야** 한다.
   *
   * ⚠**`authenticate()` 같은 이름 있는 프리미티브를 두지 않은 이유**: 그것은 엔드포인트
   * 경로·바디 모양·토큰 처리 규약을 이 라이브러리가 안다고 가정하는 **도메인 이름**이다.
   * 그 규약은 앱마다 다르므로 adapter 에 남기고, 라이브러리는 범용 축만 연다.
   */
  onUnauthorized?: false
}

/**
 * `odataGet` 전용 옵션 — 요청 옵션에 **모을 행 수의 상한**을 더한다.
 *
 * 🔴**상한을 넘으면 던진다 — 자르지 않는다.** `odataGet` 의 계약은 «전량» 이라, 상한에서 조용히 멈추면
 * 잘린 목록이 전량처럼 보이는 바로 그 실패로 돌아간다. 그 크기가 정상인 화면은 `odataGetPage` 로
 * 페이지 단위로 읽는다.
 */
export interface ODataGetOptions extends ODataRequestOptions {
  /**
   * 모을 행 수의 상한(양의 정수). 서버 페이지를 따라가다 이 수를 **넘으면** 남은 페이지를 읽지 않고
   * `RangeError` 를 던진다 — 정확히 이 수만큼 있는 컬렉션은 통과한다. 생략하면 상한이 없다.
   */
  maxRows?: number
}

/**
 * 서버가 자른 컬렉션의 한 페이지(OData v4 서버 주도 페이징).
 *
 * `nextLink` 는 서버가 준 **다음 페이지 URL** 이다 — 조립하지 말고 `odataGetNextPage` 에 그대로 넘긴다
 * (`$skiptoken` 등 이어 읽기 상태가 그 안에 있다). 없으면 마지막 페이지다.
 */
export interface ODataPage<T> {
  value: T[]
  /** 응답의 `@odata.nextLink` — 서버가 페이지를 잘랐을 때만 있다. */
  nextLink?: string
  /** 응답의 `@odata.count` — `$count=true` 로 요청했을 때만 있다. */
  count?: number
}

/** `ODataServiceConfig.onMutated` 가 받는 정보 — 무엇이 어디에 쓰였는가. */
export interface ODataMutation {
  /** HTTP 메서드. */
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** `odata*` 로 보낸 쓰기인가, `api*` 로 보낸 쓰기인가. `target` 의 뜻이 이것으로 갈린다. */
  source: 'odata' | 'api'
  /** `source: 'odata'` 면 엔티티 셋 이름, `'api'` 면 호출에 넘긴 경로 그대로. */
  target: string
  /** 키로 지정한 쓰기(`odataPatch`·`odataDelete`)의 키. */
  id?: string
}

export interface ODataServiceConfig {
  /** 모든 요청의 베이스 URL (예: `window.location.origin`). 슬래시 없이 오리진만. */
  baseUrl: string
  /** OData 엔드포인트 prefix (기본 `$data`) */
  odataPrefix?: string
  /** custom REST 엔드포인트 prefix (기본 `api`) */
  apiPrefix?: string
  /**
   * 요청을 보내는 함수(기본: 전역 `fetch`) — 토큰을 싣고 갱신하거나 다른 오리진으로 돌리는 일을 이 서비스에만 건다. 모든 메서드와
   * `fetchRaw` 가 지나고, `sourceDefaults` 의 `fetcher` 로도 실려 표의 소스가 같은 길로 간다. 취소는 `init.signal` 로 받는다.
   */
  fetch?: (input: string, init: RequestInit) => Promise<Response>
  /**
   * 401 응답 시 호출된다(모든 메서드 공통). 세션 만료 리다이렉트는 앱이 결정한다.
   * 재진입 가드(한 번만 리다이렉트)도 앱 콜백 쪽에서 처리한다 — 라이브러리는 status만 통지.
   */
  onUnauthorized?: (status: number) => void
  /** 성공/실패 토스트 훅. 생략하면 토스트를 내지 않는다(순수 · 테스트 용이). */
  notify?: {
    success?: (message: string) => void
    error?: (message: string) => void
  }
  /**
   * 쓰기가 성공(2xx)으로 끝난 뒤 한 번 호출된다 — 목록·상세가 같은 데이터를 따로 들고 있는
   * 앱이 캐시를 무효화하는 자리다. 조용한 변형(`*Quiet`)도 포함하고, 실패한 쓰기와 읽기에는
   * 부르지 않는다. 이 콜백이 던져도 쓰기의 결과는 바뀌지 않는다(예외는 `reportError` 로 보고).
   */
  onMutated?: (mutation: ODataMutation) => void
  /**
   * 사용자 대면 문구. 지정한 키만 쓰고, 나머지는 패키지 로캘 레지스트리(`messages`)를 따른다 — `http` 도 상태별로
   * 섞인다(`{ http: { 403: '…' } }` 는 403 만 바꾼다).
   */
  messages?: Partial<ODataServiceMessages>
  /** 서버 거절 문장을 보이는 규칙(기본 `'always'`). `ServerMessages` 참조. */
  serverMessages?: ServerMessages
  /**
   * 에러 메시지 포매팅 오버라이드. 반환값이 있으면 그것을 에러 메시지로 사용한다.
   * (앱별 정책 — 예: 영문 raw OData 메시지를 로케일 친화 문구로 치환 — 을 여기에 둔다.)
   */
  formatError?: (info: {
    status: number
    statusText: string
    rawMessage?: string
    /** 서버의 거절 코드 — OData v4 `error.code`(없으면 최상위 `code` → `Code`). `ApiError.code` 와 같은 값. */
    code?: string
    /** OData v4 `error.details` — 검증을 마친 항목만 실린다(`ApiError.details` 와 같은 값). */
    details?: ApiErrorDetail[]
    body?: unknown
  }) => string | undefined
}

export interface ODataService {
  /** 설정된 prefix + baseUrl 로 OData 엔티티 URL 을 만든다(flex-table useODataSource 등에서 사용). */
  odataUrl(entity: string): string
  /** 설정된 prefix + baseUrl 로 REST 엔드포인트 URL 을 만든다. */
  apiUrl(path: string): string

  /**
   * OData GET(목록) — **전량**을 반환한다. 서버가 페이지를 자르면(`@odata.nextLink`) 끝까지 따라가
   * 모은다. 화면이 페이지 단위로 읽어야 하면 `odataGetPage` 를 쓴다.
   *
   * ⚠`nextLink` 가 서비스의 오리진 밖을 가리키거나 이미 읽은 URL 로 되돌아오면 **던진다** —
   * 조용히 멈추면 잘린 목록이 전량처럼 보이고, 그것이 이 동작이 막으려는 실패다.
   * 모은 행이 `opts.maxRows` 를 넘어도 같은 이유로 던진다(`RangeError`).
   */
  odataGet<T>(entity: string, params?: Record<string, string>, opts?: ODataGetOptions): Promise<T[]>
  /** OData GET(목록) 한 페이지 — `value` 와 함께 `nextLink`·`count` 를 준다. */
  odataGetPage<T>(entity: string, params?: Record<string, string>, opts?: ODataRequestOptions): Promise<ODataPage<T>>
  /** `ODataPage.nextLink` 가 가리키는 다음 페이지. 오리진 규칙은 `odataGet` 과 같다. */
  odataGetNextPage<T>(nextLink: string, opts?: ODataRequestOptions): Promise<ODataPage<T>>
  /** OData GET(단건, key). */
  odataGetById<T>(entity: string, id: string, opts?: ODataRequestOptions): Promise<T>
  /** `$count=true&$top=0` — 데이터 없이 총 건수만. */
  odataCount(entity: string, filter?: Record<string, unknown>, opts?: ODataRequestOptions): Promise<number>
  /** OData POST(생성) — 토스트 없이 결과만(일괄 처리에서 토스트 폭주 방지). */
  odataPostQuiet<T>(entity: string, body: Partial<T>, opts?: ODataRequestOptions): Promise<T>
  /** OData POST(생성) — 성공 시 `saved` 토스트. */
  odataPost<T>(entity: string, body: Partial<T>, opts?: ODataRequestOptions): Promise<T>
  /** OData PATCH(수정) — 토스트 없이 결과만(자식 컬렉션 편집 후 부모의 파생 필드를
   *  함께 동기화하는 등, 한 사용자 액션이 여러 mutation을 낼 때 토스트 폭주 방지). */
  odataPatchQuiet<T>(entity: string, id: string, body: Partial<T>, opts?: ODataRequestOptions): Promise<void>
  /** OData PATCH(수정) — 성공 시 `updated` 토스트. */
  odataPatch<T>(entity: string, id: string, body: Partial<T>, opts?: ODataRequestOptions): Promise<void>
  /** OData DELETE — 토스트 없이(`odataPatchQuiet`와 같은 이유). */
  odataDeleteQuiet(entity: string, id: string, opts?: ODataRequestOptions): Promise<void>
  /** OData DELETE — 성공 시 `deleted` 토스트. */
  odataDelete(entity: string, id: string, opts?: ODataRequestOptions): Promise<void>

  /** custom REST GET — 204 등 빈 바디를 안전 파싱. */
  apiGet<T>(path: string, opts?: ODataRequestOptions): Promise<T>
  /** custom REST POST — 실패 시 `error` 토스트 후 rethrow(401 제외). `body`가 `FormData`
   *  인스턴스면 그대로(직렬화 없이) 멀티파트로 전송된다 — `@iyulab/http-client`가
   *  Content-Type을 브라우저 자동 설정에 맡기고 JSON 직렬화 분기를 타지 않는다.
   *  `apiPut`/`apiPatch`도 동일하게 동작한다. */
  apiPost<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T>
  /** custom REST POST — 토스트 없이 결과만(`odataPostQuiet`와 같은 이유: 한 사용자 액션이
   *  여러 요청을 내거나, 소비자가 자기 래퍼로 이미 통지할 때). */
  apiPostQuiet<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T>
  /** custom REST PUT(리소스 전체 교체/생성) — 실패 시 `error` 토스트 후 rethrow(401 제외).
   *  `body`의 `FormData` 처리는 `apiPost` 참조. */
  apiPut<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T>
  /** custom REST PUT — 토스트 없이 결과만. */
  apiPutQuiet<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T>
  /** custom REST PATCH — 실패 시 `error` 토스트 후 rethrow(401 제외). `body`의 `FormData`
   *  처리는 `apiPost` 참조. */
  apiPatch<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T>
  /** custom REST PATCH — 토스트 없이 결과만. */
  apiPatchQuiet<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T>
  /** custom REST DELETE — 실패 시 `error` 토스트 후 rethrow(401 제외). 대부분 204 No Content. */
  apiDelete<T = void>(path: string, opts?: ODataRequestOptions): Promise<T>
  /** custom REST DELETE — 토스트 없이 결과만. */
  apiDeleteQuiet<T = void>(path: string, opts?: ODataRequestOptions): Promise<T>

  /**
   * URL 을 직접 조립한 커스텀 조회(csv-export·연결 프로브 등)를 위해 응답을 **그대로** 반환한다.
   *
   * 🔴**비-2xx 에도 던지지 않고 `onUnauthorized` 도 부르지 않는다 — 판단은 호출부가 한다.**
   * 「raw」는 정책을 태우지 않는다는 뜻이고, 이 메서드가 존재하는 이유가 그것이다.
   * 상태에 따라 예외·토스트·세션 처리를 원하면 `apiGet` 을 쓴다.
   *
   * ⚠**0.15.0 이전에는 선언이 이렇게 적혀 있으면서 실제로는 비-2xx 에 던졌다**(`throwIfError`
   * 를 거쳤다). 그 어긋남 때문에 *"응답이 왔는가"* 만 묻는 연결 프로브가 401 을 「끊김」으로
   * 세었다 — 서버가 살아서 거절한 것인데도. 선언이 옳고 구현이 틀렸던 자리라 구현을 고쳤다.
   *
   * 응답이 없던 실패도 전송이 던진 예외(`TypeError`) 그대로다 — `ApiError` 로 바꾸지 않는다.
   *
   * `opts.signal` 로 끊으면 다른 메서드처럼 **`signal.reason` 을 그대로** 던진다 — 서버가 오래 답하지 않는
   * 연결 확인에 시간 예산을 걸고 지난 요청을 끊는 자리다.
   */
  fetchRaw(url: string, opts?: Pick<ODataRequestOptions, 'signal' | 'headers'>): Promise<HttpResponse>

  /**
   * flex-table `useODataSource` 에 주입할 공용 transport 옵션.
   * useODataSource 는 자체 fetcher 를 쓰므로 별도로 `onUnauthorized` 를 배선해야 401 처리가 걸린다.
   *
   * `onUnauthorized` 는 받은 응답이 **401 일 때만** `config.onUnauthorized(401)` 로 잇는다 — 서비스의
   * 다른 경로(`throwIfError`)와 같은 의미다. 403(인증됐지만 권한 없음)은 세션 만료가 아니므로
   * 통지하지 않고, 표가 자기 에러로 드러낸다.
   */
  readonly sourceDefaults: {
    baseUrl: string
    onUnauthorized: (response: Response) => void
    /** `config.fetch` 를 준 서비스에만 있다. */
    fetcher?: (input: string, init: RequestInit) => Promise<Response>
  }

  /** `instanceof` 판정을 위해 재노출. (모듈 export `ApiError` 와 동일 클래스) */
  readonly ApiError: typeof ApiError
}

/** 빈 문자열을 null 로 정규화 — OData 서버가 빈 문자열을 400으로 거부하는 패턴 방지. */
function normalizeBody<T>(body: Partial<T>): Partial<T> {
  return Object.fromEntries(
    Object.entries(body as Record<string, unknown>).map(([k, v]) => [k, v === '' ? null : v]),
  ) as Partial<T>
}

/**
 * 응답 바디를 안전하게 JSON 파싱 — custom REST 엔드포인트 다수가 성공 시 204 No Content(빈 바디)를
 * 반환한다. `res.json()` 은 빈 바디에서 SyntaxError 를 던지므로 항상 `.text()` 로 먼저 읽고
 * 내용이 있을 때만 파싱한다.
 */
async function parseJsonBody<T>(res: HttpResponse): Promise<T> {
  const text = await res.text()
  return (text ? JSON.parse(text) : undefined) as T
}

/**
 * OData v4 + custom REST 서비스를 생성한다.
 * 반환된 서비스는 상태를 공유하지 않는 순수 클로저이므로 여러 개를 만들어도 안전하다(테스트 격리에도 유리).
 */
export function createODataService(config: ODataServiceConfig): ODataService {
  const baseUrl = config.baseUrl
  const odataPrefix = config.odataPrefix ?? '$data'
  const apiPrefix = config.apiPrefix ?? 'api'
  // 문구는 쓸 때 읽는다 — 서비스를 만든 뒤의 `Locale.set()` 도 따른다.
  const own = config.messages
  const messages = {
    get saved() { return own?.saved ?? registry.text('saved') },
    get updated() { return own?.updated ?? registry.text('updated') },
    get deleted() { return own?.deleted ?? registry.text('deleted') },
    get sessionExpired() { return own?.sessionExpired ?? registry.text('sessionExpired') },
    get requestFailed() { return own?.requestFailed ?? registry.text('requestFailed') },
    get networkError() { return own?.networkError ?? registry.text('networkError') },
    httpText: (status: number): string | undefined =>
      own?.http?.[status] ?? registryText(`http${status}` as EnterpriseMessageKey),
  }
  const notifySuccess = config.notify?.success
  const notifyError = config.notify?.error

  /**
   * 성공한 쓰기를 알린다. 쓰기는 이미 끝났으므로 관찰자의 예외가 호출자에게 «쓰기 실패» 로
   * 보여서는 안 된다 — 던지면 `notifyingWrite` 가 실패 토스트까지 낸다.
   */
  function mutated(mutation: ODataMutation): void {
    if (!config.onMutated) return
    try {
      config.onMutated(mutation)
    } catch (e) {
      if (typeof globalThis.reportError === 'function') globalThis.reportError(e)
      // diagnostic: 소비자의 onMutated 가 던진 오류를 그대로 알린다 — reportError 가 없는 환경의 대체.
      else console.error(e)
    }
  }

  // baseUrl 은 우리가 URL 조립 시 직접 붙이므로 client 에는 넘기지 않는다(이중 prefix 방지).
  const client = new HttpClient({ fetch: config.fetch })
  // `fetchRaw` 는 정책을 태우지 않으므로 전송의 실패도 그대로 던지는 client 를 따로 쓴다.
  const rawClient = new HttpClient({ fetch: config.fetch })

  /** 응답을 (다) 받지 못한 실패 — 런타임마다 다른 영어 원문(`Failed to fetch` 등) 대신 로캘 문구를 싣는다. */
  const noAnswer = (cause: unknown) => new ApiError(messages.networkError, 0, { cause })

  // 전송의 실패만 여기를 지난다 — 잘못된 머리글 · 직렬화할 수 없는 본문의 `TypeError`(호출 오류)는 바꾸지 않는다.
  client.interceptors.response.use(undefined, (error) => {
    throw error instanceof CanceledError ? error : noAnswer(error)
  })

  /** 호출 옵션 → 전송 옵션. 더할 것이 없으면 `undefined` — 옵션을 생략한 호출의 요청은 종전과 같다. */
  function transport(opts?: ODataRequestOptions): RequestOptions | undefined {
    if (!opts?.signal && !opts?.ifMatch && !opts?.headers) return undefined
    const t: RequestOptions = {}
    if (opts.signal) t.signal = opts.signal
    if (opts.headers || opts.ifMatch) {
      const headers = new Headers(opts.headers)
      if (opts.ifMatch) headers.set('If-Match', opts.ifMatch)
      t.headers = headers
    }
    return t
  }

  /**
   * 요청 하나(보내기 + 본문 읽기)를 돌린다. 본문을 받다 끊기면 연결 실패와 같은 `ApiError`(`status` 0)다.
   *
   * 취소된 호출은 **`signal.reason` 을 그대로** 던진다 — 전송 계층의 `CanceledError` 나 본문 읽기
   * 실패로 바꾸지 않는다(`fetch` 에 `signal` 을 준 것과 같은 결과). 이미 취소된 신호면 보내지 않는다.
   */
  async function exchange<T>(opts: ODataRequestOptions | undefined, run: () => Promise<T>): Promise<T> {
    const signal = opts?.signal
    signal?.throwIfAborted()
    try {
      return await run()
    } catch (e) {
      if (signal?.aborted) throw signal.reason
      throw e instanceof IncompleteResponseError ? noAnswer(e) : e
    }
  }

  const odataUrl = (entity: string) => `${baseUrl}/${odataPrefix}/${entity}`
  const apiUrl = (path: string) => {
    const clean = path.startsWith('/') ? path.slice(1) : path
    return `${baseUrl}/${apiPrefix}/${clean}`
  }

  /** OData 응답에서 사용자 친화적 에러 메시지 + 구조화된 필드별 상세를 추출. */
  async function extractErrorInfo(
    res: HttpResponse,
  ): Promise<{ message: string; code?: string; details?: ApiErrorDetail[]; body?: unknown }> {
    const body = parseBody(await res.text().catch(() => ''))
    // OData 봉투(error.*)와 커스텀 REST 최상위(message·Message·code·Code) 관례를 함께 읽는다 — 인증 클라이언트와 같은 규칙.
    const { rawMessage, code, details } = readErrorEnvelope(body)

    if (config.formatError) {
      const m = config.formatError({ status: res.status, statusText: res.statusText, rawMessage, code, details, body })
      if (m) return { message: m, code, details, body }
    }
    // 서버 문장이 없거나 너무 길면(내부 스택 등) · 정책이 상투어로 보면 친화 메시지로 대체.
    if (showsServerMessage(rawMessage, code, res.status, config.serverMessages)) return { message: rawMessage, code, details, body }
    return { message: messages.httpText(res.status) ?? `${messages.requestFailed} (${res.status})`, code, details, body }
  }

  /**
   * 에러 확인 후 throw. 401 은 기본적으로 `onUnauthorized` 통지 후 세션 만료 에러로 단락한다.
   *
   * ⚠`opts.onUnauthorized === false` 면 그 단락을 건너뛰고 **다른 상태 코드와 똑같이** 다룬다 —
   * 훅도 부르지 않고 메시지도 덮어쓰지 않는다(`ODataRequestOptions.onUnauthorized` 참조).
   */
  async function throwIfError(res: HttpResponse, opts?: ODataRequestOptions): Promise<void> {
    if (res.ok) return
    if (res.status === 401 && opts?.onUnauthorized !== false) {
      config.onUnauthorized?.(401)
      throw new ApiError(messages.sessionExpired, 401)
    }
    const { message, code, details, body } = await extractErrorInfo(res)
    throw new ApiError(message, res.status, { code, details, body })
  }

  function collectionUrl(entity: string, params?: Record<string, string>): string {
    const u = new URL(odataUrl(entity))
    if (params) for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
    return u.toString()
  }

  /**
   * 서버가 준 `nextLink` 를 요청할 수 있는 절대 URL 로 푼다(상대 URL 은 규격상 허용된다).
   * 🔴**서비스 오리진 밖이면 던진다** — 이 요청에는 쿠키·세션이 실리므로, 응답 본문이 가리키는
   * 임의의 호스트로 따라가지 않는다.
   */
  function resolveNextLink(nextLink: string, from: string): string {
    const next = new URL(nextLink, from)
    const origin = new URL(odataUrl('')).origin
    if (next.origin !== origin) {
      throw new Error(`OData nextLink points outside the service origin (${next.origin}); refusing to follow it`)
    }
    return next.toString()
  }

  function getPage<T>(url: string, opts?: ODataRequestOptions): Promise<ODataPage<T>> {
    return exchange(opts, () => readPage<T>(url, opts))
  }

  async function readPage<T>(url: string, opts?: ODataRequestOptions): Promise<ODataPage<T>> {
    const res = await client.get(url, transport(opts))
    await throwIfError(res, opts)
    const json = await res.json<{ value?: T[]; '@odata.nextLink'?: string; '@odata.count'?: number }>()
    const page: ODataPage<T> = { value: json.value ?? (json as unknown as T[]) }
    const nextLink = json['@odata.nextLink']
    if (typeof nextLink === 'string' && nextLink) page.nextLink = resolveNextLink(nextLink, url)
    if (typeof json['@odata.count'] === 'number') page.count = json['@odata.count']
    return page
  }

  async function odataGet<T>(entity: string, params?: Record<string, string>, opts?: ODataGetOptions): Promise<T[]> {
    const maxRows = opts?.maxRows
    if (maxRows !== undefined && !(Number.isInteger(maxRows) && maxRows > 0)) {
      throw new RangeError(`odataGet maxRows must be a positive integer (got ${maxRows})`)
    }
    const overLimit = () =>
      new RangeError(`OData collection '${entity}' has more than ${maxRows} rows (maxRows); read it with odataGetPage or narrow the query`)

    let url = collectionUrl(entity, params)
    const seen = new Set<string>([url])
    let page = await getPage<T>(url, opts)
    const rows = [...page.value]
    if (maxRows !== undefined && rows.length > maxRows) throw overLimit()
    while (page.nextLink) {
      if (seen.has(page.nextLink)) {
        throw new Error(`OData nextLink repeats an already-read page (${page.nextLink}); the collection cannot be completed`)
      }
      url = page.nextLink
      seen.add(url)
      page = await getPage<T>(url, opts)
      rows.push(...page.value)
      if (maxRows !== undefined && rows.length > maxRows) throw overLimit()
    }
    return rows
  }

  function odataGetPage<T>(entity: string, params?: Record<string, string>, opts?: ODataRequestOptions): Promise<ODataPage<T>> {
    return getPage<T>(collectionUrl(entity, params), opts)
  }

  async function odataGetNextPage<T>(nextLink: string, opts?: ODataRequestOptions): Promise<ODataPage<T>> {
    return getPage<T>(resolveNextLink(nextLink, odataUrl('')), opts)
  }

  async function odataGetById<T>(entity: string, id: string, opts?: ODataRequestOptions): Promise<T> {
    return exchange(opts, async () => {
      const res = await client.get(`${odataUrl(entity)}(${id})`, transport(opts))
      await throwIfError(res, opts)
      const entityJson = await res.json<T>()
      // 단건 응답은 ETag 를 헤더로도 준다 — 본문에 `@odata.etag` 가 없으면 헤더 값을 실어 `etagOf` 한 길로 읽게 한다.
      const header = res.headers.get('ETag')
      if (header && typeof entityJson === 'object' && entityJson !== null && !etagOf(entityJson)) {
        (entityJson as Record<string, unknown>)['@odata.etag'] = header
      }
      return entityJson
    })
  }

  async function odataCount(entity: string, filter?: Record<string, unknown>, opts?: ODataRequestOptions): Promise<number> {
    return exchange(opts, async () => {
      const qs = buildQuery({ filter, top: 0, count: true })
      const res = await client.get(`${odataUrl(entity)}${qs}`, transport(opts))
      await throwIfError(res, opts)
      const json = await res.json<{ '@odata.count'?: number }>()
      return json['@odata.count'] ?? 0
    })
  }

  /**
   * 쓰기 실패를 사용자에게 알린 뒤 그대로 다시 던진다.
   *
   * 🔴**이 서비스의 통지 축은 «쓰기 ↔ 읽기» 이지 «odata ↔ api» 가 아니다.** 조회
   * (`odataGet`·`odataGetById`·`odataCount`·`apiGet`·`fetchRaw`)는 어느 쪽도 통지하지
   * 않는다 — 화면이 비어 있는 것 자체가 신호이고, 목록 조회마다 토스트를 띄우면 읽을 수
   * 없다. 쓰기는 **결과가 화면에 안 보일 수 있으므로** 통지한다: 서버가 409 와 사유를
   * 돌려줘도 아무 일도 일어나지 않은 화면과 구별되지 않는다.
   *
   * ⚠**401 은 제외한다** — `onUnauthorized` 가 이미 안내하므로 토스트가 겹친다.
   *
   * ⚠성공 토스트는 **`odata*` 쓰기에만** 있다. `api*` 는 임의의 RPC(상태 전이·발행·업로드)를
   * 태우는 경로라 «저장되었습니다» 같은 문구를 우리가 지어낼 수 없다 — 실패 메시지는 서버가
   * 주므로 어느 엔드포인트에서나 뜻이 통하지만, 성공 문구는 그렇지 않다.
   */
  async function notifyingWrite<T>(run: () => Promise<T>, opts?: ODataRequestOptions): Promise<T> {
    try {
      return await run()
    } catch (e) {
      // 사용자가 버린 요청(취소)은 실패가 아니다 — 알리지 않는다.
      if (opts?.signal?.aborted) throw e
      if (notifyError && !(e instanceof ApiError && e.status === 401)) {
        notifyError(e instanceof Error ? e.message : messages.requestFailed)
        if (typeof e === 'object' && e !== null) notifiedFailures.add(e)
      }
      throw e
    }
  }

  async function odataPostQuiet<T>(entity: string, body: Partial<T>, opts?: ODataRequestOptions): Promise<T> {
    return exchange(opts, async () => {
      const res = await client.post(odataUrl(entity), normalizeBody(body), transport(opts))
      await throwIfError(res, opts)
      const result = await res.json<T>()
      mutated({ method: 'POST', source: 'odata', target: entity })
      return result
    })
  }

  async function odataPost<T>(entity: string, body: Partial<T>, opts?: ODataRequestOptions): Promise<T> {
    return notifyingWrite(async () => {
      const result = await odataPostQuiet<T>(entity, body, opts)
      notifySuccess?.(messages.saved)
      return result
    }, opts)
  }

  async function odataPatchQuiet<T>(entity: string, id: string, body: Partial<T>, opts?: ODataRequestOptions): Promise<void> {
    return exchange(opts, async () => {
      const res = await client.patch(`${odataUrl(entity)}(${id})`, normalizeBody(body), transport(opts))
      await throwIfError(res, opts)
      mutated({ method: 'PATCH', source: 'odata', target: entity, id })
    })
  }

  async function odataPatch<T>(entity: string, id: string, body: Partial<T>, opts?: ODataRequestOptions): Promise<void> {
    return notifyingWrite(async () => {
      await odataPatchQuiet<T>(entity, id, body, opts)
      notifySuccess?.(messages.updated)
    }, opts)
  }

  async function odataDeleteQuiet(entity: string, id: string, opts?: ODataRequestOptions): Promise<void> {
    return exchange(opts, async () => {
      const res = await client.delete(`${odataUrl(entity)}(${id})`, transport(opts))
      await throwIfError(res, opts)
      mutated({ method: 'DELETE', source: 'odata', target: entity, id })
    })
  }

  async function odataDelete(entity: string, id: string, opts?: ODataRequestOptions): Promise<void> {
    return notifyingWrite(async () => {
      await odataDeleteQuiet(entity, id, opts)
      notifySuccess?.(messages.deleted)
    }, opts)
  }

  async function apiGet<T>(path: string, opts?: ODataRequestOptions): Promise<T> {
    // 쿼리스트링이 붙은 path 지원(`endpoint?x=1`).
    const [p, ...q] = path.split('?')
    const url = q.length ? `${apiUrl(p)}?${q.join('?')}` : apiUrl(p)
    return exchange(opts, async () => {
      const res = await client.get(url, transport(opts))
      await throwIfError(res, opts)
      return parseJsonBody<T>(res)
    })
  }

  async function apiPostQuiet<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T> {
    return exchange(opts, async () => {
      const res = await client.post(apiUrl(path), body ?? {}, transport(opts))
      await throwIfError(res, opts)
      const result = await parseJsonBody<T>(res)
      mutated({ method: 'POST', source: 'api', target: path })
      return result
    })
  }

  async function apiPost<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T> {
    return notifyingWrite(() => apiPostQuiet<T>(path, body, opts), opts)
  }

  async function apiPutQuiet<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T> {
    return exchange(opts, async () => {
      const res = await client.put(apiUrl(path), body ?? {}, transport(opts))
      await throwIfError(res, opts)
      const result = await parseJsonBody<T>(res)
      mutated({ method: 'PUT', source: 'api', target: path })
      return result
    })
  }

  async function apiPut<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T> {
    return notifyingWrite(() => apiPutQuiet<T>(path, body, opts), opts)
  }

  async function apiPatchQuiet<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T> {
    return exchange(opts, async () => {
      const res = await client.patch(apiUrl(path), body ?? {}, transport(opts))
      await throwIfError(res, opts)
      const result = await parseJsonBody<T>(res)
      mutated({ method: 'PATCH', source: 'api', target: path })
      return result
    })
  }

  async function apiPatch<T>(path: string, body?: unknown, opts?: ODataRequestOptions): Promise<T> {
    return notifyingWrite(() => apiPatchQuiet<T>(path, body, opts), opts)
  }

  async function apiDeleteQuiet<T = void>(path: string, opts?: ODataRequestOptions): Promise<T> {
    return exchange(opts, async () => {
      const res = await client.delete(apiUrl(path), transport(opts))
      await throwIfError(res, opts)
      const result = await parseJsonBody<T>(res)
      mutated({ method: 'DELETE', source: 'api', target: path })
      return result
    })
  }

  async function apiDelete<T = void>(path: string, opts?: ODataRequestOptions): Promise<T> {
    return notifyingWrite(() => apiDeleteQuiet<T>(path, opts), opts)
  }

  async function fetchRaw(url: string, opts?: Pick<ODataRequestOptions, 'signal' | 'headers'>): Promise<HttpResponse> {
    return exchange(opts, () => rawClient.get(url, transport(opts)))
  }

  return {
    odataUrl,
    apiUrl,
    odataGet,
    odataGetPage,
    odataGetNextPage,
    odataGetById,
    odataCount,
    odataPostQuiet,
    odataPost,
    odataPatchQuiet,
    odataPatch,
    odataDeleteQuiet,
    odataDelete,
    apiGet,
    apiPost,
    apiPostQuiet,
    apiPut,
    apiPutQuiet,
    apiPatch,
    apiPatchQuiet,
    apiDelete,
    apiDeleteQuiet,
    fetchRaw,
    sourceDefaults: {
      baseUrl,
      onUnauthorized: (response: Response) => {
        if (response.status === 401) config.onUnauthorized?.(401)
      },
      ...(config.fetch ? { fetcher: config.fetch } : {}),
    },
    ApiError,
  }
}
