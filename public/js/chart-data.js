import { hours, num, percent, rankByMinutes, states } from './stats.js'

/** Binary treemap. Each cut divides its longer edge in proportion to its children's playtime. */
export function treemap(tiles, x = 0, y = 0, width = 100, height = 62) {
  if (tiles.length === 0) return []
  if (tiles.length === 1) return [{ ...tiles[0], x, y, width, height }]
  const total = tiles.reduce((sum, tile) => sum + tile.minutes, 0)
  let cut = 1
  let first = tiles[0].minutes
  while (cut < tiles.length - 1) {
    const next = first + tiles[cut].minutes
    if (Math.abs(next - total / 2) >= Math.abs(first - total / 2)) break
    first = next
    cut++
  }
  const left = tiles.slice(0, cut)
  const right = tiles.slice(cut)
  const fraction = first / total
  if (width >= height) {
    const split = width * fraction
    return [
      ...treemap(left, x, y, split, height),
      ...treemap(right, x + split, y, width - split, height),
    ]
  }
  const split = height * fraction
  return [...treemap(left, x, y, width, split), ...treemap(right, x, y + split, width, height - split)]
}

export const regions = {
  both: '双方高分',
  personal: '仅个人高分',
  platform: '仅平台高分',
  below: '双方未达 8 分',
}

export function scoreRegion(item) {
  if (item.rate >= 8) return item.score >= 8 ? 'both' : 'personal'
  return item.score >= 8 ? 'platform' : 'below'
}

// Use the same 1–10 scale on both axes. Round only the drawn coordinate of the platform score.
function scoreGroups(items) {
  const groups = new Map()
  for (const item of items) {
    const score = Math.round(item.score * 10) / 10
    const region = scoreRegion(item)
    const key = [score, item.rate].join(':')
    if (!groups.has(key)) groups.set(key, { score, rate: item.rate, region, items: [] })
    const group = groups.get(key)
    if (group.region !== region) group.region = 'mixed'
    group.items.push(item)
  }
  return Array.from(groups.values())
}

export function steamMapData(state, settings = state.steamChart ?? {}) {
  const recent = (settings.period ?? (state.stats.scopedGames == null ? 'recent' : 'total')) === 'recent'
  const source = recent ? state.stats.scopedRecent : state.stats.scopedGames
  const apps = (source || [])
    .map((app) => ({ ...app, minutes: recent ? app.recent : app.minutes }))
    .filter((app) => Number.isFinite(app.minutes) && app.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes)
  const total = apps.reduce((sum, app) => sum + app.minutes, 0)
  const limit = [10, 30, 50].includes(settings.size) ? settings.size : 10
  const visible = apps.slice(0, limit)
  const rest = apps.slice(limit)
  if (rest.length)
    visible.push({
      title: '其他应用',
      minutes: rest.reduce((sum, app) => sum + app.minutes, 0),
      count: rest.length,
    })
  const owned = new Map((state.stats.scopedGames || []).map((app) => [app.id, app]))
  const withImages = !state.lightCharts && (settings.covers ?? !state.data.imported)
  const tiles = treemap(visible).map((tile) => ({
    ...tile,
    image:
      withImages && Number.isSafeInteger(tile.id) && tile.id > 0
        ? tile.cover ||
          owned.get(tile.id)?.cover ||
          state.data.posterCovers?.[tile.id] ||
          `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${tile.id}/header.jpg`
        : '',
  }))
  return { recent, source, tiles, total, limit }
}

export function pairedScores(state) {
  return (state.stats.scopedItems || []).filter(
    (item) =>
      Number.isFinite(item.score) &&
      item.score >= 1 &&
      item.score <= 10 &&
      Number.isInteger(item.rate) &&
      item.rate >= 1 &&
      item.rate <= 10,
  )
}

export function filteredScoreGroups(paired, settings = {}) {
  const { year, tag, region, bounds } = settings
  return scoreGroups(
    paired.filter(
      (item) =>
        (!year || year === item.year) &&
        (!tag || item.tags.includes(tag)) &&
        (!region || region === scoreRegion(item)),
    ),
  ).filter((group) => {
    const x = (group.score - 1) / 9
    const y = (10 - group.rate) / 9
    return !bounds || (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom)
  })
}

export const wallModes = {
  perfect: ['满分动画', '个人评分为 10 分'],
  favorites: ['个人偏爱', '个人至少 8 分且比平台高至少 1 分'],
  both: ['双方高分', '个人和平台评分均达到 8 分'],
  disagreement: ['评价分歧', '双方评分相差至少 1 分'],
}

export function posterWall(state) {
  const mode = state.posterChart?.mode ?? 'perfect'
  const items = state.stats.scopedItems || []
  const delta = (item) => item.rate - item.score
  const matched = (item) => item.rate > 0 && item.score > 0
  const criteria = {
    perfect: (item) => item.rate === 10,
    favorites: (item) => item.rate >= 8 && matched(item) && delta(item) >= 1,
    both: (item) => item.rate >= 8 && item.score >= 8,
    disagreement: (item) => matched(item) && Math.abs(delta(item)) >= 1,
  }
  const ordered = items.filter(criteria[mode]).sort((a, b) => {
    if (mode === 'favorites') return delta(b) - delta(a)
    if (mode === 'disagreement') return Math.abs(delta(b)) - Math.abs(delta(a))
    return b.rate - a.rate || (b.score || 0) - (a.score || 0)
  })
  const pageSize = 12
  const pages = Math.max(1, Math.ceil(ordered.length / pageSize))
  const page = Math.min(pages, state.posterChart?.page ?? 1)
  const cards = ordered.slice((page - 1) * pageSize, page * pageSize).map((item) => ({
    ...item,
    image: state.lightCharts ? '' : item.poster || item.cover || state.data.posterCovers?.[item.id],
    detail: `个人 ${item.rate} · ${item.score > 0 ? '平台 ' + num(item.score) : '平台暂无评分'}${item.year ? ' · 首播 ' + item.year : ''}`,
  }))
  return { mode, total: ordered.length, pages, page, cards }
}

export function overviewCharts(state, covers) {
  if (state.platform === 'steam') {
    const map = steamMapData(state, { ...state.steamChart, covers: covers ?? state.steamChart?.covers })
    if (!map.tiles.length) return []
    return [
      {
        kind: 'map',
        title: 'Steam 时长地图',
        note: `${map.recent ? '近两周' : '累计'} · 前 ${map.limit} 款 · 矩形面积代表可见时长占比。`,
        tiles: map.tiles,
        rows: map.tiles.map((tile) => [
          tile.title,
          hours(tile.minutes),
          percent(tile.minutes, map.total),
        ]),
      },
    ]
  }
  const groups = filteredScoreGroups(pairedScores(state), state.scoreChart)
  const wall = posterWall(state)
  const filter = state.scoreChart ?? {}
  const range = states[state.scope ?? 2]
  const charts = []
  if (groups.length)
    charts.push({
      kind: 'scatter',
      title: '个人评分与 Bangumi 评分',
      note: [
        range,
        filter.year,
        filter.tag,
        regions[filter.region],
        filter.bounds && '框选范围',
        `${num(groups.reduce((sum, group) => sum + group.items.length, 0))} 部作品。横轴是平台评分，纵轴是个人评分。`,
      ]
        .filter(Boolean)
        .join(' · '),
      points: groups.map((group) => ({
        x: group.score,
        y: group.rate,
        region: group.region,
        count: group.items.length,
      })),
      rows: groups
        .flatMap((group) => group.items)
        .map((item) => [item.title, `个人 ${num(item.rate)} 分`, `平台 ${num(item.score)} 分`]),
    })
  if (wall.cards.length)
    charts.push({
      kind: 'wall',
      title: wallModes[wall.mode][0] + '海报墙',
      note: `${range} · ${wallModes[wall.mode][1]} · 第 ${wall.page} / ${wall.pages} 组。`,
      cards: wall.cards,
      rows: wall.cards.map((item) => [item.title, item.detail]),
    })
  return charts
}

const chart = (kind, title, note, data) => ({ kind, title, note, ...data })

function steamExtra(state) {
  const games = state.stats.scopedGames || []
  const recent = (state.stats.scopedRecent || []).filter((app) => app.recent > 0)
  const played = games.filter((app) => app.minutes > 0)
  const counts = [
    played.length,
    games.filter((app) => app.minutes === 0).length,
    games.filter((app) => app.minutes == null).length,
  ]
  const charts = []
  if (games.length)
    charts.push(
      chart('ring', 'Steam 启动率', '环形图包含时长未知的应用。启动率由时长已知的应用计算。', {
        series: ['已启动', '未启动', '时长未知'].map((name, i) => ({ name, value: counts[i] })),
        center: percent(counts[0], counts[0] + counts[1]),
        rows: ['已启动', '未启动', '时长未知'].map((name, i) => [name, num(counts[i]) + ' 款']),
      }),
    )
  if (played.length) {
    const total = played.reduce((sum, app) => sum + app.minutes, 0)
    let minutes = 0
    const points = [{ x: 0, y: 0 }]
    const cutoffs = new Map()
    played.forEach((app, i) => {
      minutes += app.minutes
      const part = minutes / total
      if (i % Math.max(1, Math.ceil(played.length / 280)) === 0 || i === played.length - 1)
        points.push({ x: (i + 1) / played.length, y: part })
      for (const goal of [50, 80, 90])
        if (!cutoffs.has(goal) && part >= goal / 100) cutoffs.set(goal, i + 1)
    })
    charts.push(
      chart(
        'curve',
        '累计时长曲线',
        '应用按时长从高到低排列。横轴是已启动应用数，纵轴是累计时长占比。',
        {
          points,
          count: played.length,
          rows: Array.from(cutoffs, ([goal, count]) => [`覆盖 ${goal}% 时长`, `${num(count)} 款`]),
        },
      ),
    )
  }
  const lifetime = rankByMinutes(played, 'minutes')
  const recentRanks = rankByMinutes(recent, 'recent')
  const compared = recent
    .filter((app) => lifetime.has(app.id))
    .slice(0, 8)
    .map((app) => ({
      name: app.title,
      x: lifetime.get(app.id),
      y: recentRanks.get(app.id),
    }))
  if (compared.length)
    charts.push(
      chart(
        'rank',
        '近期与累计排名',
        '最多显示近两周时长靠前的 8 个可比应用，同一时长并列。两侧均以第 1 名为最高。',
        {
          points: compared,
          rows: compared.map((app) => [app.name, `累计第 ${app.x} · 近两周第 ${app.y}`]),
        },
      ),
    )
  const genres = new Map()
  for (const app of played.slice(0, 30))
    for (const name of new Set(app.genres || [])) {
      const group = genres.get(name) ?? { x: 0, y: 0 }
      group.x++
      group.y += app.minutes / 60
      genres.set(name, group)
    }
  const types = [...genres].sort((a, b) => b[1].y - a[1].y).slice(0, 10)
  if (types.length)
    charts.push(
      chart(
        'bubble',
        'Steam 类型分布',
        '使用当前范围时长靠前的至多 30 款应用，显示累计时长最高的 10 个已知类型。一个应用可以计入多个类型。',
        {
          xLabel: '应用数',
          yLabel: '累计小时',
          points: types.map(([name, group]) => ({ name, ...group, size: group.x })),
          rows: types.map(([name, group]) => [name, `${group.x} 款 · ${num(group.y)} 小时`]),
        },
      ),
    )
  return charts
}

function bangumiExtra(state) {
  const all = state.data.items || []
  const scoped = state.stats.scopedItems || []
  const charts = []
  if (all.length) {
    const counts = states
      .slice(1)
      .map((name, i) => ({ name, value: all.filter((item) => item.type === i + 1).length }))
    charts.push(
      chart('ring', 'Bangumi 收藏状态', '对全部已读取收藏分组，包含当前分析范围以外的收藏状态。', {
        series: counts,
        center: num(all.length) + ' 部',
        rows: counts.map((row) => [row.name, `${num(row.value)} 部`]),
      }),
    )
  }
  const paired = pairedScores(state)
  if (paired.length) {
    const bins = Array.from({ length: 10 }, (_, i) => ({ name: String(i + 1), values: [0, 0] }))
    for (const entry of paired) {
      bins[entry.rate - 1].values[0]++
      bins[Math.floor(entry.score) - 1].values[1]++
    }
    charts.push(
      chart(
        'bars',
        '个人与平台评分分布',
        `同一批 ${num(paired.length)} 部作品。个人按整数分分组，平台分向下取整。`,
        {
          series: ['个人', '平台'],
          bins,
          rows: bins.map((bin) => [
            bin.name + ' 分',
            `个人 ${bin.values[0]} 部 · 平台 ${bin.values[1]} 部`,
          ]),
        },
      ),
    )
  }
  const decades = new Map()
  let unknown = 0
  for (const item of scoped) {
    if (/^\d{4}$/.test(item.year)) {
      const decade = Math.floor(Number(item.year) / 10) * 10
      decades.set(decade, (decades.get(decade) || 0) + 1)
    } else unknown++
  }
  if (decades.size) {
    const bins = [...decades]
      .sort((a, b) => a[0] - b[0])
      .map(([year, count]) => ({ name: year + '年代', values: [count] }))
    charts.push(
      chart('bars', '动画首播年代', `使用当前收藏分析范围，缺少首播年份的 ${num(unknown)} 部未入图。`, {
        series: ['作品数'],
        bins,
        rows: bins.map((bin) => [bin.name, `${num(bin.values[0])} 部`]),
      }),
    )
  }
  const top = (state.stats.themes?.topics || []).filter((topic) => topic.rated >= 3).slice(0, 10)
  if (top.length)
    charts.push(
      chart(
        'bubble',
        '题材数量与个人评分',
        '显示当前范围中出现最多的 10 个可比较题材。纵轴是原始均分，每个题材至少有 3 部已评作品。',
        {
          xLabel: '作品数',
          yLabel: '个人均分',
          yMax: 10,
          points: top.map((group) => ({
            name: group.name,
            x: group.count,
            y: group.average,
            size: group.rated,
          })),
          rows: top.map((group) => [
            group.name,
            `${group.count} 部 · 已评 ${group.rated} 部 · 均分 ${group.average.toFixed(2)}`,
          ]),
        },
      ),
    )
  return charts
}

export function extraCharts(state) {
  return state.platform === 'steam' ? steamExtra(state) : bangumiExtra(state)
}
