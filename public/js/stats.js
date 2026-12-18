export const states = ['全部收藏', '想看', '看过', '在看', '搁置', '抛弃']
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
export const num = (x) => numberFormat.format(x)
const percent = (v, n) => (n ? num((100 * v) / n) + '%' : '—')
const sum = (items, fn) => items.reduce((a, b) => a + fn(b), 0)
const hours = (m) => (m == null ? '—' : m > 0 && m < 60 ? `${m} 分钟` : `${num(m / 60)} 小时`)
const metric = (label, value, note) => [label, String(value), note]
const row = (label, value, detail = '', weight = null) => ({
  cells: [String(label), String(value), String(detail)],
  weight,
})
const block = (title, note, rows) => ({ title, note, rows })
function groups(items, labels, unit, weight = () => 1) {
  const counts = new Map()
  for (const x of items)
    for (const name of new Set(labels(x))) counts.set(name, (counts.get(name) || 0) + weight(x))
  return Array.from(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([k, n]) => row(k, unit ? num(n) + unit : hours(n), '', n))
}
export function steamStats(data) {
  const games = [...(data.games || [])].sort((a, b) => b.minutes - a.minutes)
  const visible = games.filter((g) => g.minutes != null)
  const played = visible.filter((g) => g.minutes > 0)
  const total = sum(visible, (g) => g.minutes)
  const top = played.slice(0, 30)
  const tagged = top.filter((g) => g.genres?.length)
  const recent = [...(data.recent || [])].sort((a, b) => b.recent - a.recent)
  const recentVisible = recent.filter((g) => g.recent != null)
  const share = (n) =>
    percent(
      sum(played.slice(0, n), (g) => g.minutes),
      total,
    )
  const metrics = [
    metric(
      '游戏总数',
      data.games ? num(games.length) : '—',
      data.games
        ? visible.length !== games.length
          ? `时长可见 ${visible.length} / ${games.length} 款`
          : `${num(games.length - played.length)} 款尚未启动`
        : '游戏库不可用',
    ),
    metric(
      '累计游玩',
      data.games && (!games.length || visible.length) ? hours(total) : '—',
      total ? `前 10 款占 ${share(10)}` : '暂无可统计时长',
    ),
    metric(
      '近两周',
      data.recent && (!recent.length || recentVisible.length)
        ? hours(sum(recentVisible, (g) => g.recent))
        : '—',
      data.recent ? `${recent.length} 款游戏有记录` : '近期记录不可用',
    ),
    metric(
      '游戏启动率',
      percent(played.length, visible.length),
      data.games ? `玩过 ${played.length} / ${visible.length} 款` : '暂无数据',
    ),
  ]
  const bands = [0, 1, 60, 600, 3000, 6000, Infinity]
  const sections = [
    block(
      '游玩时长 Top 10',
      `占比按可见游戏总时长计算 · 第一名占 ${share(1)}`,
      played
        .slice(0, 10)
        .map((g) => row(g.title, hours(g.minutes), percent(g.minutes, total), g.minutes)),
    ),
    block(
      '时长分布',
      '仅统计时长可见的游戏',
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
        .map((g) => row(g.title, hours(g.recent), `累计 ${hours(g.minutes)}`, g.recent)),
    ),
    block(
      '类型偏好',
      `按时长前 ${top.length} 款已玩游戏统计，已取得 ${tagged.length} 款标签。多类型分别计入。`,
      groups(tagged, (g) => g.genres, ' 款'),
    ),
  ]
  if (tagged.length)
    sections.push(
      block(
        '各类型游玩时长',
        '多类型游戏重复计入，请勿相加',
        groups(
          tagged,
          (g) => g.genres,
          '',
          (g) => g.minutes,
        ),
      ),
    )
  return {
    metrics,
    sections,
    entries: games.map((g) => ({
      title: g.title,
      type: g.minutes == null ? 3 : g.minutes ? 1 : 2,
      id: g.id,
      cells: [g.title, hours(g.minutes), `占比 ${g.minutes == null ? '—' : percent(g.minutes, total)}`],
    })),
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
  const tags = xs.filter((x) => x.tags.length)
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
      '偏好标签',
      `${tags.length} / ${xs.length} 部有标签 · 前 15 名 · ${xs.filter((x) => x.full).length} 部已补全，其余使用摘要标签`,
      groups(tags, (x) => x.tags, ' 部'),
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
  return {
    metrics,
    sections,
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
