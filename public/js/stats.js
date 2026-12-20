import { analyzeThemes } from './preferences.js'

export const states = ['全部收藏', '想看', '看过', '在看', '搁置', '抛弃']
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
export const num = (x) => numberFormat.format(x)
export const percent = (v, n) => (n ? num((100 * v) / n) + '%' : '—')
const sum = (items, fn) => items.reduce((a, b) => a + fn(b), 0)
export const hours = (m) => (m == null ? '—' : m > 0 && m < 60 ? `${m} 分钟` : `${num(m / 60)} 小时`)
const metric = (label, value, note) => [label, String(value), note]
const row = (label, value, detail = '', weight = null) => ({
  cells: [String(label), String(value), String(detail)],
  weight,
})
const block = (title, note, rows) => ({ title, note, rows })
export const steamScopes = {
  all: '全部应用',
  games: '仅已识别游戏',
  custom: '自定义排除',
}
const appLabels = { game: '游戏', software: '软件 / 工具', unknown: '待分类' }
// These storefronts describe the product as software even when appdetails returns "game".
const knownSoftware = new Set([365670, 431960, 993090, 1366800])

export function steamAppKind(app) {
  if (app.manualKind === 'game' || app.manualKind === 'software') return app.manualKind
  if (knownSoftware.has(app.id) || ['application', 'software', 'tool'].includes(app.appType))
    return 'software'
  return app.appType === 'game' ? 'game' : 'unknown'
}

export function steamStoreCandidates(data) {
  return [...(data.games || [])]
    .filter((app) => app.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 30)
    .filter(
      (app) =>
        !app.storeMetadataLoaded &&
        (!app.appType || (steamAppKind(app) === 'game' && !app.genres?.length)),
    )
}

export function rankByMinutes(apps, field) {
  const ranks = new Map()
  let rank = 0
  let previous
  for (const [index, app] of apps.entries()) {
    if (app[field] !== previous) rank = index + 1
    ranks.set(app.id, rank)
    previous = app[field]
  }
  return ranks
}

export function steamRecentPreferences(played, recent) {
  if (recent === null) return null
  const active = recent.filter((app) => app.recent > 0)
  const lifetimeRank = rankByMinutes(played, 'minutes')
  const recentRank = rankByMinutes(active, 'recent')
  const recentLeaders = active.filter((app) => recentRank.get(app.id) <= 10)
  const recentIds = new Set(recent.map((app) => app.id))
  const rankLabel = (app) =>
    `近两周第 ${recentRank.get(app.id)}，累计第 ${lifetimeRank.get(app.id)}。近两周 ${hours(app.recent)}。`
  const standouts = recentLeaders.filter((app) => {
    const lifetime = lifetimeRank.get(app.id)
    const current = recentRank.get(app.id)
    return lifetime && lifetime - current >= 3
  })
  const favorites = recentLeaders.filter((app) => lifetimeRank.get(app.id) <= 10)
  const recentOnly = recentLeaders.filter((app) => !lifetimeRank.has(app.id))
  const absent = played.filter((app) => lifetimeRank.get(app.id) <= 10 && !recentIds.has(app.id))
  return block('近期偏好', '按当前范围内的 Steam 累计与近两周记录比较，同一时长并列。', [
    ...standouts.slice(0, 3).map((app) => row('近期排名更靠前', app.title, rankLabel(app))),
    ...favorites.slice(0, 3).map((app) => row('双榜常驻', app.title, rankLabel(app))),
    ...recentOnly
      .slice(0, 3)
      .map((app) =>
        row(
          '近期有记录',
          app.title,
          `近两周第 ${recentRank.get(app.id)}，记录 ${hours(app.recent)}。累计排名不可用。`,
        ),
      ),
    ...absent
      .slice(0, 3)
      .map((app) =>
        row(
          '累计热门',
          app.title,
          `累计第 ${lifetimeRank.get(app.id)}，记录 ${hours(app.minutes)}。本次近期列表未出现。`,
        ),
      ),
  ])
}

export function playtimeGini(visible) {
  const values = visible
    .map((g) => g.minutes)
    .filter((m) => Number.isFinite(m) && m >= 0)
    .sort((a, b) => a - b)
  const total = values.reduce((n, value) => n + value, 0)
  if (!total || values.length < 2) return null
  return values.reduce((n, m, i) => n + m * (2 * i + 1 - values.length), 0) / (values.length * total)
}

function steamInsights(played, recent, total, visible) {
  const insights = []
  if (total > 0) {
    insights.push(
      row(
        '累计时长相当于',
        num(total / 1440) + ' 天',
        '按每天 24 小时换算。并行启动的应用可能重复计时。',
      ),
    )
    const leaders = played.slice(0, 10)
    insights.push(
      row(
        '累计时长第一',
        played[0].title,
        `记录 ${hours(played[0].minutes)}，占当前范围内累计时长的 ${percent(played[0].minutes, total)}。`,
      ),
    )
    if (played.length >= 3) {
      const milestones = [50, 80, 90]
      let cumulative = 0
      const reached = []
      for (const [index, app] of played.entries()) {
        cumulative += app.minutes
        while (milestones.length && cumulative * 100 >= milestones[0] * total)
          reached.push(`${milestones.shift()}% 需 ${index + 1} 款`)
        if (!milestones.length) break
      }
      insights.push(
        row(
          '时长集中度',
          reached.join(' · '),
          `在已启动应用中，${[3, 5, 10]
            .filter((n) => n <= played.length)
            .map(
              (n) =>
                `前 ${n} 款占 ${percent(
                  sum(leaders.slice(0, n), (app) => app.minutes),
                  total,
                )}`,
            )
            .join('，')}。`,
        ),
      )
    }
  }
  const gini = playtimeGini(visible)
  if (gini !== null) {
    insights.push(
      row(
        '游玩时长基尼系数',
        gini.toFixed(3),
        `统计 ${visible.length} 款时长可见的应用，含 ${visible.length - played.length} 款未启动。越接近 1，时长越集中在少数应用上。`,
      ),
    )
  }
  const recentTotal = sum(recent, (app) => app.recent)
  if (recentTotal > 0) {
    const first = recent[0]
    const rank = rankByMinutes(played, 'minutes').get(first.id)
    insights.push(
      row(
        '近两周时长第一',
        first.title,
        `${hours(first.recent)}，占当前可见近期时长的 ${percent(first.recent, recentTotal)}。${rank ? `累计时长排第 ${rank}。` : ''}`,
      ),
    )
  }
  return insights
}
function groups(items, labels, unit, weight = () => 1) {
  const counts = new Map()
  for (const x of items)
    for (const name of new Set(labels(x))) counts.set(name, (counts.get(name) || 0) + weight(x))
  return Array.from(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([k, n]) => row(k, unit ? num(n) + unit : hours(n), '', n))
}
export function steamStats(data, scope = 'all', excluded = new Set(), manual = new Map()) {
  const withAppType = (app) => ({
    ...app,
    appType: app.appType ?? data.appTypes?.[app.id],
    manualKind: manual.get(app.id) ?? app.manualKind,
  })
  const library = (data.games || []).map(withAppType).sort((a, b) => b.minutes - a.minutes)
  const owned = new Map(library.map((app) => [app.id, app]))
  const recent = [...(data.recent || [])]
    .map((app) => ({
      ...withAppType(app),
      manualKind: manual.get(app.id) ?? owned.get(app.id)?.manualKind ?? app.manualKind,
      appType: owned.get(app.id)?.appType ?? app.appType ?? data.appTypes?.[app.id],
    }))
    .sort((a, b) => b.recent - a.recent)
  const recentOnly = recent.filter((app) => !owned.has(app.id))
  const inScope = (app) =>
    scope === 'games' ? steamAppKind(app) === 'game' : scope !== 'custom' || !excluded.has(app.id)
  const games = library.filter(inScope)
  const visible = games.filter((g) => g.minutes != null)
  const played = visible.filter((g) => g.minutes > 0)
  const total = sum(visible, (g) => g.minutes)
  const top = played.slice(0, 30)
  const tagged = top.filter((g) => g.genres?.length)
  const recentScope = recent.filter(inScope)
  const recentVisible = recentScope.filter((g) => g.recent != null)
  const classified = { game: 0, software: 0, unknown: 0 }
  for (const app of library) classified[steamAppKind(app)]++
  const hiddenLibrary =
    !games.length && (data.incompleteClassification || (scope === 'games' && classified.unknown > 0))
  const hiddenRecent =
    !recentScope.length &&
    (data.incompleteRecentClassification ||
      (scope === 'games' && recent.some((app) => steamAppKind(app) === 'unknown')))
  const removed = library.length - games.length
  const recentRemoved = recent.length - recentScope.length
  const libraryNote = data.games
    ? `游戏库纳入 ${games.length} / ${library.length} 款，排除 ${removed} 款。`
    : '游戏库不可用。'
  const recentNote = data.recent
    ? `近两周纳入 ${recentScope.length} / ${recent.length} 条，排除 ${recentRemoved} 条。`
    : '近期记录不可用。'
  const scopeNote = `统计范围 · ${steamScopes[scope]}。 ${libraryNote} ${recentNote}`
  const classificationNote = data.games
    ? `分类覆盖 ${percent(library.length - classified.unknown, library.length)} · 游戏 ${classified.game} 款、软件 / 工具 ${classified.software} 款、待分类 ${classified.unknown} 款。含手动标记 ${library.filter((app) => app.manualKind).length} 款。`
    : ''
  const share = (n) =>
    percent(
      sum(played.slice(0, n), (g) => g.minutes),
      total,
    )
  const metrics = [
    metric(
      scope === 'games' ? '已识别游戏数' : '应用总数',
      data.games ? num(games.length) : '—',
      data.games
        ? visible.length !== games.length
          ? `时长可见 ${visible.length} / ${games.length} 款`
          : `${num(games.length - played.length)} 款尚未启动`
        : '游戏库不可用',
    ),
    metric(
      '累计游玩',
      data.games && !hiddenLibrary && (!games.length || visible.length) ? hours(total) : '—',
      hiddenLibrary ? '仍有待分类应用' : total ? `前 10 款占 ${share(10)}` : '暂无可统计时长',
    ),
    metric(
      '近两周',
      data.recent && !hiddenRecent && (!recentScope.length || recentVisible.length)
        ? hours(sum(recentVisible, (g) => g.recent))
        : '—',
      hiddenRecent
        ? '仍有待分类的近期记录'
        : data.recent
          ? `${recentScope.length} 款应用有记录`
          : '近期记录不可用',
    ),
    metric(
      '启动率',
      percent(played.length, visible.length),
      data.games ? `启动过 ${played.length} / ${visible.length} 款` : '暂无数据',
    ),
  ]
  const bands = [0, 1, 60, 600, 3000, 6000, Infinity]
  const sections = [
    block(
      '游玩时长 Top 10',
      `占比按当前范围可见应用的总时长计算 · 第一名占 ${share(1)}`,
      played
        .slice(0, 10)
        .map((g) => row(g.title, hours(g.minutes), percent(g.minutes, total), g.minutes)),
    ),
    block(
      '时长分布',
      '仅统计时长可见的应用',
      data.games
        ? [
            '从未启动',
            '不足 1 小时',
            '1 至不足 10 小时',
            '10 至不足 50 小时',
            '50 至不足 100 小时',
            '100 小时以上',
          ].map((name, i) => {
            const n = visible.filter((g) => g.minutes >= bands[i] && g.minutes < bands[i + 1]).length
            return row(name, n + ' 款', percent(n, visible.length), n)
          })
        : [],
    ),
    block(
      '最近两周',
      '按近两周时长排序，展示前 10 款',
      recentVisible
        .slice(0, 10)
        .map((g) =>
          row(
            g.title,
            hours(g.recent),
            `累计 ${hours(g.minutes ?? owned.get(g.id)?.minutes)}`,
            g.recent,
          ),
        ),
    ),
    block(
      '类型偏好',
      `按时长前 ${top.length} 款已启动应用统计，已取得 ${tagged.length} 款标签。多类型分别计入。`,
      groups(tagged, (g) => g.genres, ' 款'),
    ),
  ]
  if (tagged.length)
    sections.push(
      block(
        '各类型游玩时长',
        '多类型应用重复计入',
        groups(
          tagged,
          (g) => g.genres,
          '',
          (g) => g.minutes,
        ),
      ),
    )
  const recentPreferences = steamRecentPreferences(played, data.recent == null ? null : recentScope)
  if (recentPreferences?.rows.length) sections.push(recentPreferences)
  const entry = (app) => ({
    title: app.title,
    type: app.minutes == null ? 3 : app.minutes ? 1 : 2,
    id: app.id,
    included: inScope(app),
    cells: [
      app.title,
      hours(app.minutes),
      `${appLabels[steamAppKind(app)]} · 占比 ${inScope(app) && app.minutes != null ? percent(app.minutes, total) : '—'}`,
    ],
  })
  sections.push({
    ...block('数据解读', scopeNote, steamInsights(played, recentVisible, total, visible)),
    kind: 'insights',
  })
  return {
    metrics,
    sections,
    scopeNote,
    classificationNote,
    incompleteClassification: data.incompleteClassification === true,
    incompleteRecentClassification: Boolean(hiddenRecent),
    // “仅已识别游戏”隐藏了未知项，评估分类覆盖时仍需计入。手动排除则尊重用户选择。
    unclassified:
      data.games == null
        ? null
        : scope === 'custom'
          ? games.filter((app) => steamAppKind(app) === 'unknown').length
          : classified.unknown,
    scopedGames: data.games === null ? null : games,
    scopedRecent: data.recent === null ? null : recentScope,
    entries: games.map(entry),
    applicationEntries: library.map(entry).concat(
      recentOnly.map((app) => ({
        ...entry(app),
        // Positive recent activity proves a launch. No recent activity cannot prove zero lifetime.
        type: app.recent > 0 || app.minutes > 0 ? 1 : app.minutes === 0 ? 2 : 3,
        cells: [app.title, hours(app.recent), `${appLabels[steamAppKind(app)]} · 仅出现在近期记录`],
      })),
    ),
    top,
  }
}
const scores = (xs) =>
  xs.map((x) => row(x.title, `${x.rate} 分`, x.score ? `平台 ${x.score} 分` : '平台暂无评分', x.rate))
function distribution(xs, key) {
  return Array.from({ length: 10 }, (_, i) => {
    const n = xs.filter((x) => Math.min(Math.floor(x[key]), 10) === i + 1).length
    return row(String(i + 1) + ' 分', `${n} 部`, percent(n, xs.length), n)
  }).reverse()
}

function bangumiInsights(items, rated, compared, scope, median) {
  if (!items.length) return []
  const note = `范围为「${states[scope]}」，已读取 ${items.length} 部。`
  const insights = [
    row(
      '评分覆盖率',
      percent(rated.length, items.length),
      `${note} 已评 ${rated.length} 部，未评 ${items.length - rated.length} 部。`,
    ),
  ]
  if (!rated.length) return insights

  const counts = Array(11).fill(0)
  for (const item of rated) counts[item.rate]++
  const maxCount = Math.max(...counts)
  const modes = counts
    .map((n, score) => (n === maxCount ? score : null))
    .filter((score) => score !== null)
  const average = sum(rated, (item) => item.rate) / rated.length
  const deviation = Math.sqrt(sum(rated, (item) => (item.rate - average) ** 2) / rated.length)
  insights.push(
    row(
      '个人评分习惯',
      `最常给 ${modes.join(' / ')} 分 · 中位数 ${median}`,
      `样本 ${rated.length} 部。9 分及以上占 ${percent(counts[9] + counts[10], rated.length)}，满分 ${counts[10]} 部，占 ${percent(counts[10], rated.length)}，标准差 ${deviation.toFixed(2)} 分。`,
    ),
  )

  const paired = compared.length
  if (paired >= 5) {
    const personal = sum(compared, (item) => item.rate) / paired
    const platform = sum(compared, (item) => item.score) / paired
    const difference = personal - platform
    const absolute = sum(compared, (item) => Math.abs(item.rate - item.score)) / paired
    const title =
      difference >= 0.05
        ? '平均给分高于平台'
        : difference <= -0.05
          ? '平均给分低于平台'
          : '平均给分接近平台'
    insights.push(
      row(
        title,
        `${difference > 0 ? '+' : ''}${difference.toFixed(2)} 分`,
        `双方都有评分的 ${paired} 部，个人均分 ${personal.toFixed(2)}，平台均分 ${platform.toFixed(2)}，平均绝对分差 ${absolute.toFixed(2)}。`,
      ),
    )
    // A constant decimal score can have a non-zero residual after floating-point averaging.
    if (
      paired >= 10 &&
      compared.some((item) => item.rate !== compared[0].rate) &&
      compared.some((item) => item.score !== compared[0].score)
    ) {
      const denominator = Math.sqrt(
        sum(compared, (item) => (item.rate - personal) ** 2) *
          sum(compared, (item) => (item.score - platform) ** 2),
      )
      if (denominator > 0) {
        const correlation =
          sum(compared, (item) => (item.rate - personal) * (item.score - platform)) / denominator
        insights.push(
          row(
            '评分走势相关性',
            correlation.toFixed(2),
            `同一组 ${paired} 部作品。接近 +1 表示升降较一致，接近 -1 表示升降方向较相反。`,
          ),
        )
      }
    }
  } else {
    insights.push(row('与平台比对', `${paired} 部可比`, '至少有 5 部双方都评分的作品才生成比较解读。'))
  }

  const favorite = compared
    .filter((item) => item.rate >= 8 && item.rate - item.score >= 1)
    .sort((a, b) => b.rate - b.score - (a.rate - a.score))[0]
  if (favorite) {
    insights.push(
      row(
        '个人更偏爱的一部',
        favorite.title,
        `个人 ${favorite.rate} 分，平台 ${favorite.score} 分，相差 +${(favorite.rate - favorite.score).toFixed(1)} 分。`,
      ),
    )
  } else if (counts[10]) {
    insights.push(row('满分作品之一', rated[0].title, `当前范围共给出 ${counts[10]} 个满分。`))
  }
  return insights
}

export function bangumiStats(data, scope = 2) {
  const items = data.items
  const xs = scope ? items.filter((x) => x.type === scope) : items
  const rated = xs.filter((x) => x.rate > 0).sort((a, b) => b.rate - a.rate)
  const platform = xs.filter((x) => x.score > 0)
  const compared = rated.filter((x) => x.score > 0)
  const n = rated.length
  const median = n ? (rated[Math.floor(n / 2)].rate + rated[Math.ceil(n / 2) - 1].rate) / 2 : 0
  const diff = (x) => x.rate - x.score
  const avg = (x) => (x.length ? (sum(x, diff) / x.length).toFixed(2) : '—')
  const watched = items.filter((x) => x.type === 2).length
  const metrics = [
    metric(
      '动画收藏',
      num(items.length),
      data.complete ? '全部公开动画' : `当前已读取 · 共 ${data.total} 部`,
    ),
    metric('看过', num(watched), `占收藏 ${percent(watched, items.length)}`),
    metric(
      '个人均分',
      n ? (sum(rated, (x) => x.rate) / n).toFixed(2) : '—',
      n ? `中位数 ${median} · 已评 ${n} 部` : '当前范围没有评分',
    ),
    metric('平均评分差', avg(compared), `个人减平台 · ${compared.length} 部可比`),
  ]
  const themes = analyzeThemes(xs)
  const dates = xs.filter((x) => /^\d{4}$/.test(x.year))
  const sections = [
    block(
      '个人评分分布',
      `${states[scope]} · ${n} 部已评分，${xs.length - n} 部未评分`,
      n ? distribution(rated, 'rate') : [],
    ),
    block(
      '收藏状态',
      '全部已读取的动画收藏',
      states.slice(1).map((name, i) => {
        const count = items.filter((x) => x.type === i + 1).length
        return row(name, `${count} 部`, percent(count, items.length), count)
      }),
    ),
    block(
      '题材覆盖',
      `${themes.covered} / ${xs.length} 部可识别题材 · 按当前范围标注次数排序 · 前 15 名`,
      themes.topics
        .slice(0, 15)
        .map((topic) => row(topic.name, `${num(topic.count)} 部`, '', topic.count)),
    ),
    block(
      '首播年份',
      `${dates.length} / ${xs.length} 部有首播日期 · 数量前 15 名`,
      groups(dates, (x) => [x.year], ' 部'),
    ),
    block('个人高分作品', '按个人评分排序，展示前 10 部', scores(rated.slice(0, 10))),
    block(
      '平台评分分布',
      `${platform.length} 部有平台评分 · 按整数向下取整`,
      platform.length ? distribution(platform, 'score') : [],
    ),
    block(
      '我更喜欢的作品',
      '个人评分至少 8 分，且比平台高 1 分及以上',
      scores(
        compared
          .filter((x) => x.rate >= 8 && diff(x) >= 1)
          .sort((a, b) => diff(b) - diff(a))
          .slice(0, 10),
      ),
    ),
    block(
      '评分分歧',
      '按个人与平台评分差的绝对值排序',
      compared
        .filter((x) => diff(x) !== 0)
        .sort((a, b) => Math.abs(diff(b)) - Math.abs(diff(a)))
        .slice(0, 10)
        .map((x) =>
          row(
            x.title,
            (diff(x) > 0 ? '+' : '') + diff(x).toFixed(1),
            `个人 ${x.rate} · 平台 ${x.score}`,
            Math.abs(diff(x)),
          ),
        ),
    ),
  ]
  const scopeNote = `解读范围 · ${states[scope]}${data.complete ? '' : '（只统计已读取部分）'}`
  for (const group of themes.groups) {
    if (group.label !== '制作公司' && group.label !== '首播年代') continue
    const rows = group.items
      .filter((item) => item.rated >= 3)
      .map((item) =>
        row(
          item.name,
          (item.total / item.rated).toFixed(2) + ' 分',
          `${item.rated} 部已评 / ${item.count} 部`,
          item.total / item.rated,
        ),
      )
    if (rows.length)
      sections.push(
        block(
          group.label + '与个人评分',
          '按当前范围数量前六组，至少 3 部已评才展示均分。依据首播年份和可识别的制作公司标签。',
          rows,
        ),
      )
  }
  sections.push({
    ...block('数据解读', scopeNote, bangumiInsights(xs, rated, compared, scope, median)),
    kind: 'insights',
  })
  return {
    metrics,
    sections,
    scopeNote,
    scopedItems: xs,
    themes,
    entries: items.map((x) => ({
      title: x.title,
      type: x.type,
      cover: x.cover,
      comment: x.comment,
      id: x.id,
      cells: [x.title, states[x.type] || '其他', `个人 ${x.rate || '—'} · 平台 ${x.score || '—'}`],
    })),
  }
}
