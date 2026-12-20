import test from 'node:test'

import assert from 'node:assert/strict'

import { DatabaseSync } from 'node:sqlite'

import { createHash, randomBytes } from 'node:crypto'

import { Ledger } from '../worker/guard.mjs'

import { serve } from '../worker/service.mjs'

import { sample } from '../public/js/demo.js'
const root = 'https://tastescope-steam.example.workers.dev'
const origin = 'https://jerryvon39.github.io'
const site = origin + '/TasteScope/'
const OP = 'https://steamcommunity.com/openid/login'
const uid = '76561198000000001'
const owner = '76561198000000002'
const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
function setup(t, owned, options = {}) {
  const { visibility = 3, recent = { total_count: 0 } } = options
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const ledger = new Ledger({
    exec(sql, ...params) {
      const rows = db.prepare(sql).all(...params)
      return { toArray: () => rows }
    },
  })
  let clock = 1700000000
  const guard = Object.fromEntries(
    ['reserve', 'issue', 'consume'].map((name) => [name, (...args) => ledger[name](...args, clock)]),
  )
  const env = {
    TOKEN_KEY: randomBytes(48).toString('hex'),
    STEAM_API_KEY: 'private-key-placeholder',
    STEAM_KEY_OWNER_ID: owner,
    SITE_URL: site,
  }
  const calls = []
  let verified = true
  async function upstream(url, options) {
    calls.push(url)
    assert.equal(options.redirect, 'manual')
    if (url === OP) {
      assert.equal(options.body.get('openid.mode'), 'check_authentication')
      return new Response(`ns:http://specs.openid.net/auth/2.0\nis_valid:${verified}\n`)
    }
    const target = new URL(url)
    if (target.hostname === 'store.steampowered.com')
      return Response.json({ 1: { data: { genres: [{ description: '冒险' }] } } })
    assert.ok([env.STEAM_API_KEY, env.STEAM_GUEST_API_KEY].includes(target.searchParams.get('key')))
    if (target.pathname.includes('ResolveVanityURL'))
      return Response.json({ response: { success: 1, steamid: uid } })
    assert.ok(!target.pathname.includes('GetFriendList'))
    assert.equal(target.searchParams.get('steamids') || target.searchParams.get('steamid'), uid)
    const data = url.includes('GetPlayerSummaries')
      ? { players: [{ steamid: uid, personaname: 'Player', communityvisibilitystate: visibility }] }
      : url.includes('GetOwnedGames')
        ? owned ?? {
            games: [
              { appid: 1, name: 'A', playtime_forever: 120 },
              { appid: 2, name: 'B', playtime_forever: 0 },
            ],
          }
        : recent
    return Response.json({ response: data })
  }
  async function req(path, options = {}) {
    const request = new Request(root + path, options)
    const res = await serve(request, env, guard, upstream)
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
    return res
  }
  function post(path, data = {}, token = '', from = origin, ip = '192.0.2.1') {
    const body = JSON.stringify(data)
    return req(path, {
      method: 'POST',
      headers: {
        Origin: from,
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(body)),
        'CF-Connecting-IP': ip,
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body,
    })
  }
  async function begin() {
    const res = await req('/start?challenge=' + challenge)
    assert.equal(res.status, 303)
    const login = new URL(res.headers.get('location'))
    assert.equal(login.origin + login.pathname, OP)
    const back = login.searchParams.get('openid.return_to')
    const cookie = res.headers.get('set-cookie').split(';')[0]
    const ident = 'https://steamcommunity.com/openid/id/' + uid
    const fields = {
      mode: 'id_res',
      ns: 'http://specs.openid.net/auth/2.0',
      op_endpoint: OP,
      claimed_id: ident,
      identity: ident,
      return_to: back,
      signed: 'return_to,identity,claimed_id,response_nonce,assoc_handle,op_endpoint',
      sig: 'test',
      assoc_handle: 'fake',
      response_nonce: new Date().toISOString().slice(0, 19) + 'Z' + crypto.randomUUID(),
    }
    return async (changes = {}, cookies = cookie) => {
      const u = new URL(back)
      for (const [k, v] of Object.entries({ ...fields, ...changes }))
        u.searchParams.set('openid.' + k, v)
      const callback = await req(u.pathname + u.search, { headers: { Cookie: cookies } })
      const location = callback.headers.get('Location')
      const dest = new URL(location)
      assert.equal(dest.origin + dest.pathname, site)
      if (dest.hash === '#steam-failed')
        assert.match(
          dest.search,
          /^\?auth_error=(cookie|expired|rate|assertion|replayed|signature|service|provider-(?:network|[0-9]{3}))$/,
        )
      else assert.equal(dest.search, '')
      return new URL(location).hash
    }
  }
  async function code() {
    const link = await (await begin())()
    assert.ok(link.startsWith('#steam-code='))
    assert.ok(!link.includes(uid))
    return link.split('=')[1]
  }
  async function login() {
    const r = await post('/exchange', { code: await code(), verifier })
    assert.equal(r.status, 200)
    return (await r.json()).token
  }
  return {
    req,
    post,
    begin,
    code,
    login,
    calls,
    ledger,
    db,
    env,
    reject: () => {
      verified = false
    },
    advance(n) {
      clock += n
    },
  }
}
test('Steam 异常数量不生成完整库或补全凭证', async (t) => {
  for (const fields of [{ game_count: 0 }, { game_count: null }, { game_count: 1, total_count: 2 }]) {
    const f = setup(t, { ...fields, games: [{ appid: 1, playtime_forever: 5 }] })
    const result = await (await f.post('/summary', {}, await f.login())).json()
    assert.equal(result.games, null)
    assert.equal(result.ticket, null)
    assert.ok(result.warnings.length)
  }
})

test('official OpenID, verifier binding, Steam, ticket isolation, logout', async (t) => {
  const f = setup(t)
  const code = await f.code()
  assert.equal((await f.post('/exchange', { code, verifier: 'wrong' })).status, 401)
  const { token } = await (await f.post('/exchange', { code, verifier })).json()
  assert.ok(token && !token.includes(uid))
  assert.equal((await f.post('/exchange', { code, verifier })).status, 401)
  assert.equal((await f.post('/summary', { q: 'other' }, token)).status, 403)
  const report = await (await f.post('/summary', {}, token)).json()
  assert.equal(report.games[0].minutes, 120)
  assert.equal(JSON.stringify(report).includes(f.env.STEAM_API_KEY), false)
  const body = { ticket: report.ticket, id: 1 }
  assert.deepEqual((await (await f.post('/genres', body, token)).json()).genres, ['冒险'])
  assert.equal((await f.post('/genres', { ...body, id: 2 }, token)).status, 403)
  assert.equal((await f.post('/genres', body, await f.login())).status, 403)
  assert.equal((await f.post('/logout', {}, token)).status, 200)
  assert.equal((await f.post('/summary', {}, token)).status, 401)
  const saved = JSON.stringify(f.db.prepare('SELECT * FROM leases').all())
  for (const value of [token, code, verifier, uid, f.env.STEAM_API_KEY])
    assert.ok(!saved.includes(value))
})
test('bad OpenID data, cookie, nonce replay and rejected signatures', async (t) => {
  const f = setup(t),
    cb = await f.begin()
  for (const changes of [
    { return_to: origin },
    { identity: 'other' },
    { op_endpoint: origin },
    { signed: 'identity' },
    { response_nonce: '2000-01-01T00:00:00Z111' },
  ]) {
    assert.equal(await cb(changes), '#steam-failed')
  }
  assert.equal(await cb({}, ''), '#steam-failed')
  assert.equal(f.calls.length, 0)
  assert.match(await cb(), /^#steam-code=/)
  assert.equal(await cb(), '#steam-failed')
  f.reject()
  assert.equal(await (await f.begin())(), '#steam-failed')
})
test('CORS, personal Steam routes require login and service secrets', async (t) => {
  const f = setup(t)
  assert.equal(
    (await f.req('/summary', { method: 'OPTIONS', headers: { Origin: origin } })).headers.get(
      'access-control-allow-origin',
    ),
    origin,
  )
  assert.equal((await f.post('/summary', {}, '', 'https://other.test')).status, 403)
  assert.equal((await f.post('/summary')).status, 401)
  delete f.env.STEAM_API_KEY
  assert.equal((await f.post('/summary')).status, 503)
  assert.equal(f.calls.length, 0)
})

test('Connection diagnostics use an independent quota and no Steam calls', async (t) => {
  const f = setup(t)
  assert.equal((await f.post('/probe', { q: 'user' })).status, 400)
  assert.equal((await f.post('/probe', {}, 'unexpected')).status, 400)
  assert.equal((await f.post('/probe', {}, '', 'https://other.test')).status, 403)
  for (let i = 0; i < 10; i++) {
    const probe = await f.post('/probe')
    assert.deepEqual(await probe.json(), { ok: true, probe: true, configured: true, guest: true })
  }
  const limited = await f.post('/probe')
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('Retry-After'), '60')
  assert.equal(f.calls.length, 0)
  assert.equal((await f.post('/guest-summary', { q: uid })).status, 200)
})

test('Pausing guest access blocks outstanding tickets without affecting login', async (t) => {
  const f = setup(t)
  const guest = await (await f.post('/guest-summary', { q: uid })).json()
  f.env.STEAM_GUEST_ENABLED = '0'
  assert.equal((await (await f.post('/probe')).json()).guest, false)
  assert.equal((await f.post('/guest-summary', {q: uid})).status, 503)
  assert.equal((await f.post('/guest-genres', {ticket:guest.ticket,id:1})).status, 503)
  assert.equal((await f.post('/summary', {}, await f.login())).status, 200)
  delete f.env.STEAM_GUEST_ENABLED
  f.env.STEAM_GUEST_API_KEY = 'unpaired'
  assert.equal((await f.post('/guest-summary', {q:uid})).status, 503)
})

test('Optional tool identity prevents self lookup and fallback if a dedicated key disappears', async (t) => {
  const f = setup(t)
  f.env.STEAM_TOOL_ACCOUNT_ID=uid
  assert.equal((await f.post('/guest-summary',{q:uid})).status,503)
  f.env.STEAM_GUEST_OWNER_ID=uid
  f.env.STEAM_GUEST_API_KEY='tool'
  assert.equal((await f.post('/guest-summary',{q:'Example'})).status,403)
  assert.equal(f.calls.length,1)
  delete f.env.STEAM_GUEST_OWNER_ID
  delete f.env.STEAM_GUEST_API_KEY
  assert.equal((await f.post('/guest-summary',{q:uid})).status,503)
  assert.equal(f.calls.length,1)
})

test('Guest aliases resolve before target throttling. Tickets are scoped to source and public top games', async (t) => {
  const f = setup(t, undefined, {recent: { games: [
    {appid: 1, playtime_2weeks: 10}, {appid: 55, name: 'unlisted', playtime_2weeks: 9},
  ]}})
  const res = await f.post('/guest-summary', {q:'https://steamcommunity.com/id/Example/?l=english'})
  assert.equal(res.status, 200)
  const report = await res.json()
  assert.equal(report.guest, true)
  assert.equal(report.id, uid)
  assert.equal(report.recent.length, 1)
  assert.ok(!JSON.stringify(report).includes('unlisted'))
  assert.equal(f.calls.length, 4)
  const repeat = await f.post('/guest-summary', {q:uid}, '', origin, '192.0.2.2')
  assert.equal(repeat.status, 429)
  assert.equal(repeat.headers.get('Retry-After'), '10')
  assert.equal(f.calls.length, 4)
  const data = {ticket:report.ticket,id:1}
  assert.equal((await f.post('/guest-genres', data)).status, 200)
  assert.equal((await f.post('/guest-genres', {...data,id:2})).status, 403)
  assert.equal((await f.post('/guest-genres', data, '', origin, '192.0.2.2')).status, 403)
  const session = await f.login()
  assert.equal((await f.post('/genres', data, session)).status, 403)
  const self = await (await f.post('/summary', {}, session)).json()
  assert.equal((await f.post('/guest-genres', {...data,ticket:self.ticket})).status, 403)
  assert.equal((await f.post('/guest-summary', {q:uid}, session)).status, 400)
  const stored = JSON.stringify(f.db.prepare('SELECT * FROM leases').all())
  for (const s of [uid, owner, '192.0.2.1', 'Example', report.ticket]) assert.ok(!stored.includes(s))
})

test('Guest validation: single account, fixed domains and fail closed when owner missing', async (t) => {
  const f = setup(t)
  for (const q of [null, ' ', ['test'], 'Alice,Bob', 'https://other.test/id/example',
    'https://steamcommunity.com/profiles/abc', '00000000000000000', 'a'.repeat(65)]) {
    assert.equal((await f.post('/guest-summary', {q})).status, 400)
  }
  assert.equal((await f.post('/guest-summary', {q:uid, id:owner})).status, 400)
  assert.equal((await f.post('/guest-summary', {q:uid}, '', 'https://example.com')).status, 403)
  delete f.env.STEAM_KEY_OWNER_ID
  assert.equal((await f.post('/guest-summary', {q:uid})).status, 503)
  assert.equal(f.calls.length, 0)
})

test('Guest queries use the same visibility checks for the key owner and other accounts', async (t) => {
  for (const reader of [uid, owner]) {
    const f = setup(t)
    f.env.STEAM_KEY_OWNER_ID = reader
    const result = await f.post('/guest-summary', { q: uid })
    assert.equal(result.status, 200)
    assert.equal((await result.json()).games[0].id, 1)
    assert.equal(f.calls.length, 3)
    assert.ok(f.calls.every((url) => !url.includes('GetFriendList')))
    const costs = f.db.prepare("SELECT value FROM leases WHERE key GLOB 'guest-hour:*'").all()
    assert.deepEqual(costs.map((r) => r.value), [3])
    const hidden = setup(t, undefined, { visibility: 2 })
    hidden.env.STEAM_KEY_OWNER_ID = reader
    assert.equal((await hidden.post('/guest-summary', { q: uid })).status, 403)
    assert.equal(hidden.calls.length, 1)
  }
})

test('Guest visibility: refuse private profiles and unavailable libraries', async (t) => {
  for (const [q, options, games, status] of [
    [uid, {visibility:1}, undefined, 403],
    [uid, {}, {}, 403], [uid, {}, {game_count:1,games:[]}, 502],
  ]) {
    const f = setup(t, games, options)
    const response = await f.post('/guest-summary', {q})
    assert.equal(response.status, status)
    assert.ok(!Object.hasOwn(await response.json(),'games'))
    assert.ok(!f.calls.some((url)=>url.includes('RecentlyPlayed')))
  }
  const empty = setup(t, {game_count:0})
  assert.deepEqual((await (await empty.post('/guest-summary', {q:uid})).json()).games, [])
  const hidden = setup(t, {game_count:1,games:[{appid:3}]})
  const report = await (await hidden.post('/guest-summary', {q:uid})).json()
  assert.equal(report.games[0].minutes, null)
  assert.equal(report.ticket, null)
  const dual = setup(t)
  dual.env.STEAM_GUEST_API_KEY = 'secondary'
  dual.env.STEAM_GUEST_OWNER_ID = uid
  assert.equal((await dual.post('/guest-summary', {q:uid})).status,200)
  assert.ok(dual.calls.every((url) => url.includes('secondary')))
})

test('Guest quotas share IPv6 /64 and total budget, protect authenticated capacity', async (t) => {
  const f = setup(t)
  const query = (n) => f.post('/guest-summary', {q:uid}, '', origin, '2001:db8:1:2::' + n)
  for (let i=1;i<=4;i++) {
    assert.equal((await query(i)).status,200)
    f.advance(11)
  }
  const count = f.calls.length
  assert.equal((await query(5)).status,429)
  assert.equal(f.calls.length,count)
  f.advance(61)
  f.db.prepare("UPDATE leases SET value=45000 WHERE key GLOB 'guest-hour:*'").run()
  assert.equal((await query(6)).status,429)
  const token = await f.login()
  assert.equal((await f.post('/summary', {}, token)).status,200)
  f.db.prepare("UPDATE leases SET value=89999 WHERE key GLOB 'hour:*'").run()
  assert.equal((await f.post('/summary', {}, token)).status,429)
})
test('Guest daily, target and shared quotas expire independently', async (t) => {
  const f = setup(t)
  const at = 1700000000
  const reserve = (ip, time) => f.ledger.reserve({action:'guest-summary', cost:4, ip}, time).wait
  for (let i=0;i<40;i++) assert.equal(reserve('A',at+i*61),0)
  assert.ok(reserve('A',at+40*61)>80000)
  assert.equal(reserve('A',at+86400),0)
  for (let i=0;i<59;i++) assert.equal(reserve('other'+i,at+86400),0)
  assert.equal(reserve('over',at+86400),60)
  const lookup=(i)=>f.ledger.reserve({action:'guest-target',user:'same',ip:'ip'+i},at+i*11).wait
  for(let i=0;i<4;i++) assert.equal(lookup(i),0)
  assert.equal(lookup(4),16)
  const store = (ip) => f.ledger.reserve({action:'guest-genres',ip},at).wait
  for(let i=0;i<36;i++) assert.equal(store('store'),0)
  assert.equal(store('store'),60)
  assert.equal(store('other-store'),0)
})

test('Guest store ticket expires after 15 minutes',async(t)=>{
  const f=setup(t)
  const start=Date.now()
  t.mock.method(Date,'now',()=>start)
  const data=await (await f.post('/guest-summary',{q:uid})).json()
  Date.now.mock.mockImplementation(()=>start+901000)
  assert.equal((await f.post('/guest-genres',{ticket:data.ticket,id:1})).status,403)
})

test('per-account quota and expiring session', async (t) => {
  const f = setup(t),
    token = await f.login()
  for (let i = 0; i < 5; i++) assert.equal((await f.post('/summary', {}, token)).status, 200)
  assert.equal((await f.post('/summary', {}, token)).status, 429)
  f.advance(61)
  assert.equal((await f.post('/summary', {}, token)).status, 200)
  f.advance(3600)
  assert.equal((await f.post('/summary', {}, token)).status, 401)
})
test('example account fields exclude comments, signatures and credentials', () => {
  const a = sample('steam'),
    b = sample('bangumi')
  assert.equal(a.id, 'Hoshinagi_Shijima')
  assert.equal(b.id, 'hoshinagi')
  assert.equal(b.items.length, b.total)
  for (const row of b.items)
    assert.deepEqual(Object.keys(row).sort(), ['id', 'rate', 'score', 'tags', 'title', 'type', 'year'])
  for (const row of [...a.games, ...a.recent])
    assert.ok(Object.keys(row).every((k) => ['id', 'title', 'minutes', 'recent', 'genres'].includes(k)))
  for (const profile of [a, b])
    assert.ok(!('sign' in profile || 'ticket' in profile || 'avatar' in profile))
})
