import test from 'node:test'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { snapshotJSON, parseSteamJSON, readSteamFile } from '../public/js/steam-file.js'

import { request } from '../pages/runtime.js'

import { steamStats } from '../public/js/stats.js'
import { analyzeBadges } from '../public/js/achievements.js'

const relay = 'https://tastescope-steam.test.workers.dev'
async function routedRuntime(t, alternate = '') {
  const source = readFileSync(new URL('../pages/runtime.js', import.meta.url), 'utf8')
  globalThis.location = new URL('https://jerryvon39.github.io/TasteScope/')
  t.after(() => delete globalThis.location)
  return import(
    'data:text/javascript;base64,' +
      Buffer.from(
        source
          .replace(
            '../public/js/steam-connection.js',
            new URL('../public/js/steam-connection.js', import.meta.url).href,
          )
          .replace("const worker = ''", 'const worker = ' + JSON.stringify(relay))
          .replace("const alternate = ''", 'const alternate = ' + JSON.stringify(alternate)) +
          '\n//' +
          t.name,
      ).toString('base64')
  )
}

test('cancelling a direct Bangumi request does not invoke the relay', async (t) => {
  const { request: routedRequest } = await routedRuntime(t)
  const controller = new AbortController()
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    assert.ok(url.startsWith('https://api.bgm.tv/'))
    controller.abort()
    signal.throwIfAborted()
  })
  await assert.rejects(routedRequest('bangumi/profile', { q: 'demo' }, controller.signal), {
    name: 'AbortError',
  })
  assert.equal(fetchMock.mock.calls.length, 1)
})

test('Bangumi 自动线路遇到 503 会尝试备用线路，后续分页沿用备用线路', async (t) => {
  const { request: routedRequest } = await routedRuntime(t)
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => {
    if (!url.startsWith(relay)) return Response.json({}, { status: 503 })
    if (url.includes('/collections')) return Response.json({ data: [], total: 0 })
    return Response.json({ id: 42, username: 'sample' })
  })
  const direct = 'https://api.bgm.tv/v0/users/sample'
  await assert.rejects(routedRequest('bangumi/profile', { q: 'sample', mode: 'direct' }), {
    status: 503,
  })
  const profile = await routedRequest('bangumi/profile', { q: 'sample', mode: 'auto' })
  assert.equal(profile.route, 'relay')
  const page = await routedRequest('bangumi/collections', { q: 'sample', offset: 0, mode: 'auto' })
  assert.equal(page.route, 'relay')
  assert.deepEqual(
    fetchMock.mock.calls.map(({ arguments: [url] }) => url),
    [
      direct,
      direct,
      relay + '/bangumi/users/sample',
      relay + '/bangumi/users/sample/collections?subject_type=2&limit=50&offset=0',
    ],
  )
})

test('Bangumi 直连接收响应体超时会切换线路，手动直连和主动取消除外', async (t) => {
  const runtime = await routedRuntime(t)
  const controller = new AbortController()
  const lookup = (mode) => runtime.request('bangumi/profile', { q: 'sample', mode }, controller.signal)
  let cancel = false
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url.startsWith(relay) ? 'relay' : 'direct')
    if (url.startsWith(relay)) return Response.json({ id: 42 })
    return new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode('{'))
          if (cancel) controller.abort()
          stream.error(new DOMException('body stalled', 'TimeoutError'))
        },
      }),
    )
  })
  await assert.rejects(lookup('direct'))
  assert.equal((await lookup('auto')).route, 'relay')
  cancel = true
  await assert.rejects(lookup('direct'), { name: 'AbortError' })
  assert.deepEqual(calls, ['direct', 'direct', 'relay', 'direct'])
})

test('Bangumi 自动线路保留 401、403、404 和 429，不转发同一请求', async (t) => {
  const { request: routedRequest } = await routedRuntime(t)
  let status
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({}, { status, headers: { 'Retry-After': '17' } }),
  )
  for (status of [401, 403, 404, 429]) {
    await assert.rejects(
      routedRequest('bangumi/profile', { q: 'sample', mode: 'auto' }),
      status === 429 ? { status, wait: 17 } : { status },
    )
  }
  assert.equal(fetchMock.mock.calls.length, 4)
  assert.ok(fetchMock.mock.calls.every(({ arguments: [url] }) => url.startsWith('https://api.bgm.tv/')))
})
const raw = {
  response: {
    game_count: 2,
    games: [
      { appid: 2, name: 'Beta', playtime_forever: 360 },
      { appid: 1, name: 'Alpha', playtime_forever: 120 },
    ],
  },
}
const read = (obj) => parseSteamJSON(JSON.stringify(obj))
const game = {
  id: 1,
  title: 'Test',
  minutes: 60,
  recent: 20,
  genres: ['解谜', '解谜'],
  secret: 'private',
}
const data = {
  id: '76561198000000001',
  avatar: 'private',
  name: 'private',
  ticket: 'private',
  api_key: 'private',
  games: [game],
  recent: [game],
}
test('导出仅保留游戏字段，跨版本数据传递不依赖后端', () => {
  const json = snapshotJSON(data)
  assert.doesNotMatch(json, /private|76561198000000001|api_key|ticket|avatar/)
  const imported = parseSteamJSON('\uFEFF' + json)
  assert.equal(imported.name, '我的游戏库')
  assert.deepEqual(imported.games[0].genres, ['解谜'])
  assert.deepEqual(steamStats(imported).metrics, steamStats(data).metrics)
})
test('仅游戏 JSON 保留分类不完整标记，不会因重新导入而获得探索者金牌', () => {
  const games = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    title: String(i),
    minutes: 5,
    appType: 'game',
  }))
  const exported = snapshotJSON({ games, recent: [], incompleteClassification: true })
  const stats = steamStats(parseSteamJSON(exported))
  const result = analyzeBadges({ platform: 'steam', stats })
  assert.equal(result.badges.find((badge) => badge.id === 'explorer').value, null)
})
test('原始 Steam 库只能计算可见数据', () => {
  const x = read(raw)
  assert.equal(steamStats(x).metrics[2][1], '—')
  assert.equal(steamStats(x).sections[0].rows[0].cells[2], '75%')
  assert.equal(x.complete, false)
  assert.deepEqual(read({ response: { game_count: 0 } }).games, [])
})
test('仅游戏文件分别保留累计和近期的分类缺口，不把待分类误报成零小时', () => {
  for (const field of ['incompleteClassification', 'incompleteRecentClassification']) {
    const file = parseSteamJSON(snapshotJSON({ games: [], recent: [], [field]: true }))
    const metrics = steamStats(file)
      .metrics.slice(1, 3)
      .map((row) => row[1])
    assert.deepEqual(metrics, field === 'incompleteClassification' ? ['—', '0 小时'] : ['0 小时', '—'])
  }
})
test('未知时长与零时长分开', () => {
  const result = read({ response: { games: [{ appid: 2 }, { appid: 3, playtime_forever: 0 }] } })
  assert.equal(result.games[0].minutes, null)
  assert.equal(result.games[1].minutes, 0)
})
test('忽略任何外部链接、签名和凭证字段', () => {
  const x = read({
    ...JSON.parse(snapshotJSON(data)),
    avatar: 'https://example.org',
    ticket: 'test',
    __proto__: { foo: 1 },
  })
  assert.equal(x.ticket, undefined)
  assert.equal(x.avatar, undefined)
  assert.equal(x.foo, undefined)
})
for (const [label, entry] of Object.entries({
  错误版本: { format: 'tastescope-steam', version: 2 },
  缺失数据: { response: {} },
  重复应用: { response: { games: [{ appid: 1 }, { appid: 1 }] } },
  无效分钟: { response: { games: [{ appid: 1, playtime_forever: -1 }] } },
  数量冲突: { response: { ...raw.response, game_count: 50 } },
  数量为空: { response: { ...raw.response, game_count: null } },
  数量矛盾: { response: { ...raw.response, total_count: 1 } },
  数量非整数: { response: { ...raw.response, game_count: '2' } },
  危险编号: { response: { games: [{ appid: 'bad' }] } },
  错误标题: { response: { games: [{ appid: 1, name: {} }] } },
  类型错误: {
    format: 'tastescope-steam',
    version: 1,
    games: [{ id: 1, genres: ['ok', 123] }],
    recent: null,
  },
  仅有私密数据: { format: 'tastescope-steam', version: 1, games: null, recent: null },
}))
  test('拒绝' + label, () => assert.throws(() => read(entry)))
test('超大文件、多文件、错误格式、空文件均在读取前拒绝', async () => {
  const signal = new AbortController().signal
  let opened = false
  const f = {
    name: 'file.json',
    text() {
      opened = true
    },
  }
  for (const files of [
    [f, f],
    [{ ...f, size: 0 }],
    [{ ...f, size: 21 * 1024 * 1024 }],
    [{ ...f, name: '.env', size: 32 }],
  ]) {
    await assert.rejects(readSteamFile(files, signal))
  }
  assert.equal(opened, false)
})
test('文件读取期间取消后不再解析', async () => {
  const controller = new AbortController()
  const file = {
    name: 'games.JSON',
    size: 2,
    async text() {
      controller.abort()
      return '{}'
    },
  }
  await assert.rejects(readSteamFile([file], controller.signal), { name: 'AbortError' })
})
test('静态接口不转发任意地址、凭据或 Steam 请求', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('unexpected request')
  })
  for (const [path, q] of [
    ['steam/summary', 'demo'],
    ['local/save', 'demo'],
    ['bangumi/profile', 'https://elsewhere.test/user/demo'],
    ['bangumi/subject', '-1'],
  ])
    await assert.rejects(request(path, { q }))
  assert.equal(fetch.mock.calls.length, 0)
})
test('Bangumi 只访问官方域名且不发送 Cookie 和 Referrer', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ id: 1, nickname: 'Demo', username: 'demo' }),
  )
  const user = await request('bangumi/profile', { q: 'https://bgm.tv/user/demo/?ref=abc' })
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(user.username, 'demo')
  assert.equal(url, 'https://api.bgm.tv/v0/users/demo')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.referrerPolicy, 'no-referrer')
  assert.equal(options.redirect, 'manual')
})
test('读取失败时保留限流等待时间', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 429, headers: { 'Retry-After': '125' } }),
  )
  await assert.rejects(request('bangumi/profile', { q: 'demo' }), { status: 429, wait: 125 })
})
test('上一页未满时最后一页只保留上限内的收藏，仍报告真实总数', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      total: 50001,
      data: [50000, 50001].map((subject_id) => ({ subject_id, type: 2 })),
    }),
  )
  const page = await request('bangumi/collections', { q: 'demo', offset: 49999 })
  assert.equal(page.total, 50001)
  assert.deepEqual(
    page.items.map((item) => item.id),
    ['50000'],
  )
})

test('Bangumi 评分和分页数据必须符合预期范围', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ total: 1, data: [{ subject_id: 1, type: 2, rate: 11 }] }),
  )
  await assert.rejects(request('bangumi/collections', { q: 'demo', offset: 0 }), /格式/)
})

test('Steam 错误页保留 HTTP 状态、等待时间，不回显错误页或账号', async (t) => {
  const rt = await routedRuntime(t)
  let status
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response('<html>my-private-name</html>', {
        status,
        headers: { 'Content-Type': 'text/html', 'Retry-After': '22' },
      }),
  )
  for (status of [200, 401, 403, 404, 429, 502, 503, 504]) {
    const records = []
    await assert.rejects(
      rt.request('steam/guest-summary', { q: 'my-private-name' }, undefined, (r) => records.push(r)),
      (e) => {
        assert.equal(e.status, status)
        assert.ok(!e.message.includes('my-private-name'))
        assert.equal(e.wait, status === 429 ? 22 : 0)
        assert.equal(e.category, status === 200 ? 'format' : status === 504 ? 'upstream' : 'http')
        return true
      },
    )
    assert.equal(records[0].status, status)
    assert.ok(!JSON.stringify(records).includes('my-private-name'))
  }
})

test('探测仅发送无凭证 GET/POST，响应体中断与用户取消独立报告', async (t) => {
  const { probeConnection, steamFetch } = await import('../public/js/steam-connection.js')
  const rt = await routedRuntime(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push([url, opts.body])
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.headers?.Authorization, undefined)
    if (url.endsWith('/health')) return Response.json({ ok: true, configured: true })
    if (url.endsWith('/probe'))
      return Response.json({ ok: true, configured: true, probe: true, guest: true })
    return new Response(
      new ReadableStream({
        start(c) {
          c.error(new TypeError('broken'))
        },
      }),
    )
  })
  await probeConnection(rt.steamTarget(), new AbortController().signal)
  assert.deepEqual(calls, [
    [relay + '/health', undefined],
    [relay + '/probe', '{}'],
  ])
  await assert.rejects(steamFetch(relay + '/summary', { credentials: 'omit' }, 'summary'), {
    category: 'interrupted',
  })
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(probeConnection(rt.steamTarget(), aborted.signal), { name: 'AbortError' })
  assert.equal(calls.length, 3)
})

test('自动线路只在查询前探测，实际请求失败后不重放，补全固定在原线路', async (t) => {
  const other = 'https://alternate.example.test'
  const rt = await routedRuntime(t, other)
  const calls = []
  let limited = false
  let lost = false
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push(url)
    if (url === relay + '/health') {
      if (limited) return new Response('busy', { status: 429 })
      throw new TypeError('unreachable')
    }
    if (url === other + '/health') return Response.json({ ok: true, configured: true })
    if (url === other + '/probe')
      return Response.json({ ok: true, probe: true, configured: true, guest: true })
    if (url.endsWith('/guest-genres')) return Response.json({ ok: true, genres: [] })
    if (lost) throw new TypeError('lost after submit')
    return Response.json({
      ok: true,
      id: '76561198000000001',
      name: 'A',
      games: [],
      recent: [],
      warnings: [],
    })
  })
  rt.setSteamRoute('auto')
  const first = await rt.request('steam/guest-summary', { q: 'A' })
  rt.setSteamRoute('primary')
  const second = await rt.request('steam/guest-summary', { q: 'B' })
  assert.equal(second.guestRoute, 'primary')
  await rt.request('steam/guest-genres', { id: 1, ticket: 'stub', guestRoute: first.guestRoute })
  assert.deepEqual(calls, [
    relay + '/health',
    other + '/health',
    other + '/probe',
    other + '/guest-summary',
    relay + '/guest-summary',
    other + '/guest-genres',
  ])
  calls.length = 0
  rt.setSteamRoute('auto')
  limited = true
  await assert.rejects(rt.request('steam/guest-summary', { q: 'A' }), { status: 429 })
  assert.deepEqual(calls, [relay + '/health'])
  calls.length = 0
  limited = false
  lost = true
  await assert.rejects(rt.request('steam/guest-summary', { q: 'A' }), { category: 'network' })
  assert.equal(calls.filter((x) => x.endsWith('/guest-summary')).length, 1)
  rt.setSteamRoute(other)
  assert.equal(rt.steamTarget().health, relay + '/health')
})

test('连接超时、响应取消及手动选路不会重放查询', async (t) => {
  const { steamFetch } = await import('../public/js/steam-connection.js')
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url)
    return new Promise((resolve, reject) =>
      options.signal.addEventListener('abort', () => reject(options.signal.reason)),
    )
  })
  await assert.rejects(steamFetch(relay, {}, 'health', null, 15), { category: 'timeout' })
  const controller = new AbortController()
  const second = steamFetch(relay, { signal: controller.signal }, 'health')
  controller.abort()
  await assert.rejects(second, { category: 'cancelled' })
  assert.equal(calls.length, 2)
})
test('登录与本人接口始终走主线路；有备用线路时也不会重试明确的拒绝或限流', async (t) => {
  const other = 'https://alternate.example.test'
  const rt = await routedRuntime(t, other)
  const calls = []
  let status = 403
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url)
    return Response.json({ ok: false }, { status })
  })
  rt.setSteamRoute('alternate')
  await assert.rejects(rt.request('steam/guest-summary', { q: 'A' }), { status: 403 })
  await assert.rejects(rt.request('steam/summary', {}), { status: 403 })
  assert.deepEqual(calls, [other + '/guest-summary', relay + '/summary'])
  rt.setSteamRoute('auto')
  for (status of [401, 403, 404, 429]) {
    calls.length = 0
    await assert.rejects(rt.request('steam/guest-summary', { q: 'A' }), { status })
    assert.deepEqual(calls, [relay + '/health'])
  }
})

test('仅接受有效的探测与游戏库数据，部分报告不冒充完整结果', async (t) => {
  const { steamFetch, retrySeconds } = await import('../public/js/steam-connection.js')
  const game = { id: 42, title: 'One', minutes: 1 }
  const library = {
    ok: true,
    name: 'A',
    id: '76561198000000001',
    games: [game],
    recent: [],
    warnings: [],
  }
  const records = []
  const request = (stage) => steamFetch(relay, {}, stage, (r) => records.push(r))
  let body
  t.mock.method(globalThis, 'fetch', async () => Response.json(body))
  for (const games of [[null], [{ id: 42 }], [game, game], [{ ...game, minutes: -1 }], {}]) {
    body = { ...library, games }
    await assert.rejects(request('guest-summary'), { category: 'format', status: 200 })
  }
  body = { ...library, games: null, warnings: ['unavailable'] }
  await request('summary')
  assert.equal(records.at(-1).category, 'partial')
  for (const [guest, configured, category] of [
    ['true', true, 'format'],
    [false, 'false', 'format'],
    [false, true, 'paused'],
    [false, false, 'configuration'],
  ]) {
    body = { ok: true, probe: true, configured, guest }
    await assert.rejects(request('probe'), { category, probing: true })
  }
  assert.equal(retrySeconds('invalid'), 60)
  assert.equal(retrySeconds('0'), 1)
  assert.equal(retrySeconds('987654'), 86400)
  assert.equal(retrySeconds('Thu, 01 Jan 1970 00:00:00 GMT'), 1)
})
