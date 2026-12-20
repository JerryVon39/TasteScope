// Use the configured workerd compatibility date. Fake only the Steam network boundary.
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { randomBytes, createHash } = require('node:crypto')
const { resolve } = require('node:path')
const { readFileSync } = require('node:fs')
const test = require('node:test')
const assert = require('node:assert/strict')
const config = JSON.parse(readFileSync('worker/wrangler.jsonc', 'utf8'))
const root = 'https://tastescope-steam.example.workers.dev'
const site = config.vars.SITE_URL
const uid = '76561198000000001'
const op = 'https://steamcommunity.com/openid/login'

test('workerd verifies OpenID and fetches the complete report without following redirects', async (t) => {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const calls = []
  let redirect = false
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: config.name,
          compatibilityDate: config.compatibility_date,
          compatibilityFlags: config.compatibility_flags || [],
          modules: ['index', 'guard', 'service', 'bangumi'].map((name) => ({
            type: 'ESModule',
            path: resolve('worker/' + name + '.mjs'),
          })),
          bindings: {
            TOKEN_KEY: randomBytes(48).toString('hex'),
            STEAM_API_KEY: 'mock-only',
            STEAM_KEY_OWNER_ID: uid,
            SITE_URL: site,
          },
          durableObjects: { GUARD: { className: 'Guard', useSQLite: true } },
          outboundService: async (req) => {
            const url = new URL(req.url)
            calls.push(url.hostname)
            if (url.hostname === 'lain.bgm.tv') {
              assert.equal(req.method, 'GET')
              assert.equal(req.headers.get('Cookie'), null)
              assert.equal(req.headers.get('Authorization'), null)
              assert.equal(url.search, '')
              assert.match(url.pathname, /^\/pic\/cover\/c\/1e\/41\//)
              if (url.pathname.endsWith('2.jpg')) return Response.redirect('https://elsewhere.test/')
              if (url.pathname.endsWith('3.jpg')) return Response.json({})
              if (url.pathname.endsWith('4.jpg'))
                return new Response(new Uint8Array(1048577), {
                  headers: { 'Content-Type': 'image/jpeg' },
                })
              assert.equal(url.pathname, '/pic/cover/c/1e/41/294135_OGgCz.jpg')
              return new Response(new Uint8Array([255, 216, 255, 217]), {
                headers: { 'Content-Type': 'image/jpeg', 'Set-Cookie': 'ignored=1' },
              })
            }
            if (url.hostname === 'api.bgm.tv') {
              assert.equal(req.method, 'GET')
              assert.equal(req.headers.get('Cookie'), null)
              assert.equal(req.headers.get('Authorization'), null)
              assert.match(req.headers.get('User-Agent'), /TasteScope/)
              if (url.pathname.endsWith('/limited'))
                return new Response(null, { status: 429, headers: { 'Retry-After': '92' } })
              if (url.pathname.endsWith('/redirect'))
                return Response.redirect('https://elsewhere.test/invalid')
              return Response.json({ id: 42, username: 'demo' })
            }
            if (req.url === op) {
              if (redirect) return Response.redirect('https://elsewhere.test/invalid', 302)
              const form = new URLSearchParams(await req.text())
              if (form.get('openid.mode') !== 'check_authentication')
                return new Response('invalid', { status: 400 })
              return new Response('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n')
            }
            if (url.hostname === 'store.steampowered.com')
              return Response.json({ 34: { data: { genres: [{ description: '冒险' }] } } })
            if (url.hostname !== 'api.steampowered.com' || url.searchParams.get('key') !== 'mock-only')
              return new Response('invalid', { status: 403 })
            assert.ok(!url.pathname.includes('GetFriendList'))
            if (url.pathname.includes('ResolveVanityURL'))
              return Response.json({ response: { steamid: uid, success: 1 } })
            const response = url.pathname.includes('GetPlayer')
              ? { players: [{ steamid: uid, personaname: 'Demo', communityvisibilitystate: 3 }] }
              : url.pathname.includes('OwnedGames')
                ? { game_count: 1, games: [{ appid: 34, name: 'demo', playtime_forever: 60 }] }
                : { total_count: 0 }
            return Response.json({ response })
          },
        },
      ],
    }),
  )
  t.after(() => mf.dispose())
  async function login() {
    const res = await mf.dispatchFetch(root + '/start?challenge=' + challenge, { redirect: 'manual' })
    assert.equal(res.status, 303)
    const back = new URL(res.headers.get('location')).searchParams.get('openid.return_to')
    const cookie = res.headers.get('set-cookie').split(';')[0]
    const ident = 'https://steamcommunity.com/openid/id/' + uid
    const fields = {
      ns: 'http://specs.openid.net/auth/2.0',
      mode: 'id_res',
      op_endpoint: op,
      claimed_id: ident,
      identity: ident,
      return_to: back,
      response_nonce: new Date().toISOString().slice(0, 19) + 'Z' + randomBytes(10).toString('hex'),
      assoc_handle: 'test',
      signed: 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
      sig: 'test',
    }
    const u = new URL(back)
    for (const [k, v] of Object.entries(fields)) u.searchParams.set('openid.' + k, v)
    const r = await mf.dispatchFetch(u.href, { redirect: 'manual', headers: { Cookie: cookie } })
    assert.equal(r.status, 303)
    return new URL(r.headers.get('location'))
  }
  const req = (p, data, auth = {}) =>
    mf.dispatchFetch(root + '/' + p, {
      method: 'POST',
      headers: { Origin: new URL(site).origin, 'Content-Type': 'application/json', ...auth },
      body: JSON.stringify(data),
    })
  const probe = await req('probe', {})
  assert.equal(probe.status, 200)
  assert.equal((await probe.json()).guest, true)
  assert.equal(calls.length, 0)
  const secondary = 'https://alternate.example.test'
  const preflight = await mf.dispatchFetch(secondary + '/probe', {
    method: 'OPTIONS',
    headers: {
      Origin: new URL(site).origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), new URL(site).origin)
  const guest = await req('guest-summary', { q: 'steamcommunity.com/id/Demo' })
  assert.equal(guest.status, 200)
  const publicReport = await guest.json()
  assert.equal(publicReport.games[0].minutes, 60)
  assert.equal((await req('guest-genres', { ticket: publicReport.ticket, id: 34 })).status, 200)
  assert.equal((await req('guest-summary', { q: uid })).status, 429)
  const other = await mf.dispatchFetch(secondary + '/guest-summary', {
    method: 'POST',
    headers: { Origin: new URL(site).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: uid }),
  })
  assert.equal(other.status, 429)
  assert.ok(Number(other.headers.get('Retry-After')) > 0)
  const { hash } = await login()
  assert.match(hash, /^#steam-code=/)
  const exchange = await req('exchange', { code: hash.split('=')[1], verifier })
  assert.equal(exchange.status, 200)
  const auth = { Authorization: 'Bearer ' + (await exchange.json()).token }
  const report = await req('summary', {}, auth)
  assert.equal(report.status, 200)
  const { games, ticket } = await report.json()
  assert.equal(games[0].minutes, 60)
  const genres = await req('genres', { ticket, id: 34 }, auth)
  assert.deepEqual((await genres.json()).genres, ['冒险'])
  assert.equal((await req('logout', {}, auth)).status, 200)
  assert.equal((await req('summary', {}, auth)).status, 401)
  redirect = true
  const failed = await login()
  assert.equal(failed.hash, '#steam-failed')
  assert.equal(failed.searchParams.get('auth_error'), 'provider-302')
  assert.ok(!calls.includes('elsewhere.test'))

  const bgm = (path, init = {}) =>
    mf.dispatchFetch(root + '/bangumi/' + path, {
      headers: { Origin: new URL(site).origin, Cookie: 'private', Authorization: 'private' },
      ...init,
    })
  const template = await bgm('users/demo')
  const cover = await bgm('cover/1e/41/294135_OGgCz.jpg')
  assert.equal(cover.status, 200)
  assert.equal(cover.headers.get('Content-Type'), 'image/jpeg')
  assert.equal(cover.headers.get('Set-Cookie'), null)
  assert.equal(cover.headers.get('Access-Control-Allow-Origin'), new URL(site).origin)
  assert.deepEqual([...new Uint8Array(await cover.arrayBuffer())], [255, 216, 255, 217])
  for (const id of [2, 3, 4]) assert.equal((await bgm('cover/1e/41/' + id + '.jpg')).status, 502)
  assert.equal(template.status, 200)
  assert.equal(template.headers.get('Access-Control-Allow-Origin'), new URL(site).origin)
  assert.deepEqual(await template.json(), { id: 42, username: 'demo' })
  const limited = await bgm('users/limited')
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('Retry-After'), '92')
  assert.equal((await bgm('users/redirect')).status, 502)
  assert.ok(!calls.includes('elsewhere.test'))
  const called = calls.length
  for (const path of [
    'cover/1e/41/1.jpg?url=https://elsewhere.test',
    'cover/1e/41/1.svg',
    'cover/1e/41/1%2F2.jpg',
    'users/abc?url=https://elsewhere.test',
    'search/subject',
    'users/demo/collections?subject_type=2&limit=50&offset=50000',
  ])
    assert.equal((await bgm(path)).status, 400)
  assert.equal((await bgm('users/demo', { method: 'POST' })).status, 405)
  assert.equal((await bgm('users/demo', { headers: { Origin: 'https://elsewhere.test' } })).status, 403)
  assert.equal(calls.length, called)
})
