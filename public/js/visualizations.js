import { drawChart } from './chart-canvas.js'
import {
  steamMapData,
  pairedScores,
  filteredScoreGroups,
  regions,
  posterWall,
  wallModes,
  extraCharts,
} from './chart-data.js'
import { esc } from './report.js'
import { hours, num, percent, states } from './stats.js'

const steamLink = (id) => `https://store.steampowered.com/app/${encodeURIComponent(id)}/`
const animeLink = (id) => `https://bgm.tv/subject/${encodeURIComponent(id)}`
const empty = (text) => `<p class="chart-empty">${esc(text)}</p>`
const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`

function showSteam(container, state, picture) {
  const settings = (state.steamChart ??= {
    period: state.stats.scopedGames == null ? 'recent' : 'total',
    size: 10,
    covers: !state.data.imported,
  })
  container.innerHTML = `<section class="card data-chart" aria-labelledby="steamChartTitle">
    <h3 id="steamChartTitle">Steam 时长地图</h3>
    <div class="chart-controls">
      <label>时间范围 <select id="steamChartPeriod">
        <option value="total">累计</option><option value="recent">近两周</option>
      </select></label>
      <label>应用数 <select id="steamChartSize">${[10, 30, 50].map((size) => option(size, `前 ${size} 款`)).join('')}</select></label>
      <label class="chart-check"><input id="steamChartCovers" type="checkbox">加载 Steam 封面</label>
    </div>
    <p class="note">矩形面积代表游玩时长占比。点按或聚焦矩形可查看时长与商店链接。</p>
    <div class="steam-map-body">
      <div class="steam-map"></div>
      <div class="chart-detail" aria-live="polite"></div>
    </div>
  </section>`
  const map = container.querySelector('.steam-map')
  const detail = container.querySelector('.chart-detail')
  const period = container.querySelector('#steamChartPeriod')
  const size = container.querySelector('#steamChartSize')
  const covers = container.querySelector('#steamChartCovers')
  period.value = settings.period
  size.value = String(settings.size)
  covers.checked = !state.lightCharts && settings.covers
  covers.disabled = Boolean(state.lightCharts)

  function draw() {
    const { recent, source, tiles, total } = steamMapData(state, settings)
    if (!tiles.length) {
      map.innerHTML = empty(
        source == null ? '当前没有可用的时长数据。' : '当前统计范围内没有大于零的可见时长。',
      )
      detail.textContent = ''
      return
    }
    map.innerHTML = `<div class="steam-map-plot" role="group" aria-label="时长矩形树图">${tiles
      .map((tile, index) => {
        const label = `${tile.title} · ${hours(tile.minutes)} · ${percent(tile.minutes, total)}`
        const position = `left:${tile.x}%;top:${tile.y / 0.62}%;width:${tile.width}%;height:${tile.height / 0.62}%`
        const showLabel = tile.width >= 13 && tile.height >= 8
        return `<button type="button" class="steam-map-tile${tile.count ? ' steam-map-other' : ''}" data-tile="${index}" style="${position}" aria-label="${esc(label)}" aria-pressed="false">
          ${picture(tile.image, 'steam-map-cover')}
          ${showLabel ? `<span><b>${esc(tile.title)}</b><small>${percent(tile.minutes, total)}</small></span>` : ''}
        </button>`
      })
      .join('')}</div>`
    const marks = Array.from(map.querySelectorAll('[data-tile]'))
    let selected
    function select(index) {
      if (selected === index) return
      const app = tiles[index]
      if (!app) return
      marks[selected]?.setAttribute('aria-pressed', 'false')
      selected = index
      marks[index].setAttribute('aria-pressed', 'true')
      detail.innerHTML = `<h4>${esc(app.title)}</h4>
        <strong class="chart-figure">${hours(app.minutes)}</strong>
        <p>占当前范围 ${recent ? '近两周' : '累计'}可见时长的 ${percent(app.minutes, total)}。</p>
        ${
          app.count
            ? `<p>合计 ${num(app.count)} 款应用。</p>`
            : `<a href="${steamLink(app.id)}" target="_blank" rel="noreferrer">打开 Steam 商店 ↗</a>`
        }`
    }
    for (const [index, mark] of marks.entries()) {
      mark.addEventListener('pointerenter', () => select(index))
      mark.addEventListener('focus', () => select(index))
      mark.addEventListener('click', () => select(index))
    }
    select(0)
  }
  period.onchange = () => {
    settings.period = period.value
    draw()
  }
  size.onchange = () => {
    settings.size = Number(size.value)
    draw()
  }
  covers.onchange = () => {
    settings.covers = covers.checked
    draw()
  }
  draw()
}

function showScatter(container, state) {
  const paired = pairedScores(state)
  if (!paired.length) {
    container.insertAdjacentHTML(
      'beforeend',
      `<section class="card data-chart"><h3>个人评分与 Bangumi 评分</h3>${empty('当前范围内还没有同时具备个人和平台评分的作品。')}</section>`,
    )
    return
  }
  const tags = new Map()
  for (const item of paired)
    for (const tag of new Set(item.tags)) tags.set(tag, (tags.get(tag) || 0) + 1)
  const topTags = [...tags].sort((a, b) => b[1] - a[1]).slice(0, 80)
  const years = Array.from(
    new Set(paired.map((item) => item.year).filter((year) => /^\d{4}$/.test(year))),
  )
    .sort()
    .reverse()
  const settings = (state.scoreChart ??= { region: '', year: '', tag: '', bounds: null })
  if (!Object.hasOwn(regions, settings.region)) settings.region = ''
  if (!years.includes(settings.year)) settings.year = ''
  if (!topTags.some(([tag]) => tag === settings.tag)) settings.tag = ''
  const ticks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  container.insertAdjacentHTML(
    'beforeend',
    `<section class="card data-chart score-chart" aria-labelledby="scoreChartTitle">
    <h3 id="scoreChartTitle">个人评分与 Bangumi 评分</h3>
    <div class="chart-controls">
      <label>首播年份 <select id="scoreYear">${option('', '全部年份')}${years.map((year) => option(year, year)).join('')}</select></label>
      <label>标签 <select id="scoreTag">${option('', '全部标签')}${topTags.map(([tag, count]) => option(tag, `${tag}（${count}）`)).join('')}</select></label>
      <label>评分区域 <select id="scoreRegion">${option('', '全部区域')}${Object.entries(regions)
        .map(([value, label]) => option(value, label))
        .join('')}</select></label>
      <button type="button" id="scoreBrush" aria-pressed="false">框选范围</button>
      <button type="button" id="scoreReset">重置筛选</button>
    </div>
    <p class="note">当前收藏范围内双方均有 1–10 分的作品。对角线表示同分，8 分起算高分。重合点显示作品数。</p>
    <p class="score-count note" aria-live="polite"></p>
    <div class="score-layout">
      <div class="score-axes">
        <span class="score-y-label">个人评分</span>
        <div class="score-plot" role="group" aria-label="个人评分与平台评分散点">
          ${ticks.map((tick) => `<span class="score-tick score-tick-x" style="left:${(tick - 1) / 0.09}%">${tick}</span><span class="score-tick score-tick-y" style="bottom:${(tick - 1) / 0.09}%">${tick}</span>`).join('')}
          <div class="score-threshold" aria-hidden="true"></div>
          <div class="score-marks"></div><div class="score-selection" hidden></div>
        </div>
        <span class="score-x-label">Bangumi 评分</span>
      </div>
      <div class="chart-detail">
        <label for="scorePoint">查看评分点</label>
        <select id="scorePoint" aria-label="查看评分点"></select>
        <div class="score-point-detail" aria-live="polite"></div>
      </div>
    </div>
  </section>`,
  )
  const panel = container.querySelector('.score-chart')
  const plot = panel.querySelector('.score-plot')
  const marks = panel.querySelector('.score-marks')
  const box = panel.querySelector('.score-selection')
  const details = panel.querySelector('.score-point-detail')
  const chooser = panel.querySelector('#scorePoint')
  const year = panel.querySelector('#scoreYear')
  const tag = panel.querySelector('#scoreTag')
  const region = panel.querySelector('#scoreRegion')
  const brush = panel.querySelector('#scoreBrush')
  let groups = []
  let drag
  let brushing = false
  let active

  function select(index) {
    const group = groups[index]
    if (index === active || !group) return
    active = index
    chooser.value = String(index)
    marks.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false')
    marks.children[index]?.setAttribute('aria-pressed', 'true')
    details.innerHTML = `<h4>${group.region === 'mixed' ? '跨评分区域' : regions[group.region]} · ${num(group.items.length)} 部</h4>
      <ul>${group.items
        .slice(0, 12)
        .map(
          (item) =>
            `<li><a href="${animeLink(item.id)}" target="_blank" rel="noreferrer">${esc(item.title)} ↗</a>
        <small>个人 ${num(item.rate)} · 平台 ${num(item.score)}${item.year ? ' · 首播 ' + esc(item.year) : ''}</small></li>`,
        )
        .join('')}</ul>
      ${group.items.length > 12 ? `<p class="note">此处展示前 12 部，可按年份或标签缩小范围。</p>` : ''}`
  }
  function showBox(bounds) {
    box.hidden = !bounds
    if (!bounds) return
    box.style.left = bounds.left * 100 + '%'
    box.style.top = bounds.top * 100 + '%'
    box.style.width = (bounds.right - bounds.left) * 100 + '%'
    box.style.height = (bounds.bottom - bounds.top) * 100 + '%'
  }
  function draw() {
    year.value = settings.year
    tag.value = settings.tag
    region.value = settings.region
    groups = filteredScoreGroups(paired, settings)
    const count = groups.reduce((sum, group) => sum + group.items.length, 0)
    panel.querySelector('.score-count').textContent =
      `${states[state.scope]} · 显示 ${num(count)} / ${num(paired.length)} 部可比较的作品`
    marks.innerHTML = groups
      .map((group, i) => {
        const label = `个人 ${group.rate}，平台约 ${group.score}，${group.items.length} 部`
        const position = `left:${(group.score - 1) / 0.09}%;bottom:${(group.rate - 1) / 0.09}%`
        const count = group.items.length
        return `<button type="button" tabindex="-1" data-point="${i}" class="score-point score-point-${group.region}" style="${position}" aria-label="${esc(label)}" aria-pressed="false">${count > 99 ? '99+' : count > 1 ? count : ''}</button>`
      })
      .join('')
    chooser.disabled = !groups.length
    chooser.innerHTML = groups
      .map((group, i) =>
        option(i, `个人 ${group.rate} · 平台约 ${group.score} · ${group.items.length} 部`),
      )
      .join('')
    active = undefined
    if (groups.length) select(0)
    else details.innerHTML = empty('没有符合当前筛选条件的评分。')
    showBox(settings.bounds)
  }
  function setBrushing(on) {
    brushing = on
    brush.setAttribute('aria-pressed', String(on))
    brush.textContent = on ? '在图内拖动' : '框选范围'
    plot.classList.toggle('is-brushing', on)
  }
  function position(event) {
    const rect = plot.getBoundingClientRect()
    const clamp = (value) => Math.min(1, Math.max(0, value))
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    }
  }
  function bounds(a, b) {
    return {
      left: Math.min(a.x, b.x),
      top: Math.min(a.y, b.y),
      right: Math.max(a.x, b.x),
      bottom: Math.max(a.y, b.y),
    }
  }
  plot.onpointerdown = (event) => {
    if (!brushing || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    plot.setPointerCapture(event.pointerId)
    drag = position(event)
    showBox(bounds(drag, drag))
  }
  plot.onpointermove = (event) => {
    if (drag) showBox(bounds(drag, position(event)))
    else if (!brushing && event.target.closest('[data-point]'))
      select(Number(event.target.closest('[data-point]').dataset.point))
  }
  plot.onpointerup = (event) => {
    if (!drag) return
    const next = bounds(drag, position(event))
    if (next.right - next.left > 0.02 && next.bottom - next.top > 0.02) settings.bounds = next
    drag = null
    setBrushing(false)
    draw()
  }
  plot.onpointercancel = () => {
    drag = null
    setBrushing(false)
    showBox(settings.bounds)
  }
  marks.onclick = (event) => {
    const point = event.target.closest('[data-point]')
    if (point && !brushing) select(Number(point.dataset.point))
  }
  chooser.onchange = () => select(Number(chooser.value))
  for (const [name, field] of [
    ['year', year],
    ['tag', tag],
    ['region', region],
  ]) {
    field.onchange = () => {
      settings[name] = field.value
      settings.bounds = null
      draw()
    }
  }
  brush.onclick = () => setBrushing(!brushing)
  panel.querySelector('#scoreReset').onclick = () => {
    Object.assign(settings, { year: '', tag: '', region: '', bounds: null })
    setBrushing(false)
    draw()
  }
  draw()
}

function showPosterWall(container, state, picture) {
  const settings = (state.posterChart ??= { mode: 'perfect', page: 1 })
  container.insertAdjacentHTML(
    'beforeend',
    `<section class="card data-chart" aria-labelledby="posterTitle">
    <h3 id="posterTitle">动画海报墙</h3>
    <div class="chart-controls"><label>展示范围 <select id="posterMode">${Object.entries(wallModes)
      .map(([key, wall]) => option(key, wall[0]))
      .join('')}</select></label></div>
    <p id="posterScope" class="note" aria-live="polite"></p>
    <div class="poster-grid"></div>
    <div class="poster-controls" hidden><button type="button" id="posterPrev">上一组</button>
    <span id="posterPage" aria-live="polite"></span><button type="button" id="posterNext">下一组</button></div>
  </section>`,
  )
  const grid = container.querySelector('.poster-grid')
  const mode = container.querySelector('#posterMode')
  const controls = container.querySelector('.poster-controls')
  const prev = container.querySelector('#posterPrev')
  const next = container.querySelector('#posterNext')
  mode.value = settings.mode
  function draw() {
    const { mode, cards, page, pages, total } = posterWall(state)
    settings.page = page
    controls.hidden = pages <= 1
    prev.disabled = page <= 1
    next.disabled = page >= pages
    container.querySelector('#posterScope').textContent =
      `${states[state.scope]} · ${wallModes[mode][1]} · ${num(total)} 部${state.data.complete ? '' : '（仅统计已读取部分）'}`
    container.querySelector('#posterPage').textContent = `第 ${page} / ${pages} 组`
    grid.innerHTML = cards.length
      ? cards
          .map(
            (
              item,
            ) => `<article class="perfect-poster"><a href="${animeLink(item.id)}" target="_blank" rel="noreferrer">
          <div class="poster-art"><span aria-hidden="true">${num(item.rate)}</span>${picture(item.image, 'poster-image')}</div>
          <div class="poster-copy"><h4>${esc(item.title)}</h4><p>${esc(item.detail)}</p></div></a></article>`,
          )
          .join('')
      : empty('当前分析范围内没有符合这组评分条件的动画。')
  }
  mode.onchange = () => {
    settings.mode = mode.value
    settings.page = 1
    draw()
  }
  prev.onclick = () => {
    settings.page--
    draw()
  }
  next.onclick = () => {
    settings.page++
    draw()
  }
  draw()
}

function showExtra(container, state) {
  const charts = extraCharts(state)
  if (!charts.length) return
  const deck = document.createElement('div')
  deck.className = 'chart-deck'
  for (const [index, spec] of charts.entries()) {
    const card = document.createElement('section')
    card.className = 'card data-chart'
    const id = 'extraChart' + index
    card.setAttribute('aria-labelledby', id)
    card.innerHTML = `<h3 id="${id}">${esc(spec.title)}</h3><p class="note">${esc(spec.note)}</p>
      <details><summary>查看图表数据</summary><ol>${spec.rows
        .map((row) => `<li>${row.map(esc).join(' · ')}</li>`)
        .join('')}</ol></details>`
    const surface = drawChart(spec)
    surface.className = 'extra-chart'
    surface.setAttribute('role', 'img')
    surface.setAttribute('aria-labelledby', id)
    card.insertBefore(surface, card.querySelector('details'))
    deck.append(card)
  }
  container.append(deck)
}

function revealCharts(container, enabled) {
  if (!enabled || !('IntersectionObserver' in window)) return
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.target.isConnected) observer.unobserve(entry.target)
        else if (entry.isIntersecting) {
          entry.target.animate(
            [
              { opacity: 0.4, transform: 'translateY(6px)' },
              { opacity: 1, transform: 'none' },
            ],
            { duration: 230, easing: 'ease-out' },
          )
          observer.unobserve(entry.target)
        }
      }
    },
    { threshold: 0.08 },
  )
  for (const chart of container.querySelectorAll('.data-chart')) observer.observe(chart)
  return observer
}

export function mountVisualizations(container, state, picture) {
  chartObserver?.disconnect()
  container.innerHTML = `<div class="chart-controls visual-preference">
    <label><input type="checkbox" id="lightCharts">轻量模式</label>
    <span class="note">暂停封面加载和图表动效。</span>
    </div><div class="visual-content"></div>`
  const content = container.querySelector('.visual-content')
  const mode = container.querySelector('#lightCharts')
  mode.checked = Boolean(state.lightCharts)
  function render() {
    chartObserver?.disconnect()
    content.replaceChildren()
    if (state.platform === 'steam') showSteam(content, state, picture)
    else {
      showScatter(content, state)
      showPosterWall(content, state, picture)
    }
    showExtra(content, state)
    chartObserver = revealCharts(
      content,
      !state.lightCharts && !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    )
  }
  mode.onchange = () => {
    state.lightCharts = mode.checked
    render()
  }
  render()
}

let chartObserver

export function animateMetrics(container, state) {
  if (
    state.metricsAnimated ||
    state.lightCharts ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return
  if (state.platform === 'bangumi' && !state.data.complete) return
  state.metricsAnimated = true
  for (const element of container.querySelectorAll('.metrics strong')) {
    const final = element.textContent
    const match = /^([+-]?[\d,]+)(?:\.(\d+))?(\s*(?:%|小时|分钟)?)$/.exec(final)
    if (!match) continue
    const value = Number(match[1].replaceAll(',', '') + (match[2] ? '.' + match[2] : ''))
    const digits = match[2]?.length || 0
    const format = new Intl.NumberFormat('zh-CN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })
    const start = performance.now()
    const frame = (now) => {
      if (!element.isConnected) return
      const progress = Math.min(1, (now - start) / 320)
      element.textContent =
        progress >= 1 ? final : format.format(value * (1 - (1 - progress) ** 3)) + match[3]
      if (progress < 1) requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }
}
