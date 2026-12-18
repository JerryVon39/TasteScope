// GitHub Pages 静态环境。仅访问 Bangumi 官方公开 API，不带 Cookie。
export const pages = true
export async function health() {
  return { version: '3.0.0', pages: true, local: false, steam: false, public: false }
}
export async function authRequest() {
  throw Error('静态版不使用账号登录。')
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
export async function request(path, { q, offset }, signal) {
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
