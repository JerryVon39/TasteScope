import test from 'node:test'

import assert from 'node:assert/strict'

import { snapshotJSON, parseSteamJSON, readSteamFile } from '../public/js/steam-file.js'

import { request } from '../pages/runtime.js'

import { steamStats } from '../public/js/stats.js'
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
test('原始 Steam 库只能计算可见数据', () => {
  const x = read(raw)
  assert.equal(steamStats(x).metrics[2][1], '—')
  assert.equal(steamStats(x).sections[0].rows[0].cells[2], '75%')
  assert.equal(x.complete, false)
  assert.deepEqual(read({ response: { game_count: 0 } }).games, [])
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
  assert.equal(options.redirect, 'error')
})
test('读取失败时保留限流等待时间', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 429, headers: { 'Retry-After': '125' } }),
  )
  await assert.rejects(request('bangumi/profile', { q: 'demo' }), { status: 429, wait: 125 })
})
test('Bangumi 评分和分页数据必须符合预期范围', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ total: 1, data: [{ subject_id: 1, type: 2, rate: 11 }] }),
  )
  await assert.rejects(request('bangumi/collections', { q: 'demo', offset: 0 }), /格式/)
})
