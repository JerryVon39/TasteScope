import { historyTime } from './history-compare.js'
import { num, steamScopes } from './stats.js'
import { esc } from './report.js'

export function trendRows(records, current) {
  const steam = current.platform === 'steam'
  const distinct = new Map()
  const selected = records.filter(
    (r) =>
      r.key === current.key &&
      (!steam ||
        (r.scope === current.scope &&
          (r.scope !== 'custom' ||
            (r.excluded &&
              current.excluded &&
              JSON.stringify(r.excluded) === JSON.stringify(current.excluded))))),
  )
  // Multiple saves of a single observation must not inflate the trend.
  for (const r of selected) {
    const key = historyTime(r)
    if (!distinct.has(key) || distinct.get(key).recordedAt < r.recordedAt) distinct.set(key, r)
  }
  let last
  return [...distinct.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, r]) => {
      const base = { time, old: !r.observedAt, partial: r.partial }
      if (steam) {
        const games = r.games
        const hiddenEmpty = !games?.length && r.scope === 'games' && r.unclassified !== 0
        const known = games && !games.some((app) => app.kind === undefined)
        const minutes =
          games && !hiddenEmpty && games.every((app) => Number.isFinite(app.minutes))
            ? games.reduce((sum, app) => sum + app.minutes, 0)
            : null
        let changes = null,
          added = null,
          removed = null
        if (games && last) {
          const prior = new Map(last.map((app) => [app.id, app.kind]))
          let shared = 0
          changes = 0
          for (const app of games) {
            if (!prior.has(app.id)) continue
            shared++
            const old = prior.get(app.id)
            if (old && app.kind && old !== app.kind) changes++
          }
          if (r.scope !== 'games') {
            added = games.length - shared
            removed = last.length - shared
          }
        }
        last = games
        return {
          ...base,
          count: games?.length ?? null,
          recognized: known ? games.filter((app) => app.kind === 'game').length : null,
          hours: minutes === null ? null : minutes / 60,
          changes,
          added,
          removed,
        }
      }
      const rated = r.items.filter((item) => item.rate > 0)
      return {
        ...base,
        count: r.items.length,
        watched: r.items.filter((item) => item.type === 2).length,
        rated: rated.length,
        perfect: rated.filter((item) => item.rate === 10).length,
        score: rated.length ? rated.reduce((sum, item) => sum + item.rate, 0) / rated.length : null,
      }
    })
}

export function renderTrends(root, records, current) {
  const rows = trendRows(records, current)
  const steam = current.platform === 'steam'
  const fields = steam
    ? { count: '纳入的应用', recognized: '已识别游戏', hours: '累计小时' }
    : { count: '动画收藏', watched: '看过', rated: '已评', score: '个人均分', perfect: '满分' }
  const format = (n, key) => (n == null ? '—' : key === 'score' ? n.toFixed(2) : num(n))
  const date = (t) => new Date(t).toLocaleString('zh-CN', { hour12: false })
  root.innerHTML = `<h3>历史趋势 · ${esc(current.name)}</h3>
    <p class="note">${steam ? steamScopes[current.scope] : '全部动画收藏'} · 同一账号与范围。同次查询重复保存仅使用最后一份。旧记录使用保存时间。</p>`
  if (rows.length < 2) {
    root.insertAdjacentHTML(
      'beforeend',
      '<p>至少需要两次同范围的独立观测。自定义范围还需相同的排除列表。</p>',
    )
    return
  }
  const start = Date.parse(rows[0].time),
    end = Date.parse(rows.at(-1).time)
  root.insertAdjacentHTML(
    'beforeend',
    `
    <label>指标 <select id="trendField">${Object.entries(fields)
      .map(([key, title]) => '<option value="' + key + '">' + title + '</option>')
      .join('')}</select></label>
    <div id="trendPlot"></div>
    <p class="note">${steam ? '数量只表示当时可见的记录。原有应用从待分类变成游戏不计入新出现。仅游戏范围无法区分库变化与分类补全。时长不全时曲线断开。' : '折线反映读取时的收藏状态和评分，不能推断实际观看日期。'}</p>
    <details><summary>查看 ${rows.length} 个观测点</summary><ol class="trend-list"></ol></details>`,
  )
  const picker = root.querySelector('#trendField')
  function draw() {
    const key = picker.value
    const valid = rows.map((r) => r[key]).filter(Number.isFinite)
    const low = Math.min(...valid),
      high = Math.max(...valid)
    const plot = root.querySelector('#trendPlot')
    const points = rows.map((r) => ({
      x: 50 + (480 * (Date.parse(r.time) - start)) / (end - start),
      y: r[key] == null ? null : high === low ? 94 : 158 - (128 * (r[key] - low)) / (high - low),
      value: r[key],
      time: r.time,
    }))
    const path = points
      .map(({ x, y }, i) => (y === null ? '' : (points[i - 1]?.y != null ? 'L' : 'M') + x + ' ' + y))
      .join(' ')
    plot.innerHTML = valid.length
      ? `
      <p class="trend-range">${date(rows[0].time)} 至 ${date(rows.at(-1).time)}</p>
      <strong>${format(rows[0][key], key)} → ${format(rows.at(-1)[key], key)}</strong>
      <svg viewBox="0 0 550 185" role="img" aria-label="${fields[key]}按实际读取时间变化，详见观测点">
        ${[30, 94, 158].map((y) => '<path d="M50 ' + y + 'H530" stroke="var(--line)"/>').join('')}
        <text x="45" y="${low === high ? 99 : 35}" text-anchor="end">${format(high, key)}</text>
        ${low === high ? '' : '<text x="45" y="163" text-anchor="end">' + format(low, key) + '</text>'}
        <path d="${path}" stroke="var(--accent)" stroke-width="3" fill="none"/>
        ${points
          .filter((p) => p.y !== null)
          .map(
            (p) =>
              `<circle cx="${p.x}" cy="${p.y}" r="4" fill="var(--accent)"><title>${date(p.time)} · ${format(p.value, key)}</title></circle>`,
          )
          .join('')}
      </svg>`
      : '<p>没有可用数据。</p>'
    root.querySelector('ol').innerHTML = rows
      .map((r) => {
        let note = r.partial ? ' · 部分数据' : ''
        if (r.old) note += ' · 保存时间'
        if (r.added != null) note += ' · 新出现 ' + r.added + ' · 不再出现 ' + r.removed
        if (r.changes) note += ' · 已有应用分类变化 ' + r.changes
        return (
          '<li>' + esc(date(r.time) + ' · ' + fields[key] + ' ' + format(r[key], key) + note) + '</li>'
        )
      })
      .join('')
  }
  picker.onchange = draw
  draw()
}
