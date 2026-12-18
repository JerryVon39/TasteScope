// GitHub Pages 静态环境。Bangumi 直连，Steam 只使用构建时指定的 Worker。
export const pages = true
const worker = '' // configured during Pages build
const enabled =
  Boolean(worker) &&
  location.origin === 'https://jerryvon39.github.io' &&
  ['/TasteScope/', '/TasteScope/index.html'].includes(location.pathname)
let session = ''
const verifierKey = 'tastescope:steam:proof'
const encode = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
async function steamRequest(action, body, signal) {
  if (!enabled) throw Error('当前未开启 Steam 在线服务，请导入 JSON。')
  const headers = { 'Content-Type': 'application/json' }
  if (session) headers.Authorization = 'Bearer ' + session
  const r = await fetch(worker + '/' + action, {
    method: 'POST',
    body: JSON.stringify(body),
    headers,
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
  })
  const data = await r.json()
  if (!r.ok || data.ok !== true) {
    if (r.status === 401) session = ''
    const err = Error(data.error || 'Steam 服务暂时不可用。')
    err.status = r.status
    if (r.status === 429) err.wait = delaySeconds(r.headers.get('Retry-After'))
    throw err
  }
  return data
}
export async function health() {
  const info = {
    version: '3.0.0',
    pages: true,
    local: false,
    public: enabled,
    steam: enabled,
    logged_in: false,
  }
  if (!enabled) return info
  const match = /^#steam-(code=(.*)|failed|cancel)$/.exec(location.hash)
  if (!match) return info
  history.replaceState(null, '', location.pathname + '#steam')
  try {
    const verifier = sessionStorage.getItem(verifierKey)
    sessionStorage.removeItem(verifierKey)
    if (!match[2] || !verifier || match[2].length > 4096) throw Error()
    const result = await steamRequest(
      'exchange',
      { code: match[2], verifier },
      AbortSignal.timeout(15000),
    )
    if (!result.token) throw Error()
    session = result.token
    info.logged_in = true
    info.notice = 'Steam 登录成功，点击“生成我的报告”开始查询。'
  } catch {
    info.notice =
      match[1] === 'cancel'
        ? '已取消登录。'
        : 'Steam 验证失败或凭证已超时，请重新登录。也可以导入 JSON。'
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
    cover: text(sub.images?.small, null),
    ...subject(sub),
  }
}
function delaySeconds(v) {
  if (!v) return 60
  const n = /^\d+$/.test(v) ? Number(v) : Math.ceil((Date.parse(v) - Date.now()) / 1000)
  return Number.isFinite(n) ? Math.min(86400, Math.max(1, n)) : 60
}
async function get(path, signal) {
  const res = await fetch(base + path, {
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) {
    const error = Error(
      {
        404: '未找到用户或条目，请检查账号。',
        429: 'Bangumi 请求过于频繁，请稍后继续。',
        403: 'Bangumi 拒绝了访问，请稍后再试或使用 Python 本地版。',
      }[res.status] || `Bangumi 暂时无法访问（${res.status}）。`,
    )
    error.status = res.status
    if (res.status === 429) error.wait = delaySeconds(res.headers.get('Retry-After'))
    throw error
  }
  return object(await res.json())
}
export async function request(path, payload, signal) {
  const { q, offset } = payload
  if (enabled && path === 'steam/summary') return steamRequest('summary', {}, signal)
  if (enabled && path === 'steam/genres')
    return steamRequest('genres', { ticket: payload.ticket, id: payload.id }, signal)

  if (path === 'bangumi/profile') {
    const user = await get(`users/${username(q)}`, signal)
    const id = String(int(user.id))
    return {
      id,
      name: text(user.nickname, q),
      username: text(user.username, id),
      source: 'api.bgm.tv',
      avatar: text(user.avatar?.medium, null),
      sign: text(user.sign),
    }
  }
  if (path === 'bangumi/collections') {
    const page = await get(
      `users/${username(q)}/collections?subject_type=2&limit=50&offset=${int(offset, 0, 49999)}`,
      signal,
    )
    if (!Array.isArray(page.data) || page.data.length > 50) invalid()
    return { total: int(page.total, 0), items: page.data.map(collection) }
  }
  if (path === 'bangumi/subject' && /^[1-9]\d{0,9}$/.test(q))
    return subject(await get(`subjects/${q}`, signal))
  throw Error('静态版不支持此操作。')
}
