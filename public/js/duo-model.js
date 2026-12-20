import { steamAppKind, hours, num, percent } from './stats.js'
import { analyzeThemes } from './preferences.js'

export function comparisonSource(state) {
  const { data, stats, platform } = state
  const base = {
    platform,
    account: data.id || '',
    name: data.name,
    demo: Boolean(state.demo),
    origin: state.demo ? '示例' : data.imported ? 'JSON' : '查询',
    time: data.asOf || state.observedAt || state.timestamp,
  }
  if (platform === 'bangumi') {
    return {
      ...base,
      scope: 'watched',
      complete: data.complete === true,
      items: data.items
        .filter((x) => x.type === 2)
        .map((x) => ({
          id: String(x.id),
          title: x.title,
          rate: x.rate,
          tags: x.tags,
          image: x.poster || x.cover || data.posterCovers?.[x.id],
        })),
    }
  }
  const scope = state.steamScope || 'all'
  const games = stats.scopedGames
  const recent = new Map((stats.scopedRecent || []).map((g) => [g.id, g.recent]))
  return {
    ...base,
    scope,
    excluded: scope === 'custom' ? [...state.excludedApps].sort((a, b) => a - b) : [],
    complete: Boolean(
      games &&
        data.complete &&
        !data.incompleteClassification &&
        (!data.imported || data.libraryScope === 'all') &&
        (scope !== 'games' || stats.unclassified === 0),
    ),
    items: (games || []).map((app) => ({
      id: app.id,
      title: app.title,
      minutes: app.minutes,
      kind: steamAppKind(app),
      recent: recent.get(app.id),
      genres: app.genres,
      image: app.cover || data.posterCovers?.[app.id],
    })),
  }
}

export function comparisonSnapshot(entry) {
  if (entry.platform === 'steam' && !entry.games) throw Error('这份快照缺少游戏库。')
  const steam = entry.platform === 'steam'
  const recent = new Map((entry.recent || []).map((g) => [g.id, g.recent]))
  return {
    name: entry.name,
    platform: entry.platform,
    account: entry.account,
    origin: '本地快照',
    time: entry.observedAt || entry.recordedAt,
    scope: steam ? entry.scope : 'watched',
    excluded: entry.excluded,
    complete: !entry.partial && (!steam || entry.scope !== 'games' || entry.unclassified === 0),
    items: steam
      ? entry.games.map((g) => ({ ...g, recent: recent.get(g.id) }))
      : entry.items.filter((item) => item.type === 2),
  }
}

const valid = (n) => Number.isFinite(n) && n >= 0
const sum = (items, field) => items.reduce((n, row) => n + row[field], 0)

function commonLabels(a, b, steam) {
  const labels = (side) => {
    if (!steam) return new Map(analyzeThemes(side.items).topics.map((x) => [x.name, x.count]))
    const counts = new Map()
    for (const app of side.items)
      if (app.minutes > 0 && app.kind === 'game')
        for (const name of new Set(app.genres || [])) counts.set(name, (counts.get(name) || 0) + 1)
    return counts
  }
  const left = labels(a),
    right = labels(b)
  return [...left]
    .filter(([label]) => right.has(label))
    .map(([name, x]) => ({ name, a: x, b: right.get(name) }))
    .sort((x, y) => Math.min(y.a, y.b) - Math.min(x.a, x.b))
    .slice(0, 5)
}

export function comparePair(a, b) {
  if (!a || !b || a.platform !== b.platform) throw Error('请选两份同平台的报告。')
  const same = a === b || Boolean(a.account && b.account && a.account === b.account)
  const steam = a.platform === 'steam'
  const comparable =
    !same &&
    a.complete &&
    b.complete &&
    a.scope === b.scope &&
    (a.scope !== 'custom' ||
      (a.excluded &&
        b.excluded &&
        a.excluded.length === b.excluded.length &&
        a.excluded.every((id, i) => id === b.excluded[i])))
  const prior = new Map(a.items.map((item) => [item.id, item]))
  const rows = []
  for (const item of b.items) {
    const other = prior.get(item.id)
    if (!other) continue
    const x = steam ? other.minutes : other.rate
    const y = steam ? item.minutes : item.rate
    const paired = steam ? valid(x) && valid(y) : x > 0 && y > 0
    const game = steam && other.kind === 'game' && item.kind === 'game'
    rows.push({
      id: item.id,
      title: other.title || item.title,
      x,
      y,
      paired,
      game,
      active: steam && other.recent > 0 && item.recent > 0,
      recentA: other.recent,
      recentB: item.recent,
      diff: paired ? x - y : null,
      image:
        other.image ||
        item.image ||
        (steam
          ? 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/' +
            item.id +
            '/header.jpg'
          : ''),
    })
  }
  const union = a.items.length + b.items.length - rows.length
  const eligible = rows.filter((row) => row.paired)
  const ratio = comparable && union ? percent(rows.length, union) : '—'
  const metrics = [
    [steam ? '共同应用' : '共同看过', num(rows.length)],
    ['重合率', ratio],
  ]
  const filters = { all: ['全部交集', () => true] }
  let note
  if (steam) {
    const recognized = rows.filter((row) => row.game)
    const played = recognized.filter((row) => row.x > 0 && row.y > 0)
    metrics.push(['共同游戏', num(recognized.length)], ['都启动过的游戏', num(played.length)])
    filters.games = ['都认定为游戏', (row) => row.game]
    filters.active = ['双方都启动过', (row) => row.game && row.x > 0 && row.y > 0]
    filters.recent = ['近期共同活跃', (row) => row.active]
    filters.one = [
      '仅一方玩过',
      (row) => row.game && row.paired && ((row.x > 0 && row.y === 0) || (row.y > 0 && row.x === 0)),
    ]
    const times = ['x', 'y'].map((field) => (eligible.length ? hours(sum(eligible, field)) : '—'))
    note =
      '共同应用中 ' +
      num(eligible.length) +
      ' 款双方时长可见，累计 A ' +
      times[0] +
      ' · B ' +
      times[1] +
      '。双方均已识别为游戏才计入共同游戏。未核实联机能力。'
  } else {
    const perfect = eligible.filter((row) => row.x === 10 && row.y === 10)
    metrics.push(['双方已评分', num(eligible.length)], ['共同满分', num(perfect.length)])
    filters.both = ['双方高分', (row) => row.x >= 8 && row.y >= 8]
    filters.perfect = ['共同满分', (row) => row.x === 10 && row.y === 10]
    filters.divided = ['分差 ≥ 2', (row) => row.paired && Math.abs(row.diff) >= 2]
    note =
      eligible.length >= 5
        ? '双方均已评分的作品，平均绝对分差 ' +
          (eligible.reduce((n, r) => n + Math.abs(r.diff), 0) / eligible.length).toFixed(2) +
          ' 分。'
        : '双方共同评分不足 5 部，仅展示原始评分。'
    if (
      eligible.length >= 10 &&
      eligible.some((r) => r.x !== eligible[0].x) &&
      eligible.some((r) => r.y !== eligible[0].y)
    ) {
      const u = sum(eligible, 'x') / eligible.length,
        v = sum(eligible, 'y') / eligible.length
      const xy = eligible.reduce((n, r) => n + (r.x - u) * (r.y - v), 0)
      const xx = eligible.reduce((n, r) => n + (r.x - u) ** 2, 0)
      const yy = eligible.reduce((n, r) => n + (r.y - v) ** 2, 0)
      note += ' 评分相关系数 ' + (xy / Math.sqrt(xx * yy)).toFixed(2) + '。'
    }
    note += ' 只比较标记为看过的作品，未评分不计为零。'
  }
  const reason = same
    ? '两份报告来自同一账号，建议改用历史对比。'
    : !comparable
      ? '资料不完整、范围不同或原始范围未知，只列已确认交集。'
      : !union
        ? '两份报告的并集为空。'
        : '交集 ' + num(rows.length) + ' ÷ 并集 ' + num(union) + '。'
  return { steam, rows, metrics, filters, note, reason, same, labels: commonLabels(a, b, steam) }
}

export function sortedRows(pair, filter = 'all', order = 'shared', text = '') {
  const matches = pair.filters[filter][1]
  const query = text.trim().toLowerCase()
  const rank = (row) => {
    if (order === 'gap') return row.paired ? Math.abs(row.diff) : -1
    if (order === 'x' || order === 'y') return row[order] ?? -1
    return row.paired ? Math.min(row.x, row.y) : -1
  }
  return pair.rows
    .filter((row) => matches(row) && (!query || row.title.toLowerCase().includes(query)))
    .sort((a, b) => rank(b) - rank(a) || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1))
}

export function pairValue(value, steam) {
  return steam ? hours(value) : value > 0 ? value + ' 分' : '未评分'
}
