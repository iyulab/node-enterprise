/**
 * 쿠키 세션 인증 클라이언트 팩토리.
 *
 * 여러 소비앱이 동일하게 재작성하던 `fetchMe`/`login`/`logout` 흐름을 범용 primitive 로 승격.
 * **원시 `fetch`** 를 쓴다(HttpClient 의 401 인터셉터를 의도적으로 우회) — `fetchMe` 의 401 이 곧
 * "미인증" 신호이고, 이 신호가 로그인 게이트를 구동하기 때문.
 *
 * 세션 조회의 답은 **셋**이다 — 인증됨 · 미인증(서버가 401 로 «아니다» 라고 답함) · 모름(5xx·네트워크
 * 실패처럼 답을 못 받음). «모름» 을 «미인증» 으로 접으면 서버가 잠깐 내려간 순간 로그인된 사용자가 로그인
 * 화면으로 가므로, `fetchMe` 는 셋을 가르고 «모름» 에는 권한 store 를 건드리지 않는다.
 *
 * 사용자/자격증명 형태는 앱이 제네릭 타입으로 정의한다(라이브러리는 URL 을 호출만).
 * 권한 추출기(`getPermissions`)를 주면 `fetchMe`/`login` 성공 시 자동으로 권한 store 를 갱신한다.
 *
 * @example
 * interface User { Id: string; Permissions: string[] }
 * const auth = createAuthClient<User, { Username: string; Password: string }>({
 *   meUrl: '/api/auth/me', loginUrl: '/api/auth/login', logoutUrl: '/api/auth/logout',
 *   getPermissions: (u) => u.Permissions,   // → 성공 시 defaultPermissionStore 자동 set
 *   messages: { invalidCredentials: '사용자명 또는 비밀번호가 올바르지 않습니다.' },
 * })
 * const session = await auth.fetchMe()
 * if (session.status === 'anonymous') showLogin()          // 미인증 — 로그인 게이트
 * else if (session.status === 'unknown') showOffline(session.error)  // 모름 — 화면 유지 · 재시도
 */
import { ApiError, type ServerMessages } from '../data/ODataService'
import { parseBody, readErrorEnvelope, showsServerMessage } from '../data/error-envelope'
import { messages as registry } from '../helpers/messages'
import { defaultPermissionStore, type PermissionStore } from './permissions'

export interface AuthClientMessages {
  /** 401 로그인 실패 */
  invalidCredentials: string
  /** 기타 로그인 실패(non-401) 폴백 — 서버 메시지가 없을 때 */
  loginFailed: string
  /** 세션 조회가 2xx·401 이 아닌 답을 받았을 때의 폴백 — 서버 메시지가 없을 때 */
  sessionCheckFailed: string
  /** 로그아웃이 2xx·401 이 아닌 답을 받았을 때의 폴백 — 서버 메시지가 없을 때 */
  logoutFailed: string
  /** 응답을 받지 못함(네트워크·오프라인) */
  networkError: string
  /** 2xx 응답의 본문을 읽지 못함 */
  invalidResponse: string
  /** 호출자의 `signal` 이 요청을 끊음 */
  canceled: string
}

/**
 * 한 호출에만 적용되는 옵션.
 * - `signal`: 이 호출을 끊을 표준 신호(`fetch` 의 `signal` 과 같다) — 서버가 오래 답하지 않을 때 시간 예산을 걸거나,
 *   화면을 떠나며 지난 요청을 버리는 자리. 끊겨도 **던지지 않는다**: `fetchMe` 는 `{ status: 'unknown' }`,
 *   `login`·`logout` 은 `{ ok: false }` 이고, `error.status` 는 `0`, `error.cause` 는 `signal.reason` 이다.
 *   끊긴 호출은 권한 store 를 건드리지 않는다.
 */
export interface AuthRequestOptions {
  signal?: AbortSignal
}

/**
 * 세션 조회 결과 — `status` 로 가른다.
 * - `authenticated`: 2xx 로 사용자를 받았다.
 * - `anonymous`: 서버가 401 로 «세션 없음» 이라 답했다. 로그인 화면으로 보낼 자리.
 * - `unknown`: 답을 못 받았다(401 이 아닌 비-2xx · 네트워크 실패 · 읽을 수 없는 본문). 세션이 있는지
 *   모르므로 로그인 화면으로 보내지 말고 «닿지 못함» 을 알린 뒤 재시도할 자리. `error.status` 는 응답이 없던
 *   실패에서 `0` 이다.
 */
export type SessionState<TUser> =
  | { status: 'authenticated'; user: TUser }
  | { status: 'anonymous' }
  | { status: 'unknown'; error: ApiError }

/**
 * 로그인 결과 — 실패에도 `error`(`status`·`code`·`details`)가 실려, 401(자격 증명) · 429(시도 제한) ·
 * 서버 거절 코드(예: 403 `password-change-required`)로 화면을 가를 수 있다. `message` 는 사용자 대면 문구다.
 * 응답이 없던 실패의 `error.status` 는 `0` 이다.
 */
export type LoginResult<TUser> =
  /** `user` 는 세션 사용자(`loginUser` 가 정한 곳에서) · `body` 는 로그인 응답 본문 그대로(토큰 봉투 등 — 서버 계약이라 `unknown`). */
  | { ok: true; user: TUser; body: unknown }
  | { ok: false; message: string; error: ApiError }

/**
 * 로그아웃 결과 — 쿠키 세션에서 로그아웃의 효과는 **서버가 세션을 끊는 것** 이다. 그래서 «답을 못 받음» 은 실패다:
 * 그때 쿠키는 살아 있고, 화면이 «로그아웃됨» 으로 서면 공용 단말에서 다음 사람이 그 세션을 이어받는다.
 * - `ok: true`: 2xx, 또는 401(세션이 이미 없다는 서버의 답).
 * - `ok: false`: 그 밖의 답 · 네트워크 실패. 화면은 머무르고 `message` 를 알린다. `error.status` 는 응답이 없던
 *   실패에서 `0` 이다.
 */
export type LogoutResult =
  | { ok: true }
  | { ok: false; message: string; error: ApiError }

export interface AuthClientConfig<TUser> {
  /** 현재 세션 조회 URL (GET) */
  meUrl: string
  /** 로그인 URL (POST, 자격증명을 JSON 바디로) */
  loginUrl: string
  /** 로그아웃 URL (POST) */
  logoutUrl: string
  /** 상대 URL 앞에 붙일 오리진(기본 '' = same-origin). */
  baseUrl?: string
  /** fetch credentials 모드(기본 'same-origin' — 쿠키 세션). */
  credentials?: RequestCredentials
  /**
   * 요청을 보내는 함수(기본: 전역 `fetch`) — 화면과 다른 오리진의 서버에 토큰으로 로그인하는 앱이 이 클라이언트의 전송만 바꾼다.
   * 토큰 · 갱신은 앱의 정책이다. `createODataService` 의 `fetch` 와 같은 모양이라 함수 하나를 함께 쓴다.
   */
  fetch?: (input: string, init: RequestInit) => Promise<Response>
  /** 사용자 대면 문구. 지정한 키만 쓰고, 나머지는 패키지 로캘 레지스트리(`messages` — 영어 · 한국어 내장)를 따른다. */
  messages?: Partial<AuthClientMessages>
  /**
   * 서버 거절 문장을 보이는 규칙(기본 `'always'`) — 데이터 서비스의 같은 설정과 같은 뜻이다(`ServerMessages`).
   * `'domain-codes'` 면 상태 이름뿐인 코드(`Forbidden` 등)의 문장 대신 각 동작의 로캘 문구를 쓴다.
   * `extractLoginError` 를 주면 로그인 실패 문장은 그것이 정한다.
   */
  serverMessages?: ServerMessages
  /**
   * 로그인 실패(non-401) 응답 바디에서 사용자 대면 메시지 추출. 기본: OData 봉투 `error.message` →
   * `message` → `Message`. `error.code`·`error.details` 는 이 함수와 무관하게 `LoginResult.error` 에 실린다.
   */
  extractLoginError?: (body: unknown) => string | undefined
  /**
   * user 에서 권한 코드 배열을 추출. 지정하면 «인증됨» 에서 권한 store 를 갱신하고, «미인증»·성공한 `logout` 에서
   * 비운다(실패한 로그아웃은 세션이 살아 있으므로 건드리지 않는다). «모름» 에는 건드리지 않는다(마지막으로 알던 권한이 남고, 처음이면 store 는 계속 «모름»).
   */
  getPermissions?: (user: TUser) => string[]
  /** 권한 자동 갱신 대상 store(기본: `defaultPermissionStore`). */
  permissionStore?: PermissionStore
  /**
   * 로그인에 성공한 뒤 세션 사용자를 어디서 얻는가.
   * - `'body'`(기본): 로그인 응답 본문이 곧 세션 사용자(`me` 와 같은 모양)인 서버.
   * - `'me'`: 로그인 뒤 `meUrl` 로 다시 묻는다 — 로그인 응답이 봉투(`{ Success, User, Token }`)처럼 세션 사용자 모양이 아닌
   *   서버. 쿠키 세션에서 세션 사용자의 정본은 `me` 라 `LoginResult.user` 의 타입과 권한(`getPermissions`)이 그것을 따른다.
   *   그 조회가 «인증됨» 이 아니면 로그인은 실패로 돌아온다(쿠키가 서지 않은 것이다).
   */
  loginUser?: 'body' | 'me'
}

export interface AuthClient<TUser, TCredentials> {
  /** 현재 세션 조회. 던지지 않는다 — 결과는 `SessionState` 의 셋 중 하나다. */
  fetchMe(options?: AuthRequestOptions): Promise<SessionState<TUser>>
  /** 로그인. 던지지 않는다. 성공 시 권한 store 자동 갱신(getPermissions 지정 시). */
  login(credentials: TCredentials, options?: AuthRequestOptions): Promise<LoginResult<TUser>>
  /** 로그아웃. 던지지 않는다 — 결과는 `LogoutResult`. 성공 시에만 권한 store 자동 clear(getPermissions 지정 시). */
  logout(options?: AuthRequestOptions): Promise<LogoutResult>
}

/** 실패 본문을 읽는다 — JSON 이면 파싱한 값, 아니면 텍스트, 비었으면 undefined(`ApiError.body` 의 규칙). */
async function readBody(res: Response): Promise<unknown> {
  return parseBody(await res.text().catch(() => ''))
}

/**
 * 실패 응답을 `ApiError` 로. 메시지는 `pickMessage`(소비자 추출기)가 있으면 그 결과, 없으면 서버 문장(`policy` —
 * 200자를 넘으면 쓰지 않는다). 둘 다 없으면 `fallback`.
 */
async function failureFrom(
  res: Response,
  fallback: string,
  policy: ServerMessages | undefined,
  pickMessage?: (body: unknown) => string | undefined,
): Promise<ApiError> {
  const body = await readBody(res)
  const { rawMessage, code, details } = readErrorEnvelope(body)
  const picked = pickMessage
    ? pickMessage(body)
    : showsServerMessage(rawMessage, code, res.status, policy) ? rawMessage : undefined
  return new ApiError(picked || fallback, res.status, { code, details, body })
}

export function createAuthClient<TUser, TCredentials = Record<string, unknown>>(
  config: AuthClientConfig<TUser>,
): AuthClient<TUser, TCredentials> {
  // 문구는 쓸 때 읽는다 — 클라이언트를 만든 뒤의 `Locale.set()` 도 따른다.
  const own = config.messages
  const messages: AuthClientMessages = {
    get invalidCredentials() { return own?.invalidCredentials ?? registry.text('authInvalidCredentials') },
    get loginFailed() { return own?.loginFailed ?? registry.text('authLoginFailed') },
    get sessionCheckFailed() { return own?.sessionCheckFailed ?? registry.text('authSessionCheckFailed') },
    get logoutFailed() { return own?.logoutFailed ?? registry.text('authLogoutFailed') },
    get networkError() { return own?.networkError ?? registry.text('authNetworkError') },
    get invalidResponse() { return own?.invalidResponse ?? registry.text('authInvalidResponse') },
    get canceled() { return own?.canceled ?? registry.text('authCanceled') },
  }
  const policy = config.serverMessages
  const credentials: RequestCredentials = config.credentials ?? 'same-origin'
  const baseUrl = config.baseUrl ?? ''
  const send = (input: string, init: RequestInit) => (config.fetch ?? fetch)(input, init)
  const store = config.permissionStore ?? defaultPermissionStore
  const url = (u: string) => (baseUrl && u.startsWith('/') ? `${baseUrl}${u}` : u)

  /** 응답을 받지 못한 실패 — 호출자가 끊었으면 `canceled`, 아니면 `networkError`(원인은 `cause`). */
  const noAnswer = (signal: AbortSignal | undefined, cause: unknown): ApiError =>
    signal?.aborted
      ? new ApiError(messages.canceled, 0, { cause: signal.reason })
      : new ApiError(messages.networkError, 0, { cause })

  const syncPermissions = (user: TUser | null) => {
    if (!config.getPermissions) return
    if (user) store.set(config.getPermissions(user))
    else store.clear()
  }

  async function fetchMe(options?: AuthRequestOptions): Promise<SessionState<TUser>> {
    const signal = options?.signal
    let res: Response
    try {
      res = await send(url(config.meUrl), { credentials, signal })
    } catch (cause) {
      return { status: 'unknown', error: noAnswer(signal, cause) }
    }
    if (res.status === 401) {
      syncPermissions(null)
      return { status: 'anonymous' }
    }
    if (!res.ok) {
      return { status: 'unknown', error: await failureFrom(res, messages.sessionCheckFailed, policy) }
    }
    let user: TUser
    try {
      user = (await res.json()) as TUser
    } catch (cause) {
      // 본문을 읽는 중에 끊긴 것은 «읽을 수 없는 응답» 이 아니다.
      if (signal?.aborted) return { status: 'unknown', error: noAnswer(signal, cause) }
      return { status: 'unknown', error: new ApiError(messages.invalidResponse, res.status) }
    }
    syncPermissions(user)
    return { status: 'authenticated', user }
  }

  async function login(cred: TCredentials, options?: AuthRequestOptions): Promise<LoginResult<TUser>> {
    const signal = options?.signal
    let res: Response
    try {
      res = await send(url(config.loginUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials,
        body: JSON.stringify(cred),
        signal,
      })
    } catch (cause) {
      const error = noAnswer(signal, cause)
      return { ok: false, message: error.message, error }
    }
    if (!res.ok) {
      // 401 은 자격 증명 문구로 고정한다 — 서버 문장(«Unauthorized» 등)보다 사용자에게 맞는 말이다.
      const error =
        res.status === 401
          ? await failureFrom(res, messages.invalidCredentials, policy, () => messages.invalidCredentials)
          : await failureFrom(res, messages.loginFailed, policy, config.extractLoginError)
      return { ok: false, message: error.message, error }
    }
    const body = parseBody(await res.text().catch(() => ''))
    if (signal?.aborted) {
      const error = noAnswer(signal, signal.reason)
      return { ok: false, message: error.message, error }
    }
    if (config.loginUser === 'me') {
      // 세션 사용자의 정본은 `me` — 권한도 그 조회가 갱신한다.
      const session = await fetchMe({ signal })
      if (session.status === 'authenticated') return { ok: true, user: session.user, body }
      const error = session.status === 'unknown' ? session.error : new ApiError(messages.invalidResponse, res.status, { body })
      return { ok: false, message: error.message, error }
    }
    if (typeof body !== 'object' || body === null) {
      const error = new ApiError(messages.invalidResponse, res.status, { body })
      return { ok: false, message: error.message, error }
    }
    const user = body as TUser
    syncPermissions(user)
    return { ok: true, user, body }
  }

  async function logout(options?: AuthRequestOptions): Promise<LogoutResult> {
    const signal = options?.signal
    let res: Response
    try {
      res = await send(url(config.logoutUrl), { method: 'POST', credentials, signal })
    } catch (cause) {
      const error = noAnswer(signal, cause)
      return { ok: false, message: error.message, error }
    }
    if (!res.ok && res.status !== 401) {
      const error = await failureFrom(res, messages.logoutFailed, policy)
      return { ok: false, message: error.message, error }
    }
    syncPermissions(null)
    return { ok: true }
  }

  return { fetchMe, login, logout }
}
