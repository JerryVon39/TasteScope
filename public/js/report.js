import { reportStyles } from './runtime.js'
import { extraCharts, overviewCharts } from './chart-data.js'
import { prepareCharts } from './chart-canvas.js'
import { badgeHighlights, medalNames } from './achievements.js'
import { preferenceModes, preferenceNote, preferenceRows } from './preferences.js'
import { states } from './stats.js'

export const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
export function documentModel(state, range, anonymous) {
  const { data, stats, filtered, platform, caption } = state
  const insights = stats.sections.find((s) => s.kind === 'insights')
  const highlights = badgeHighlights(state)
  const focused = []
  if (state.achievements?.title || highlights.length) {
    focused.push({
      title: '称号与代表徽章',
      note: '依据当前报告的数据计算，仅供娱乐。',
      kind: 'insights',
      rows: [
        ...(state.achievements.title
          ? [['称号', state.achievements.title, `来自「${state.achievements.titleBadge}」成就。`]]
          : []),
        ...highlights.map((badge) => [
          badge.name,
          `${medalNames[badge.tier]} · ${badge.format(badge.value)}`,
          badge.note,
        ]),
      ],
    })
  }
  if (stats.themes && Object.hasOwn(preferenceModes, state.preferenceMode)) {
    const rows = preferenceRows(stats.themes, state.preferenceMode)
    if (rows.length)
      focused.push({
        title: `题材偏好 · ${preferenceModes[state.preferenceMode]}`,
        note: preferenceNote(state.preferenceMode),
        kind: 'insights',
        rows,
      })
  }
  const sections = [
    {
      title: '统计概览',
      note: [stats.scopeNote, stats.classificationNote, ...(data.warnings || [])]
        .filter(Boolean)
        .join(' '),
      rows: stats.metrics,
    },
    ...focused,
    ...[insights, ...stats.sections.filter((s) => s.kind !== 'insights')].filter(Boolean).map((s) => ({
      title: s.title,
      note: s.note,
      rows: s.rows.map((row) => row.cells),
      ...(s.kind === 'insights' ? { kind: 'insights' } : { bars: barWidths(s.rows) }),
    })),
  ]
  if (range !== 'summary') {
    const list = range === 'all' ? 'all' : 'filtered'
    const entries = list === 'all' ? stats.entries : filtered
    const listTitles =
      platform === 'bangumi'
        ? { all: '全部动画收藏', filtered: '按列表筛选导出的动画收藏' }
        : { all: '统计范围内的完整列表', filtered: '统计范围内的筛选列表' }
    const ratingScope =
      platform === 'bangumi' ? `。评分分析范围 · ${states[state.scope ?? 2]}，与本节的列表范围独立` : ''
    sections.push({
      title: listTitles[list],
      note: `共 ${entries.length} 项，含所有分页${ratingScope}`,
      rows: entries.map((x) => x.cells),
    })
  }
  const report = {
    name: anonymous ? '匿名报告' : data.name,
    caption: `${anonymous && platform === 'steam' ? 'Steam 游戏报告' : caption} · ${state.timestamp}`,
    source: `TasteScope · 大调查 v4.0.1 · ${state.demo ? (data.asOf ? '公开示例快照 · ' + data.asOf : '导入示例') : data.source || 'Steam Web API'} · 仅供个人参考`,
    sections,
  }
  return { platform, id: anonymous ? '' : data.id, report }
}

export async function withCharts(model, state, options) {
  const specifications = [...overviewCharts(state), ...extraCharts(state)]
  const charts = await prepareCharts(specifications, {
    ...options,
    covers: Boolean(options?.covers && !state.lightCharts),
  })
  return { ...model, report: { ...model.report, charts } }
}

function barWidths(rows) {
  const max = Math.max(1, ...rows.map((r) => r.weight))
  return rows.map((r) => Math.min(100, Math.max(0, Math.round((100 * r.weight) / max))))
}

let css
export async function offline({ platform, report: r }) {
  if (!css) css = await reportStyles()
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(r.name)} · TasteScope · 大调查</title><style>${css}</style></head>
 <body class="${platform}"><main><header><strong>TasteScope · 大调查 / ${platform}</strong><h1>${esc(r.name)}</h1><p>${esc(r.caption)}</p></header>
 ${(r.charts || [])
   .map(
     (chart) => `<section class="chart-figure"><h2>${esc(chart.title)}</h2>
 <p>${esc(chart.note)}</p><img src="${esc(chart.image)}" alt="${esc(chart.title)}">
 <details><summary>图表数据</summary><ol>${chart.rows.map((row) => `<li>${row.map(esc).join(' · ')}</li>`).join('')}</ol></details></section>`,
   )
   .join('')}
 ${r.sections.map((s) => `<section><h2>${esc(s.title)}</h2><p>${esc(s.note)}</p>${s.rows.map(([label, value, detail], i) => `<div><b>${esc(label)}</b><span>${esc(value)}</span><small>${esc(detail)}</small>${s.bars ? `<i style="width:${s.bars[i]}%"></i>` : ''}</div>`).join('')}</section>`).join('')}
 <footer>${esc(r.source)}</footer></main></body></html>`
}
export function download(blob, model, ext) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  const now = new Date()
  const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '_')
    .slice(0, 15)
  a.download =
    [...new Set([model.platform, model.report.name, model.id, stamp].filter(Boolean))]
      .map((v) =>
        Array.from(String(v).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_'))
          .slice(0, 48)
          .join(''),
      )
      .join('_') +
    '.' +
    ext
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}
export async function renderPoster(model, signal) {
  signal?.throwIfAborted()
  const r = model.report
  const lines = r.sections.reduce((n, s) => n + s.rows.length, 0)
  const charts = r.charts || []
  const chartHeight = charts.reduce((height, chart) => height + Math.ceil(944 / chart.aspect) + 112, 0)
  const baseHeight = 310 + r.sections.length * 116 + lines * 68 + chartHeight
  if (baseHeight > 16000) throw Error('长图超过画布尺寸，请选择统计摘要或下载 HTML。')
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  const ctx = canvas.getContext('2d')
  const ink = '#1c2948',
    accent = model.platform === 'steam' ? '#4056db' : '#bd3771',
    dim = '#576783'
  const font = (size) => `${size > 23 ? 'bold' : 'normal'} ${size}px "Microsoft YaHei",sans-serif`
  function wrap(value, size, width = 944) {
    ctx.font = font(size)
    const lines = []
    let line = ''
    for (const c of value) {
      if (line && ctx.measureText(line + c).width > width) {
        lines.push(line)
        line = c
      } else line += c
    }
    lines.push(line)
    return lines
  }
  const layouts = r.sections.map((section) => ({
    note: wrap(section.note, 21),
    insights:
      section.kind === 'insights'
        ? section.rows.map(([label, value, detail]) => ({
            label: wrap(label, 22),
            value: wrap(value, 28),
            detail: wrap(detail, 21),
          }))
        : null,
  }))
  const insightHeight = ({ label, value, detail }) =>
    label.length * 28 + value.length * 36 + detail.length * 29 + 18
  const extra = layouts.reduce(
    (height, layout) =>
      height +
      (layout.note.length - 1) * 28 +
      (layout.insights?.reduce((n, row) => n + insightHeight(row) - 68, 0) ?? 0),
    0,
  )
  const h = baseHeight + extra
  if (h > 16000) throw Error('长图超过画布尺寸，请选择统计摘要或下载 HTML。')
  canvas.height = h
  function text(s, x, y, size, color, width = 944, right = false) {
    ctx.fillStyle = color
    ctx.textAlign = right ? 'right' : 'left'
    ctx.font = font(size)
    ctx.fillText(s, x, y, width)
  }
  ctx.fillStyle = '#f7f8ff'
  ctx.fillRect(0, 0, 1080, h)
  ctx.fillStyle = accent
  ctx.fillRect(0, 0, 1080, 185)
  text('TasteScope · 大调查   /   ' + model.platform.toUpperCase(), 64, 55, 25, '#fff')
  text(r.name, 64, 116, 45, 'white')
  text(r.caption, 64, 159, 22, 'white')
  let y = 200
  for (const chart of charts) {
    const image = new Image()
    image.src = chart.image
    await image.decode()
    signal?.throwIfAborted()
    const height = Math.ceil(944 / chart.aspect)
    text(chart.title, 64, y + 27, 30, accent)
    text(chart.note, 64, y + 56, 19, dim)
    ctx.drawImage(image, 64, y + 75, 944, height)
    y += height + 112
  }
  for (const [index, s] of r.sections.entries()) {
    const layout = layouts[index]
    text(s.title, 64, y + 52, 31, accent)
    layout.note.forEach((line, i) => text(line, 64, y + 86 + i * 28, 21, dim))
    y += 116 + (layout.note.length - 1) * 28
    if (layout.insights) {
      for (const row of layout.insights) {
        for (const line of row.label) {
          text(line, 64, y + 22, 22, dim)
          y += 28
        }
        for (const line of row.value) {
          text(line, 64, y + 28, 28, accent)
          y += 36
        }
        for (const line of row.detail) {
          text(line, 64, y + 21, 21, ink)
          y += 29
        }
        y += 18
      }
      continue
    }
    for (const [i, [k, v, d]] of s.rows.entries()) {
      if (s.bars) {
        ctx.fillStyle = accent
        ctx.fillRect(64, y + 58, 9.44 * s.bars[i], 4)
      }
      text(k, 64, y + 24, 24, ink, 650)
      text(v, 1016, y + 24, 24, ink, 275, true)
      text(d, 64, y + 51, 19, dim)
      y += 68
    }
  }
  text(r.source, 64, y + 56, 21, dim)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve))
  signal?.throwIfAborted()
  if (!blob) throw Error('长图生成失败，请改用 HTML。')
  return blob
}
