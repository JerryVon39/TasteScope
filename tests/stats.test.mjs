import assert from 'node:assert/strict'
import test from 'node:test'
import { steamStats, bangumiStats } from '../public/js/stats.js'
import { documentModel } from '../public/js/report.js'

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
