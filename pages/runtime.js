import { probeConnection, steamFetch } from '../public/js/steam-connection.js'
// GitHub Pages 静态环境。备用线路和 Steam 使用构建时指定的 Worker。
export const pages = true
const worker = '' // configured during Pages build
const alternate = '' // optional, another verified origin for the same Worker
const enabled =
  Boolean(worker) &&
  location.origin === 'https://jerryvon39.github.io' &&
  ['/TasteScope/', '/TasteScope/index.html'].includes(location.pathname)
let guestRoute = 'primary'
export function setSteamRoute(route) {
  guestRoute = alternate && ['alternate', 'auto'].includes(route) ? route : 'primary'
}
export function steamTarget(route = guestRoute) {
  if (!enabled) return null
  const second = route === 'alternate' && alternate
  const url = second || worker
  return {
    health: url + '/health',
    probe: url + '/probe',
    label: second ? '访客备用线路' : 'Cloudflare 主线路',
    alternate: Boolean(alternate),
    auto: route === 'auto',
  }
}
async function guestOrigin(signal, record) {
  if (guestRoute !== 'auto') return guestRoute
  // Never replay a query. Only anonymous probes may choose an alternate path.
  for (const route of ['primary', 'alternate']) {
    try {
      const target = steamTarget(route)
      await probeConnection(target, signal, (r) => record?.({ ...r, route: target.label }))
      return route
    } catch (error) {
      signal?.throwIfAborted()
      if (route !== 'primary' || !['network', 'timeout', 'interrupted'].includes(error.category))
        throw error
    }
  }
}
let session = ''
export function requestCover(key, signal) {
  if (!enabled) return null
  return fetch(worker + '/bangumi/cover/' + key, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal,
  })
}
const verifierKey = 'tastescope:steam:proof'
const encode = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
async function steamRequest(action, body, signal, record, reportRoute) {
  if (!enabled) throw Error('当前未开启 Steam 在线服务，请导入 JSON。')
  const headers = { 'Content-Type': 'application/json' }
  const guest = action.startsWith('guest-')
  if (session && !guest) headers.Authorization = 'Bearer ' + session
  try {
    const route =
      action === 'guest-summary'
        ? await guestOrigin(signal, record)
        : action === 'guest-genres' && alternate && reportRoute === 'alternate'
          ? 'alternate'
          : 'primary'
    const baseURL = route === 'alternate' ? alternate : worker
    const result = await steamFetch(
      baseURL + '/' + action,
      {
        method: 'POST',
        body: JSON.stringify(body),
        headers,
        credentials: 'omit',
        signal,
      },
      action,
      record && ((r) => record({ ...r, route: steamTarget(route).label })),
    )
    // A second lookup in the comparison dialog must not change the first report's origin.
    if (action === 'guest-summary') result.guestRoute = route
    return result
  } catch (error) {
    if (error.status === 401 && !guest) session = ''
    throw error
  }
}
export async function health() {
  const info = {
    version: '5.0.0',
    pages: true,
    local: false,
    bangumiRelay: enabled,
    public: enabled,
    steam: enabled,
    steamGuest: enabled,
    logged_in: false,
  }
  if (!enabled) return info
  const match = /^#steam-(code=(.*)|failed|cancel)$/.exec(location.hash)
  if (!match) return info
  const reason = new URLSearchParams(location.search).get('auth_error')
  history.replaceState(null, '', location.pathname + '#steam')
  let verifier
  try {
    verifier = sessionStorage.getItem(verifierKey)
    sessionStorage.removeItem(verifierKey)
  } catch {
    info.notice = '浏览器禁止了标签页临时存储，请允许后重新登录。'
    return info
  }
  if (match[1] === 'cancel') {
    info.notice = '已取消登录。'
  } else if (match[1] === 'failed') {
    const messages = new Map([
      ['cookie', '浏览器未带回登录 Cookie。请允许 Worker 的站点 Cookie 并在同一浏览器登录。'],
      ['expired', '登录已过期，请从本站重新发起登录。'],
      ['assertion', 'Steam 返回的信息与本次登录不一致。请关闭重复登录窗口，重新登录。'],
      ['replayed', '这次登录已被使用，请重新发起登录。'],
      ['signature', 'Steam 未确认本次登录，请重新发起登录。'],
      ['provider-network', '验证服务暂时无法连接 Steam，请稍后重试。'],
      ['rate', '登录请求过于频繁，请等一分钟再试。'],
      ['service', '登录服务暂时不可用，请稍后重试。'],
    ])
    info.notice =
      messages.get(reason) ||
      (/^provider-[0-9]{3}$/.test(reason || '')
        ? 'Steam 验证接口返回 HTTP ' + reason.slice(-3) + '，请稍后重试。'
        : 'Steam 验证失败，请从本站重新发起登录。')
  } else if (!verifier) {
    info.notice = '没有找到本次登录的临时凭证，请在发起登录的同一个标签页完成验证。'
  } else if (!match[2] || match[2].length > 4096) {
    info.notice = '登录回跳信息不完整，请重新登录。'
  } else {
    try {
      const result = await steamRequest(
        'exchange',
        { code: match[2], verifier },
        AbortSignal.timeout(15000),
      )
      if (!result.token) throw Error()
      session = result.token
      info.logged_in = true
      info.notice = 'Steam 登录成功，点击“生成我的报告”开始查询。'
    } catch (e) {
      info.notice =
        e.status === 401
          ? '登录授权码已过期或已使用，请重新登录。'
          : e.status === 429
            ? '请求过于频繁，请等一分钟再登录。'
            : '无法建立查询会话，请检查网络后重试。'
    }
  }
  return info
}
export function loginURLAllowed(url) {
  return enabled && url.origin === worker && url.pathname === '/start'
}
export async function authRequest(action) {
  if (!enabled) throw Error('Steam 在线功能暂不可用。')
  if (action === 'logout') {
    try {
      await steamRequest('logout', {}, AbortSignal.timeout(10000))
    } finally {
      session = ''
    }
    return { ok: true }
  }
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  )
  try {
    sessionStorage.setItem(verifierKey, verifier)
  } catch {
    throw Error('登录需要浏览器允许本标签页的临时存储。')
  }
  return { url: worker + '/start?challenge=' + challenge }
}
const base = 'https://api.bgm.tv/v0/'
const invalid = () => {
  throw Error('Bangumi 返回的数据格式不完整，请稍后再试。')
}
const object = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : invalid())
const text = (x, fallback = '') =>
  x == null || x === '' ? fallback : typeof x === 'string' ? x : invalid()
const int = (x, min = 1, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(x) && x >= min && x <= max ? x : invalid()
function username(q) {
  const match =
    /^(?:(?:https?:\/\/)?(?:bgm\.tv|bangumi\.tv|chii\.in|bangumi\.lol)\/user\/)?([A-Za-z0-9_-]{1,64})\/?$/i.exec(
      q.includes('/') ? q.split(/[?#]/, 1)[0] : q,
    )
  if (!match) throw Error('请输入 Bangumi 用户名、数字 ID 或个人主页链接。')
  return match[1]
}
function subject(data) {
  const sub = object(data)
  const score = sub.score ?? sub.rating?.score ?? 0
  if (!Number.isFinite(score) || score < 0 || score > 10) invalid()
  const tags = sub.tags ?? []
  if (!Array.isArray(tags)) invalid()
  return {
    title: text(sub.name_cn) || text(sub.name, '条目信息不可用'),
    year: text(sub.date).slice(0, 4),
    score,
    ...(Number.isSafeInteger(sub.collection_total) && sub.collection_total > 0
      ? { collectionTotal: sub.collection_total }
      : {}),
    tags: [...new Set(tags.map((t) => text(object(t).name).trim()).filter(Boolean))],
  }
}
function collection(data) {
  const row = object(data),
    sub = object(row.subject ?? {})
  return {
    id: String(int(row.subject_id ?? sub.id)),
    type: int(row.type, 1, 5),
    rate: int(row.rate ?? 0, 0, 10),
    comment: text(row.comment),
    ...(typeof row.updated_at === 'string' ? { collectionUpdatedAt: row.updated_at } : {}),
    cover: text(sub.images?.small, null),
    poster: text(sub.images?.large ?? sub.images?.common, null),
    ...subject(sub),
  }
}
function delaySeconds(v) {
  if (!v) return 60
  const n = /^\d+$/.test(v) ? Number(v) : Math.ceil((Date.parse(v) - Date.now()) / 1000)
  return Number.isFinite(n) ? Math.min(86400, Math.max(1, n)) : 60
}
let preferRelayUntil = 0

async function connect(url, signal, timeout) {
  const deadline = AbortSignal.timeout(timeout)
  const res = await fetch(url, {
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'manual',
    headers: { Accept: 'application/json' },
  })
  // fetch 在收到响应头时即返回。将正文传输也纳入当前线路的超时与切换处理。
  const data = res.ok ? await res.json() : null
  signal?.throwIfAborted()
  return { res, data }
}

async function get(path, signal, mode) {
  signal?.throwIfAborted()
  const relay = worker + '/bangumi/' + path
  const automatic = mode !== 'direct' && mode !== 'relay'
  if (mode === 'relay' && !enabled) throw Error('此站点未启用 Cloudflare 备用线路。')

  let response
  let route = 'direct'
  let switched = false
  if (enabled && (mode === 'relay' || (automatic && Date.now() < preferRelayUntil))) {
    route = 'relay'
  }

  if (route === 'direct') {
    try {
      response = await connect(base + path, signal, enabled && automatic ? 4500 : 12000)
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof SyntaxError) invalid()
      const networkFailure =
        error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error.name)
      if (!enabled || !automatic || !networkFailure)
        throw Error('无法连接 Bangumi 官方接口，请检查网络。')
      route = 'relay'
      switched = true
    }
    if (enabled && automatic && response?.res.status >= 500 && response.res.status < 600) {
      void response.res.body?.cancel().catch(() => {})
      route = 'relay'
      switched = true
    }
  }
  if (route === 'relay') {
    signal?.throwIfAborted()
    try {
      response = await connect(relay, signal, 12000)
    } catch {
      signal?.throwIfAborted()
      preferRelayUntil = 0
      throw Error(
        switched
          ? 'Bangumi 直连和 Cloudflare 备用线路均无法连接。'
          : '无法连接 Bangumi 的 Cloudflare 线路。',
      )
    }
  }

  const { res, data } = response
  if (!res.ok) {
    if (route === 'relay' && res.status >= 500) preferRelayUntil = 0
    const error = Error(
      {
        404: '未找到用户或条目，请检查账号。',
        429: 'Bangumi 请求过于频繁，请稍后继续。',
        403: 'Bangumi 拒绝了访问，请稍后再试。',
      }[res.status] ||
        (res.type === 'opaqueredirect'
          ? 'Bangumi 接口返回了跳转。'
          : `Bangumi 暂时无法访问（${res.status}）。`),
    )
    error.status = res.status
    if (res.status === 429) error.wait = delaySeconds(res.headers.get('Retry-After'))
    throw error
  }
  const payload = object(data)
  if (switched) preferRelayUntil = Date.now() + 60_000
  return { data: payload, route }
}
export async function request(path, payload, signal, record) {
  const { q, offset, mode } = payload
  if (enabled && path === 'steam/guest-summary')
    return steamRequest('guest-summary', { q }, signal, record)
  if (enabled && path === 'steam/guest-genres')
    return steamRequest(
      'guest-genres',
      { ticket: payload.ticket, id: payload.id },
      signal,
      record,
      payload.guestRoute,
    )
  if (enabled && path === 'steam/summary') return steamRequest('summary', {}, signal, record)
  if (enabled && path === 'steam/genres')
    return steamRequest('genres', { ticket: payload.ticket, id: payload.id }, signal, record)

  if (path === 'bangumi/profile') {
    const { data: user, route } = await get(`users/${username(q)}`, signal, mode)
    const id = String(int(user.id))
    return {
      id,
      name: text(user.nickname, q),
      username: text(user.username, id),
      source: 'api.bgm.tv',
      route,
      avatar: text(user.avatar?.medium, null),
      sign: text(user.sign),
    }
  }
  if (path === 'bangumi/collections') {
    const { data: page, route } = await get(
      `users/${username(q)}/collections?subject_type=2&limit=50&offset=${int(offset, 0, 49999)}`,
      signal,
      mode,
    )
    if (!Array.isArray(page.data) || page.data.length > 50) invalid()
    return {
      total: int(page.total, 0),
      items: page.data.slice(0, 50000 - offset).map(collection),
      route,
    }
  }
  if (path === 'bangumi/subject' && /^[1-9]\d{0,9}$/.test(q)) {
    const { data, route } = await get(`subjects/${q}`, signal, mode)
    return { ...subject(data), route }
  }
  throw Error('静态版不支持此操作。')
}
