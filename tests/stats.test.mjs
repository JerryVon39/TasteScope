import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { steamStats, steamStoreCandidates, bangumiStats } from '../public/js/stats.js'
import { extraCharts } from '../public/js/chart-data.js'
import { documentModel } from '../public/js/report.js'
import { analyzeBadges, badgeHighlights } from '../public/js/achievements.js'
import { sample } from '../public/js/demo.js'
import { analyzeThemes } from '../public/js/preferences.js'
import { buildRecap } from '../public/js/recap-data.js'
import { compareHistory, historyPeriod, localDay } from '../public/js/history-compare.js'
import {
  captureHistory,
  canCapture,
  historyArchive,
  parseHistoryArchive,
} from '../public/js/history-model.js'

test('时长比例以全库分钟数为分母，未玩游戏不进入类型样本', () => {
  const games = [600, 300, 100, 0].map((minutes, i) => ({
    minutes,
    title: 'test' + i,
    genres: ['模拟', '模拟'],
  }))
  const s = steamStats({ games, recent: [] })
  assert.deepEqual(
    s.sections[0].rows.map((r) => r.cells[2]),
    ['60%', '30%', '10%'],
  )
  assert.equal(s.top.length, 3)
  assert.equal(s.sections[3].rows[0].cells[1], '3 款')
  assert.equal(s.metrics[3][1], '75%')
})
test('无权限和空游戏库有不同含义', () => {
  assert.equal(steamStats({ games: null }).metrics[0][1], '—')
  assert.equal(steamStats({ games: [] }).metrics[0][1], '0')
  assert.equal(steamStats({ games: [] }).metrics[3][1], '—')
})
test('近期总时长包含第 11 款及之后的游戏', () => {
  const s = steamStats({ recent: Array.from({ length: 12 }, () => ({ recent: 10, minutes: 10 })) })
  assert.equal(s.metrics[2][1], '2 小时')
  assert.equal(s.sections[2].rows.length, 10)
})
const data = {
  complete: true,
  id: '123',
  name: 'actor',
  items: [
    [10, 8, 2],
    [0, 9, 2],
    [7, 8, 2],
    [6, 7, 1],
  ].map(([rate, score, type], index) => ({
    rate,
    score,
    type,
    id: String(index),
    title: 'Title' + index,
    tags: ['日常', '日常'],
    year: '2020',
  })),
}
test('个人分、平台分和未评分分别统计，评分差只比较有两种评分的作品', () => {
  const s = bangumiStats(data)
  assert.equal(s.metrics[2][1], '8.50')
  assert.equal(s.metrics[3][1], '0.50')
  assert.equal(s.sections[2].rows[0].cells[1], '3 部')
  assert.equal(s.sections[0].rows[0].cells[1], '1 部')
  assert.equal(bangumiStats(data, 1).metrics[2][1], '6.00')
})
test('导出范围独立于当前页，匿名模型不含账号', () => {
  const stats = bangumiStats(data)
  const state = {
    platform: 'bangumi',
    stats,
    data,
    filtered: stats.entries.slice(0, 1),
    timestamp: 'now',
    caption: 'demo',
  }
  const all = documentModel(state, 'all', true)
  assert.equal(all.id, '')
  assert.equal(all.report.sections.at(-1).rows.length, 4)
  assert.equal(documentModel(state, 'filtered', false).report.sections.at(-1).rows.length, 1)
  assert.equal(documentModel(state, 'summary', true).report.sections.length, stats.sections.length + 1)
  assert.equal(JSON.stringify(all).includes('actor'), false)
})

test('周期起止分别落在当地日界线，夏令时跳过零点时不让其他日期偏移', () => {
  const module = new URL('../public/js/history-compare.js', import.meta.url)
  const script = `
    import { historyPeriod } from ${JSON.stringify(module.href)}
    const keys = ['2026-08-31T00:30:00', '2026-09-01T00:30:00', '2026-09-07T00:30:00', '2026-10-01T00:30:00']
    const records = keys.map((local) => ({ key: 'steam:a', local, recordedAt: new Date(local).toISOString() }))
    const modes = ['week', 'month', 'year']
    const results = modes.map((mode) => {
      const period = historyPeriod(records, 'steam:a', mode, '2026-09-06')
      return [period.start.getHours(), period.end.getHours(), period.first.local, period.last.local]
    })
    const transition = historyPeriod(records, 'steam:a', 'week', '2026-09-12')
    console.log(JSON.stringify([results, transition.first.local]))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, TZ: 'America/Santiago' },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [
    [
      [0, 0, '2026-08-31T00:30:00', '2026-09-01T00:30:00'],
      [0, 0, '2026-09-01T00:30:00', '2026-09-07T00:30:00'],
      [0, 0, '2026-08-31T00:30:00', '2026-10-01T00:30:00'],
    ],
    '2026-09-07T00:30:00',
  ])
})

test('缺失时长不计为未玩，分布仅统计已知时长', () => {
  const games = [null, 0, 60].map((minutes, i) => ({ id: i, title: 'Game' + i, minutes }))
  const s = steamStats({ games, recent: [{ title: 'Demo', recent: null }] })
  assert.equal(s.metrics[3][1], '50%')
  assert.equal(s.metrics[2][1], '—')
  assert.equal(s.sections[1].rows[0].cells[1], '1 款')
  assert.equal(s.entries.find((g) => g.id === 0).type, 3)
  assert.ok(!JSON.stringify(s).includes('NaN'))
})
test('仅缺失时长时不报告零小时，游戏库总数仍可见', () => {
  const s = steamStats({ games: [{ id: 1, title: 'A', minutes: null }], recent: null })
  assert.equal(s.metrics[0][1], '1')
  assert.equal(s.metrics[1][1], '—')
  assert.equal(s.metrics[3][1], '—')
})

test('Steam 近期分析区分双榜、排名变化和缺失记录，并排除工具', () => {
  const games = Array.from({ length: 15 }, (_, i) => ({
    id: i + 1,
    title: '游戏 ' + (i + 1),
    minutes: 900 - i * 40,
    appType: 'game',
  }))
  games.push({ id: 365670, title: 'Blender', minutes: 6000, appType: 'game' })
  const recent = [
    { ...games[13], recent: 100 },
    { ...games[0], recent: 100 },
    { ...games[15], recent: 50 },
    { id: 99, title: '仅近期', recent: 30 },
  ]
  const analysis = steamStats({ games, recent }, 'custom', new Set([365670]))
  assert.equal(analysis.scopedRecent.length, 3)
  const section = analysis.sections.find((part) => part.title === '近期偏好')
  assert.match(
    section.rows.find((row) => row.cells[0] === '近期排名更靠前').cells[2],
    /近两周第 1，累计第 14/,
  )
  assert.ok(section.rows.some((row) => row.cells[0] === '双榜常驻'))
  assert.ok(section.rows.some((row) => row.cells[1] === '仅近期' && row.cells[2].includes('不可用')))
  assert.ok(section.rows.some((row) => row.cells[0] === '累计热门'))
  assert.ok(!JSON.stringify(section).includes('Blender'))
  assert.equal(steamStats({ games, recent }, 'games').scopedRecent.length, 2)
  assert.equal(
    steamStats({ games, recent: null }).sections.some((part) => part.title === '近期偏好'),
    false,
  )
})

test('Steam 近期榜补用库内累计时间，近期独有记录按已知启动证据筛选', () => {
  const data = {
    games: [{ id: 1, title: 'A', minutes: 120 }],
    recent: [
      { id: 1, title: 'A', minutes: null, recent: 30 },
      { id: 2, title: 'B', minutes: null, recent: 20 },
      { id: 3, title: 'C', minutes: null, recent: 0 },
      { id: 4, title: 'D', minutes: 60, recent: null },
    ],
  }
  const stats = steamStats(data)
  assert.equal(stats.sections.find((s) => s.title === '最近两周').rows[0].cells[2], '累计 2 小时')
  assert.deepEqual(
    stats.applicationEntries.map((entry) => entry.type),
    [1, 1, 3, 1],
  )
  assert.equal(data.recent[0].minutes, null)
  assert.equal(stats.scopedRecent[0].minutes, null)
})

test('Bangumi 单侧分数无变化时不显示相关性，保留有效的零相关', () => {
  const getCorrelation = (scores, rates) => {
    const items = scores.map((score, i) => ({
      type: 2,
      score,
      rate: rates[i % rates.length],
      tags: [],
      title: String(i),
    }))
    return bangumiStats({ items, complete: true })
      .sections.flatMap((s) => s.rows)
      .find((r) => r.cells[0] === '评分走势相关性')
  }
  const scores = Array.from({ length: 12 }, (_, i) => 6 + (i % 2))
  assert.equal(getCorrelation(Array(12).fill(7.3), [6, 7]), undefined)
  assert.equal(getCorrelation(scores, [7]), undefined)
  assert.equal(getCorrelation(scores, [6, 7, 7, 6]).cells[1], '0.00')
  assert.equal(getCorrelation(scores, [6, 7]).cells[1], '1.00')
})

test('空的仅游戏快照不能把未知分类误报为可确认零增量', () => {
  const row = { id: 1, title: 'A', minutes: 120, recent: 60 }
  const stats = steamStats({ games: [row], recent: [row] }, 'games')
  assert.equal(stats.metrics[1][1], '—')
  assert.equal(stats.metrics[2][1], '—')
  const empty = steamStats({ games: [], recent: [] }, 'games')
  assert.equal(empty.metrics[1][1], '0 小时')
  assert.equal(empty.metrics[2][1], '0 小时')
  const compare = (fields, other = fields) =>
    compareHistory(
      historyRecord('steam', 'a', '2026-01-01', { scope: 'games', games: [], ...fields }),
      historyRecord('steam', 'a', '2026-01-02', { scope: 'games', games: [], ...other }),
    ).played.minutes
  assert.equal(compare({ unclassified: 5 }), null)
  assert.equal(compare({}, { unclassified: 0 }), null)
  assert.equal(compare({ unclassified: 0 }), 0n)
  assert.equal(compare({ unclassified: 0 }, { scope: 'all' }), null)
})

test('Steam 并列排名在解读、近期偏好和图表中一致', () => {
  const games = ['A', 'B'].map((title, id) => ({ id: id + 1, title, minutes: 300 }))
  const stats = steamStats({ games, recent: [{ ...games[1], recent: 12 }] })
  const rows = stats.sections.flatMap((section) => section.rows.map((row) => row.cells))
  assert.match(rows.find(([label]) => label === '近两周时长第一')[2], /累计时长排第 1/)
  assert.match(rows.find(([label]) => label === '双榜常驻')[2], /累计第 1/)
  const rank = extraCharts({ platform: 'steam', stats }).find((chart) => chart.kind === 'rank')
  assert.equal(rank.points[0].x, 1)
})

test('仅补全已启动应用时不颁发探索者，收藏家三档均可在 30 款内达到', () => {
  const games = Array.from({ length: 500 }, (_, i) => ({
    id: i + 1,
    title: String(i),
    minutes: i < 10 ? 5 : 0,
  }))
  const badge = (id, scope = 'all', excluded) =>
    analyzeBadges({
      platform: 'steam',
      stats: steamStats({ games, recent: [] }, scope, excluded),
    }).badges.find((b) => b.id === id)
  for (const app of steamStoreCandidates({ games })) app.appType = 'game'
  for (const scope of ['all', 'games', 'custom']) {
    assert.equal(badge('explorer', scope).value, null)
    assert.equal(badge('collector', scope).tier, 1)
  }
  for (const [size, tier] of [
    [20, 2],
    [30, 3],
  ]) {
    for (const app of games.slice(0, size)) app.minutes = 5
    for (const app of steamStoreCandidates({ games })) app.appType = 'game'
    assert.equal(badge('collector').tier, tier)
  }
  const excluded = new Set(games.slice(30).map((app) => app.id))
  assert.equal(badge('explorer', 'custom', excluded).tier, 3)
  for (const app of games) app.appType = 'game'
  assert.equal(badge('explorer').value, 30 / 500)
})

test('仅游戏快照保留待分类数量，旧记录和未完成分类时不比较游戏净变化', () => {
  const games = [
    { id: 1, title: 'A', minutes: 60, appType: 'game' },
    { id: 2, title: 'B', minutes: 0 },
  ]
  function snapshot(scope, day) {
    const data = { games, recent: [], id: '76561198000000001', name: 'Test', complete: true }
    const state = { platform: 'steam', data, steamScope: scope, stats: steamStats(data, scope) }
    return captureHistory(state, crypto.randomUUID(), new Date(2026, 0, day))
  }
  const first = snapshot('games', 1)
  const all = snapshot('all', 1)
  assert.equal(first.games.length, 1)
  assert.equal(parseHistoryArchive(historyArchive([first]))[0].unclassified, 1)
  assert.throws(() => parseHistoryArchive(historyArchive([{ ...first, unclassified: -1 }])))
  games[1].appType = 'game'
  const next = snapshot('games', 2)
  assert.equal(compareHistory(first, next).comparableGames, false)
  assert.equal(compareHistory(all, snapshot('all', 2)).comparableGames, false)
  assert.equal(compareHistory(next, snapshot('games', 3)).comparableGames, true)
  delete next.unclassified
  assert.equal(compareHistory(next, snapshot('games', 3)).comparableGames, false)
})

test('历史快照只保留当前范围内的记录并区分平台账号', () => {
  const steam = {
    platform: 'steam',
    data: { id: '76561198000000001', name: '示例', complete: false, ticket: 'private-ticket' },
    steamScope: 'custom',
    excludedApps: new Set([42, 15]),
    observedAt: '2025-12-31T23:04:00.000Z',
    stats: { scopedGames: [{ id: 57, title: '应用', minutes: 60, recent: 8 }], scopedRecent: null },
  }
  const bangumi = {
    platform: 'bangumi',
    data: {
      ...data,
      total: 1,
      items: [
        {
          id: '2',
          title: '动画',
          rate: 8,
          score: 7,
          type: 2,
          year: '2020',
          collectionUpdatedAt: '2025-06-12T22:30:00+08:00',
          comment: 'private-comment',
        },
      ],
    },
    scope: 2,
  }
  const at = new Date('2026-01-01T00:00:00Z')
  const records = [
    captureHistory(steam, '10000000-0000-0000-0000-000000000000', at),
    captureHistory(bangumi, '20000000-0000-0000-0000-000000000000', at),
  ]
  assert.equal(canCapture({ ...steam, demo: true }), false)
  assert.equal(canCapture({ ...bangumi, data: { ...bangumi.data, complete: false } }), false)
  const text = historyArchive(records)
  assert.ok(!text.includes('private'))
  const [storedSteam, storedBangumi] = parseHistoryArchive(text)
  assert.equal(storedSteam.key, 'steam:' + steam.data.id)
  assert.equal(storedSteam.partial, true)
  assert.equal(storedSteam.games.length, 1)
  assert.equal(storedSteam.games[0].kind, 'unknown')
  assert.deepEqual(storedSteam.excluded, [15, 42])
  assert.equal(storedSteam.observedAt, steam.observedAt)
  assert.equal(storedSteam.recent, null)
  assert.equal(storedBangumi.key, 'bangumi:123')
  assert.equal(storedBangumi.recordedAt, '2026-01-01T00:00:00.000Z')
  assert.equal(storedBangumi.observedAt, undefined)
  assert.equal(storedBangumi.items[0].releaseYear, '2020')
  assert.equal(storedBangumi.items[0].collectionUpdatedAt, '2025-06-12T14:30:00.000Z')
  assert.throws(() => parseHistoryArchive(historyArchive([records[0], records[0]])), /重复/)
  assert.throws(() => parseHistoryArchive(historyArchive([{ ...records[0], version: 2 }])), /版本/)
  assert.throws(
    () => parseHistoryArchive(historyArchive([{ ...records[0], observedAt: '2026-02-31T13:00:00Z' }])),
    /字段/,
  )
})

function historyRecord(platform, id, local, data = {}) {
  return {
    key: platform + ':' + id,
    platform,
    recordedAt: new Date(local).toISOString(),
    observedAt: new Date(local).toISOString(),
    partial: false,
    ...data,
  }
}

test('Steam 时长按共同应用比较，新应用、未知、回退与滚动时长不计入', () => {
  const games = (items) =>
    items.map(([id, minutes]) => ({ id, minutes, title: 'App ' + id, recent: 900 }))
  const before = historyRecord('steam', '123', '2026-02-09T13:00:00', {
    scope: 'custom',
    excluded: [11],
    games: games([
      [1, 100],
      [2, null],
      [3, 70],
      [4, 200],
      [6, 0],
    ]),
  })
  const after = historyRecord('steam', '123', '2026-02-13T13:17:00', {
    scope: 'custom',
    excluded: [11],
    games: games([
      [1, 190],
      [2, 100],
      [3, 20],
      [5, 1000],
      [6, 0],
      [7, 0],
    ]),
  })
  const result = compareHistory(before, after)
  assert.deepEqual(result.counts, [5, 6])
  assert.equal(result.sameScope, true)
  assert.deepEqual(result.played, {
    common: 4,
    eligible: 2,
    minutes: 90n,
    missing: 1,
    decreased: 1,
    gains: [{ title: 'App 1', minutes: 90 }],
  })
  assert.equal(compareHistory(before, { ...after, excluded: [12] }).sameScope, false)
  assert.deepEqual(compareHistory(before, after).recognized, [null, null])
  const classified = after.games.map((app) => ({ ...app, kind: app.id === 1 ? 'game' : 'software' }))
  assert.deepEqual(compareHistory(before, { ...after, games: classified }).recognized, [null, 1])
  assert.equal(compareHistory({ ...before, excluded: undefined }, after).sameScope, false)
  assert.equal(compareHistory({ ...before, games: null }, after).played, null)
  assert.equal(compareHistory({ ...before, games: [] }, { ...after, games: [] }).played.minutes, 0n)
  assert.equal(compareHistory(after, before), null)
  assert.equal(compareHistory(before, { ...after, key: 'steam:321' }), null)
})

test('Bangumi 对比全部收藏中的看过、评分和满分，部分样本只确认共同作品', () => {
  const items = (rows) => rows.map(([id, type, rate]) => ({ id, type, rate, title: '动画 ' + id }))
  const before = historyRecord('bangumi', '12', '2026-02-01T10:00:00', {
    items: items([
      [1, 3, 8],
      [2, 2, 10],
      [3, 2, 0],
      [5, 2, 9],
    ]),
  })
  const after = historyRecord('bangumi', '12', '2026-02-02T10:00:00', {
    items: items([
      [1, 2, 10],
      [2, 2, 0],
      [3, 5, 10],
      [4, 2, 10],
    ]),
  })
  const result = compareHistory(before, after)
  assert.deepEqual(result.watched, ['动画 1', '动画 4'])
  assert.equal(result.leftWatched, 2)
  assert.deepEqual(result.summaries, [
    { watched: 3, rated: 3, mean: 9, perfect: 1 },
    { watched: 3, rated: 3, mean: 10, perfect: 3 },
  ])
  assert.deepEqual(
    result.ratings.map((item) => [item.before, item.after]),
    [
      [8, 10],
      [10, 0],
      [0, 10],
    ],
  )
  const partial = compareHistory(before, { ...after, partial: true })
  assert.deepEqual(partial.watched, ['动画 1'])
  assert.equal(partial.leftWatched, 1)
})

test('本地日历周期不借用边界外的快照，保留旧记录并拒绝相同时间的对比', () => {
  const first = historyRecord('steam', 'a', '2026-02-09T00:00:00', { scope: 'all', games: [] })
  const last = historyRecord('steam', 'a', '2026-02-15T23:50:00', { scope: 'all', games: [] })
  const outside = historyRecord('steam', 'a', '2026-02-16T00:00:00')
  // 旧版本只记录保存时间。
  delete first.observedAt
  const records = [last, outside, { ...last, key: 'steam:b' }, first]
  const period = historyPeriod(records, 'steam:a', 'week', '2026-02-12')
  assert.equal(period.count, 2)
  assert.equal(period.first, first)
  assert.equal(period.last, last)
  assert.equal(localDay(period.start), '2026-02-09')
  assert.equal(localDay(period.end), '2026-02-16')
  assert.equal(historyPeriod(records, 'steam:a', 'month', '2026-02-28').count, 3)
  assert.equal(localDay(historyPeriod(records, 'steam:a', 'year', '2026-03-01').end), '2027-01-01')
  assert.equal(historyPeriod(records, 'steam:a', 'month', '2026-02-30'), null)
  assert.equal(compareHistory(first, { ...first }), null)
  assert.equal(historyPeriod(records, 'steam:a', 'month', '2026-03-01').count, 0)
})

test('徽章阈值随范围变化，缺少收藏人数的 Bangumi 示例保持资料不足', () => {
  const games = [
    { id: 1, title: 'A', minutes: 6000, appType: 'game' },
    { id: 2, title: 'B', minutes: 60000, appType: 'software' },
  ]
  const state = { platform: 'steam', stats: steamStats({ games, recent: [] }) }
  state.achievements = analyzeBadges(state)
  const veteran = (analysis) => analysis.badges.find((badge) => badge.id === 'veteran')
  assert.equal(veteran(state.achievements).tier, 1)
  assert.equal(badgeHighlights(state)[0].id, 'veteran')
  assert.deepEqual(badgeHighlights({ ...state, featuredBadges: [] }), [])
  const excluded = steamStats({ games, recent: [] }, 'custom', new Set([1]))
  assert.equal(veteran(analyzeBadges({ ...state, stats: excluded })).value, null)

  const demo = sample('bangumi')
  const result = analyzeBadges({ platform: 'bangumi', stats: bangumiStats(demo) })
  assert.equal(result.badges.find((badge) => badge.id === 'discovery').value, null)
})

test('题材别名只计一次，评分和平台偏爱使用三部样本门槛及不同分母', () => {
  const profile = analyzeThemes([
    { tags: ['搞笑', '喜剧', '治愈'], type: 2, rate: 10, score: 8 },
    { tags: ['喜剧'], type: 2, rate: 8, score: 0 },
    { tags: ['搞笑'], type: 1, rate: 9, score: 8 },
  ])
  assert.equal(profile.rated[0].name, '搞笑')
  assert.equal(profile.rated[0].count, 3)
  assert.equal(profile.rated[0].watched, 2)
  assert.equal(profile.rated[0].average, 9)
  assert.equal(
    profile.rated.some((entry) => entry.name === '治愈'),
    false,
  )
  assert.equal(profile.relative.length, 0)
})

test('趣味回顾并列榜首直接揭晓，缺少库时跳过累计章节', () => {
  const games = [
    { id: 1, title: 'First', minutes: 60 },
    { id: 2, title: 'Second', minutes: 60 },
    { id: 3, title: 'Third', minutes: 30 },
  ]
  const state = {
    platform: 'steam',
    caption: '测试',
    data: { name: '测试', games, recent: [] },
  }
  const recap = buildRecap({ ...state, stats: steamStats(state.data) })
  const top = recap.find((chapter) => chapter.key === 'favorite-game')
  assert.equal(top.quiz, null)
  assert.match(top.note, /First.*Second/)
  const missing = buildRecap({ ...state, stats: steamStats({ games: null, recent: null }) })
  assert.deepEqual(
    missing.map((chapter) => chapter.key),
    ['profile', 'share'],
  )
})

test('两份 50,000 条记录的快照保持准确，同一天重复保存同一观测不会产生对比', () => {
  const games = Array.from({ length: 50000 }, (_, id) => ({ id: id + 1, title: 'Test', minutes: id }))
  const before = historyRecord('steam', 'a', '2026-02-02T08:00:00', { games, scope: 'all' })
  const after = historyRecord('steam', 'a', '2026-02-03T08:00:00', {
    games: games.map((item) => ({ ...item, minutes: item.minutes + (item.id % 2) })),
    scope: 'all',
  })
  assert.equal(compareHistory(before, after).played.minutes, 25000n)
  assert.equal(compareHistory(before, { ...after, observedAt: before.observedAt }), null)
})

import { comparePair, comparisonSnapshot, comparisonSource, sortedRows } from '../public/js/duo-model.js'

test('好友交集按 ID，口径不一致、空库、历史同账号和资料不全时隐藏比例', () => {
  const report = (from, n) => ({
    platform: 'steam',
    scope: 'all',
    complete: true,
    items: Array.from({ length: n }, (_, i) => ({
      id: from + i,
      title: '同名',
      minutes: i,
      kind: 'game',
    })),
  })
  const a = report(1, 100),
    b = report(71, 80)
  const pair = comparePair(a, b)
  assert.equal(pair.rows.length, 30)
  assert.equal(pair.metrics[1][1], '20%')
  assert.equal(comparePair({ ...a, account: 'me' }, { ...b, account: 'me' }).metrics[1][1], '—')
  assert.equal(comparePair(a, { ...b, scope: 'games' }).metrics[1][1], '—')
  assert.equal(comparePair(a, { ...b, complete: false }).metrics[1][1], '—')
  assert.equal(comparePair(report(1, 0), report(2, 0)).metrics[1][1], '—')
  assert.equal(comparePair(a, report(101, 1)).metrics[1][1], '0%')
  assert.equal(sortedRows(pair, 'one').length, 1)
  b.items[0].minutes = null
  assert.equal(sortedRows(comparePair(a, b), 'one').length, 0)
  assert.equal(comparePair(report(1, 50000), report(2, 50000)).rows.length, 49999)
  assert.throws(() => comparisonSnapshot({ platform: 'steam', games: null }))
  const old = comparisonSnapshot({
    platform: 'steam',
    scope: 'games',
    games: [{ id: 1, title: 'A', minutes: 0 }],
  })
  assert.equal(old.complete, false)
  const partial = comparisonSource({
    platform: 'steam',
    data: { imported: true, complete: true },
    stats: { scopedGames: [] },
  })
  assert.equal(partial.complete, false)
})
test('双人动画比较只取看过、交换分差符号，单侧未评不算零', () => {
  const sample = (rate) =>
    comparisonSnapshot({
      platform: 'bangumi',
      scope: 0,
      items: [
        { type: 2, id: '5', title: 'A', rate },
        { type: 2, id: '6', title: 'B', rate: rate === 9 ? 10 : 0 },
        { type: 1, id: '7', title: 'C', rate: 10 },
      ],
    })
  const a = sample(9),
    b = sample(6),
    pair = comparePair(a, b)
  assert.equal(pair.rows.length, 2)
  assert.equal(pair.rows[0].diff, 3)
  assert.equal(comparePair(b, a).rows[0].diff, -3)
  assert.equal(pair.rows[1].diff, null)
  assert.equal(sortedRows(pair, 'divided').length, 1)
  assert.match(pair.note, /不足/)
})

import { trendRows } from '../public/js/trends.js'
import { animeSuggestions, gameSuggestions, sharedInterests } from '../public/js/discover.js'

test('手动分类同时更新库和近期记录，允许纠正预置软件', () => {
  const app = { id: 365670, title: 'App', minutes: 60, recent: 10, appType: 'game' }
  const data = { games: [app], recent: [app] }
  const marked = steamStats(data, 'games', new Set(), new Map([[365670, 'game']]))
  assert.equal(marked.scopedGames.length, 1)
  assert.equal(marked.scopedRecent.length, 1)
  assert.match(marked.classificationNote, /手动标记 1/)
  assert.equal(steamStats(data, 'games').scopedGames.length, 0)
  assert.equal(app.manualKind, undefined)
})

test('同范围历史去重，分类变化不当作新增，时长缺失保持缺口', () => {
  const a = historyRecord('steam', 'a', '2026-01-01', {
    scope: 'all',
    games: [{ id: 1, kind: 'unknown', minutes: 100 }],
  })
  const b = historyRecord('steam', 'a', '2026-01-02', {
    scope: 'all',
    games: [
      { id: 1, kind: 'game', minutes: null },
      { id: 2, kind: 'software', minutes: 60 },
    ],
  })
  const rows = trendRows([b, a, { ...b, scope: 'custom', excluded: [1] }, a, { ...b, key: 'other' }], a)
  assert.equal(rows.length, 2)
  assert.equal(rows[1].changes, 1)
  assert.equal(rows[1].added, 1)
  assert.equal(rows[1].removed, 0)
  assert.equal(rows[1].hours, null)
  const anime = historyRecord('bangumi', 'b', '2026-01-03', {
    scope: 2,
    items: [
      { type: 2, rate: 0 },
      { type: 1, rate: 8 },
    ],
  })
  const [point] = trendRows([anime], anime)
  assert.equal(point.watched, 1)
  assert.equal(point.score, 8)
})

test('推荐不使用未知时长、工具和近期活动，回顾老游戏需要同一账号的有效历史', () => {
  const games = [0, null, 600, 0, 0].map((minutes, i) => ({
    id: i + 1,
    minutes,
    title: String(i),
    appType: i === 3 ? 'software' : 'game',
  }))
  const data = { id: '76561198000000001', games, recent: [{ id: 5, recent: 9 }] }
  const s = { platform: 'steam', observedAt: '2026-03-01T00:00:00Z', data, stats: steamStats(data) }
  assert.deepEqual(
    gameSuggestions(s, 'new').map((g) => g.id),
    [1],
  )
  assert.deepEqual(gameSuggestions(s, 'return'), [])
  const before = historyRecord('steam', data.id, '2026-01-01', { games })
  assert.equal(gameSuggestions(s, 'return', [before])[0].id, 3)
  assert.deepEqual(gameSuggestions(s, 'return', [{ ...before, key: 'steam:other' }]), [])
  assert.deepEqual(gameSuggestions(s, 'return', [{ ...before, observedAt: undefined }]), [])
})

test('按看过题材推荐想看，跨平台匹配去重并排除无对应题材和未启动游戏', () => {
  const items = [1, 2, 3, 4, 5].map((id) => ({
    id,
    title: String(id),
    rate: id < 4 ? 9 : 0,
    type: id < 4 ? 2 : 1,
    tags: id === 5 ? ['校园'] : ['科幻', 'SF'],
  }))
  assert.deepEqual(
    animeSuggestions(items).map((item) => item.id),
    [4],
  )
  assert.deepEqual(animeSuggestions(items.slice(1)), [])
  const varied = animeSuggestions([
    ...items,
    { ...items[3], id: 6 },
    ...items.slice(0, 3).map((x) => ({ ...x, id: x.id + 6, rate: 7, tags: ['校园'] })),
  ])
  assert.deepEqual(
    varied.map((item) => item.id),
    [4, 5, 6],
  )
  const games = [
    { id: 1, title: 'Game', minutes: 30, appType: 'game', genres: ['Sci-Fi', '科幻', 'RPG'] },
    { id: 2, title: 'Never', minutes: 0, appType: 'game', genres: ['奇幻'] },
  ]
  const result = sharedInterests({ stats: steamStats({ games, recent: [] }) }, { data: { items } })
  assert.equal(result.games, 1)
  assert.equal(result.overlaps.length, 1)
  assert.equal(result.overlaps[0].games.length, 1)
  assert.equal(result.overlaps[0].anime.length, 3)
})

import { playtimeGini } from '../public/js/stats.js'
test('时长基尼系数排除缺失、计入零时长，首播年代和制作公司均分附样本数', () => {
  const index = (values) => playtimeGini(values.map((minutes) => ({ minutes })))
  assert.equal(index([0, 0, null]), null)
  assert.equal(index([0, 10, null]), 0.5)
  assert.equal(index([4, 4, 4]), 0)
  assert.equal(index([0, 0, 9]), 2 / 3)
  const stats = bangumiStats({
    complete: true,
    items: [1, 2, 3].map((i) => ({
      id: String(i),
      title: 'Title',
      rate: i + 6,
      score: 7.1,
      type: 2,
      year: '2011',
      tags: ['京阿尼', '京都动画'],
    })),
  })
  for (const label of ['制作公司', '首播年代']) {
    const section = stats.sections.find((s) => s.title === label + '与个人评分')
    assert.equal(section.rows[0].cells[1], '8.00 分')
    assert.equal(section.rows[0].cells[2], '3 部已评 / 3 部')
  }
})
test('双人相关性仅用于充分且有变化的样本，近期榜使用独立记录', () => {
  const src = (n, f) => ({
    platform: 'bangumi',
    items: Array.from({ length: n }, (_, i) => ({ id: i, title: 'A', rate: f(i) })),
  })
  assert.match(
    comparePair(
      src(10, (i) => i + 1),
      src(10, (i) => 10 - i),
    ).note,
    /-1.00/,
  )
  assert.doesNotMatch(
    comparePair(
      src(10, (i) => i + 1),
      src(10, () => 9),
    ).note,
    /相关系数/,
  )
  const game = { id: 3, title: 'A', minutes: 130, recent: 9 }
  const left = comparisonSnapshot({ platform: 'steam', games: [game], recent: null })
  const right = comparisonSnapshot({ platform: 'steam', games: [game], recent: [game] })
  assert.equal(sortedRows(comparePair(left, right), 'recent').length, 0)
  assert.equal(sortedRows(comparePair(right, right), 'recent').length, 1)
})
