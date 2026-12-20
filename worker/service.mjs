import { bangumiPath, fetchBangumi } from './bangumi.mjs'

// 独立于 Cloudflare 运行时，以便在 Node 中用模拟 Steam 响应做端到端校验。
const OP = 'https://steamcommunity.com/openid/login'
const NS = 'http://specs.openid.net/auth/2.0'
const cookie = '__Host-ts-login'
const enc = new TextEncoder()
const now = () => Math.floor(Date.now() / 1000)
const pack = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
const unpack = (value) =>
  Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
const random = (n) => crypto.getRandomValues(new Uint8Array(n))
const hash = async (value) =>
  pack(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value))))
class Problem extends Error {
  constructor(status, message, wait = 0) {
    super(message)
    this.status = status
    this.wait = wait
  }
}
function check(ok, status = 401, message = '登录验证未通过，请重新登录。') {
  if (!ok) throw new Problem(status, message)
}
async function seal(key, purpose, values, ttl) {
  const iv = random(12)
  const body = enc.encode(JSON.stringify({ ...values, exp: now() + ttl }))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(purpose) },
    key,
    body,
  )
  return pack(new Uint8Array([...iv, ...new Uint8Array(encrypted)]))
}
async function open(key, purpose, token, status = 401) {
  try {
    if (!token || token.length > 4096) throw Error()
    const bytes = unpack(token)
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: enc.encode(purpose) },
      key,
      bytes.slice(12),
    )
    const result = JSON.parse(new TextDecoder().decode(decrypted))
    if (result.exp <= now()) throw Error()
    return result
  } catch {
    throw new Problem(status, '凭证已失效，请重新登录或查询。')
  }
}
function redirect(url, value, ttl = 0) {
  return new Response(null, {
    status: 303,
    headers: {
      Location: url,
      'Set-Cookie': `${cookie}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${ttl}`,
    },
  })
}
function steamLogin(origin, state) {
  const params = new URLSearchParams({
    'openid.ns': NS,
    'openid.mode': 'checkid_setup',
    'openid.return_to': `${origin}/callback?state=${state}`,
    'openid.realm': origin + '/',
    'openid.identity': NS + '/identifier_select',
    'openid.claimed_id': NS + '/identifier_select',
  })
  return OP + '?' + params
}
// 只返回预定义的错误分类，绝不将断言、Cookie 或上游响应转发给页面。
class LoginError extends Error {}
async function verify(url, login, fetcher) {
  const params = url.searchParams
  const field = (k) => params.get('openid.' + k) || ''
  check(new Set(params.keys()).size === params.size && params.get('state') === login.state)
  check(field('mode') === 'id_res' && field('op_endpoint') === OP && field('ns') === NS)
  check(field('return_to') === `${url.origin}/callback?state=${login.state}`)
  const id = /^https:\/\/steamcommunity\.com\/openid\/id\/([0-9]{17})$/.exec(field('claimed_id'))
  check(id && field('identity') === id[0] && field('sig') && field('assoc_handle'))
  const signed = new Set(field('signed').split(','))
  check(
    ['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce', 'assoc_handle'].every((k) =>
      signed.has(k),
    ),
  )
  const nonce = field('response_nonce')
  check(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z[!-~]{1,235}$/.test(nonce) &&
      Math.abs(Date.parse(nonce.slice(0, 20)) - Date.now()) <= 300000,
  )
  const body = new URLSearchParams([...params].filter(([k]) => k.startsWith('openid.')))
  body.set('openid.mode', 'check_authentication')
  // workerd 当前兼容日期不支持 redirect: error。只处理固定地址的直接响应。
  let response, text
  try {
    response = await fetcher(OP, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    })
    text = await response.text()
  } catch {
    throw new LoginError('provider-network')
  }
  if (response.status !== 200) throw new LoginError('provider-' + response.status)
  const valid = text.split(/\r?\n/).filter((v) => v.startsWith('is_valid:'))
  if (valid.length !== 1 || valid[0] !== 'is_valid:true') throw new LoginError('signature')
  return { uid: id[1], nonce: await hash(nonce) }
}
const duration = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null)
function games(result) {
  if (!result) return null
  const counts = ['game_count', 'total_count'].filter((key) => Object.hasOwn(result, key))
  if (result.games == null && counts.length && counts.every((key) => result[key] === 0)) return []
  if (!Array.isArray(result.games) || counts.some((key) => result[key] !== result.games.length))
    return null
  const seen = new Set(),
    rows = []
  for (const g of result.games) {
    if (!Number.isSafeInteger(g?.appid) || g.appid <= 0 || seen.has(g.appid)) return null
    seen.add(g.appid)
    rows.push({
      id: g.appid,
      title: typeof g.name === 'string' ? g.name : String(g.appid),
      minutes: duration(g.playtime_forever),
      recent: duration(g.playtime_2weeks),
    })
  }
  return rows
}
async function summary(uid, secret, fetcher) {
  async function call(method, opts) {
    const u = new URL('https://api.steampowered.com/' + method + '/')
    u.search = new URLSearchParams({ ...opts, key: secret })
    const res = await fetcher(u.href, { redirect: 'manual', signal: AbortSignal.timeout(12000) })
    if (res.status === 429) throw new Problem(429, 'Steam 正在限流，请稍后重试。', 60)
    check(res.ok, 502, 'Steam 暂时无法访问。')
    return (await res.json()).response
  }
  const [profile, owned, recent] = await Promise.allSettled([
    call('ISteamUser/GetPlayerSummaries/v2', { steamids: uid }),
    call('IPlayerService/GetOwnedGames/v1', {
      steamid: uid,
      include_appinfo: 'true',
      include_played_free_games: 'true',
    }),
    call('IPlayerService/GetRecentlyPlayedGames/v1', { steamid: uid }),
  ])
  if (profile.status === 'rejected') throw profile.reason
  const p = profile.value?.players?.[0]
  check(p?.steamid === uid && typeof p.personaname === 'string', 502, '未能获取当前账号的资料。')
  const data = {
    id: uid,
    name: p.personaname,
    avatar: p.avatarfull,
    created: duration(p.timecreated),
    country: p.loccountrycode,
    games: games(owned.value),
    recent: games(recent.value),
    warnings: [],
  }
  for (const [k, title, field] of [
    ['games', '游戏库', 'minutes'],
    ['recent', '近期记录', 'recent'],
  ]) {
    if (!data[k]) data.warnings.push(title + '不可用，请检查 Steam 游戏详情隐私设置或稍后重试。')
    else if (data[k].some((g) => g[field] == null))
      data.warnings.push(title + '存在缺失时长，仅统计可见记录。')
  }
  return data
}
async function storeMetadata(appid, fetcher, ctx) {
  const url = `https://store.steampowered.com/api/appdetails?appids=${appid}&l=zh-cn`
  const cache = globalThis.caches?.default
  const cacheKey = url + '&tastescope=store-metadata-v2'
  const cached = await cache?.match(cacheKey)
  if (cached) return cached.json()
  const res = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
  if (res.status === 429) throw new Problem(429, 'Steam 商店限流，请稍后再试。', 60)
  if (!res.ok) return { genres: [], appType: null, cover: null }
  const data = (await res.json())[appid]?.data
  const tags = Array.isArray(data?.genres) ? data.genres : []
  const genres = [...new Set(tags.map((t) => t?.description).filter((s) => typeof s === 'string' && s))]
  const appType = typeof data?.type === 'string' ? data.type : null
  const cover = typeof data?.header_image === 'string' ? data.header_image : null
  const result = { genres, appType, cover }
  if ((genres.length || appType || cover) && cache)
    ctx.waitUntil(
      cache
        .put(cacheKey, Response.json(result, { headers: { 'Cache-Control': 'public, max-age=604800' } }))
        .catch(() => {}),
    )
  return result
}
async function execute(req, env, guard, fetcher, ctx) {
  const site = new URL(env.SITE_URL)
  const url = new URL(req.url)
  const action = url.pathname.slice(1)
  if (action.startsWith('bangumi/')) {
    check(req.headers.get('Origin') === site.origin, 403, '来源无效。')
    check(req.method === 'GET', 405, '请求方法不允许。')
    const path = bangumiPath(url)
    check(path, 400, 'Bangumi 请求格式错误。')
    // Reuse the deployment secret for keyed rate-limit identifiers.
    check(env.TOKEN_KEY?.length >= 40, 503, 'Bangumi 备用线路尚未配置。')
    const ip = await hash(
      'bangumi:' + env.TOKEN_KEY + ':' + (req.headers.get('CF-Connecting-IP') || 'local'),
    )
    const { wait } = await guard.reserve({ ip, action: 'bangumi' })
    if (wait) throw new Problem(429, 'Bangumi 备用线路请求过于频繁。', wait)
    return fetchBangumi(path, fetcher, req.signal)
  }
  const navigation = ['start', 'callback'].includes(action)
  if (req.method === 'GET' && action === 'health')
    return Response.json({ ok: true, configured: Boolean(env.STEAM_API_KEY && env.TOKEN_KEY) })
  check(
    ['start', 'callback', 'exchange', 'logout', 'summary', 'genres'].includes(action),
    404,
    '资源不存在。',
  )
  check(req.method === (navigation ? 'GET' : 'POST'), 405, '请求方法不允许。')
  check(env.STEAM_API_KEY && env.TOKEN_KEY?.length >= 40, 503, 'Steam 服务尚未配置。')
  check(url.href.length <= 8192, 400, '请求过长。')
  const key = await crypto.subtle.importKey(
    'raw',
    await crypto.subtle.digest('SHA-256', enc.encode('token:' + env.TOKEN_KEY)),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  )
  const ip = await hash('ip:' + env.TOKEN_KEY + ':' + (req.headers.get('CF-Connecting-IP') || 'local'))
  async function reserve(action, session) {
    const r = await guard.reserve({
      ip,
      action,
      session: session?.sid,
      user: session ? await hash('user:' + env.TOKEN_KEY + ':' + session.uid) : null,
    })
    if (r.invalid) throw new Problem(401, '登录已失效。')
    if (r.wait) throw new Problem(429, '请求过于频繁，请稍后再试。', r.wait)
  }
  if (action === 'start') {
    const challenge = url.searchParams.get('challenge')
    check(/^[a-zA-Z0-9_-]{43}$/.test(challenge || ''), 400, '请从 TasteScope 开始登录。')
    await reserve('login')
    const state = pack(random(24))
    return redirect(
      steamLogin(url.origin, state),
      await seal(key, 'login', { challenge, state }, 600),
      600,
    )
  }
  if (action === 'callback') {
    await reserve('callback')
    const token = req.headers
      .get('Cookie')
      ?.split(/;\s*/)
      .find((v) => v.startsWith(cookie + '='))
      ?.slice(cookie.length + 1)
    if (!token) throw new LoginError('cookie')
    const login = await open(key, 'login', token).catch(() => {
      throw new LoginError('expired')
    })
    if (url.searchParams.get('openid.mode') === 'cancel') return redirect(site + '#steam-cancel', '')
    const { uid, nonce } = await verify(url, login, fetcher)
    if (!(await guard.issue(nonce))) throw new LoginError('replayed')
    const code = await seal(key, 'grant', { challenge: login.challenge, uid, nonce }, 90)
    return redirect(site + '#steam-code=' + code, '')
  }
  check(req.headers.get('Origin') === site.origin, 403, '来源无效。')
  check(req.headers.get('content-type')?.split(';')[0] === 'application/json', 415, '请使用 JSON。')
  const size = Number(req.headers.get('content-length') ?? NaN)
  check(Number.isFinite(size) && size <= 8192, 413, '请求过大。')
  let data
  try {
    data = await req.json()
  } catch {
    throw new Problem(400, '数据格式错误。')
  }
  check(data && typeof data === 'object' && !Array.isArray(data), 400, '数据格式错误。')
  if (action === 'exchange') {
    await reserve(action)
    const grant = await open(key, 'grant', data.code)
    check(typeof data.verifier === 'string' && (await hash(data.verifier)) === grant.challenge)
    const sid = pack(random(24))
    check(await guard.consume(grant.nonce, sid))
    return Response.json({ ok: true, token: await seal(key, 'session', { uid: grant.uid, sid }, 3600) })
  }
  const session = await open(
    key,
    'session',
    req.headers.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1],
  )
  check(!Object.hasOwn(data, 'q'), 403, '仅可查询本人账号。')
  await reserve(action, session)
  if (action === 'logout') return Response.json({ ok: true })
  if (action === 'summary') {
    const result = await summary(session.uid, env.STEAM_API_KEY, fetcher)
    const ids = (result.games || [])
      .filter((g) => g.minutes > 0)
      .sort((a, b) => b.minutes - a.minutes)
      .slice(0, 30)
      .map((g) => g.id)
    result.ticket = ids.length ? await seal(key, 'games', { sid: session.sid, ids }, 1800) : null
    return Response.json({ ok: true, ...result })
  }
  const ticket = await open(key, 'games', data.ticket, 403)
  check(ticket.sid === session.sid && ticket.ids.includes(data.id), 403, '游戏不在当前报告范围内。')
  return Response.json({ ok: true, ...(await storeMetadata(data.id, fetcher, ctx)) })
}
export async function serve(req, env, guard, fetcher = fetch, ctx) {
  const origin = new URL(env.SITE_URL).origin
  const allowed = req.headers.get('Origin') === origin
  let res
  try {
    if (req.method === 'OPTIONS') res = new Response(null, { status: allowed ? 204 : 403 })
    else res = await execute(req, env, guard, fetcher, ctx)
  } catch (error) {
    if (new URL(req.url).pathname === '/callback') {
      const reason =
        error instanceof LoginError
          ? error.message
          : error instanceof Problem
            ? error.status === 429
              ? 'rate'
              : 'assertion'
            : 'service'
      res = redirect(env.SITE_URL + '?auth_error=' + reason + '#steam-failed', '')
    } else {
      const issue =
        error instanceof Problem ? error : new Problem(502, '上游服务暂时不可用，请稍后重试。')
      res = Response.json({ ok: false, error: issue.message }, { status: issue.status })
      if (issue.wait) res.headers.set('Retry-After', String(issue.wait))
    }
  }
  if (allowed) {
    res.headers.set('Access-Control-Allow-Origin', origin)
    res.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    res.headers.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')
    res.headers.set('Access-Control-Expose-Headers', 'Retry-After')
    res.headers.set('Access-Control-Max-Age', '600')
  }
  res.headers.set('Vary', 'Origin')
  res.headers.set('Cache-Control', 'private, no-store')
  res.headers.set('Referrer-Policy', 'no-referrer')
  res.headers.set('X-Content-Type-Options', 'nosniff')
  res.headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  return res
}
