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
const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
function setup(t, owned) {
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
    assert.equal(target.searchParams.get('key'), env.STEAM_API_KEY)
    assert.equal(target.searchParams.get('steamids') || target.searchParams.get('steamid'), uid)
    const data = url.includes('GetPlayerSummaries')
      ? { players: [{ steamid: uid, personaname: 'Player' }] }
      : url.includes('GetOwnedGames')
        ? owned ?? {
            games: [
              { appid: 1, name: 'A', playtime_forever: 120 },
              { appid: 2, name: 'B', playtime_forever: 0 },
            ],
          }
        : { total_count: 0 }
    return Response.json({ response: data })
  }
  async function req(path, options = {}) {
    const request = new Request(root + path, options)
    const res = await serve(request, env, guard, upstream)
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
    return res
  }
  function post(path, data = {}, token = '', from = origin) {
    const body = JSON.stringify(data)
    return req(path, {
      method: 'POST',
      headers: {
        Origin: from,
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(body)),
        Authorization: 'Bearer ' + token,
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
test('CORS, no anonymous Steam access, service secrets required', async (t) => {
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
