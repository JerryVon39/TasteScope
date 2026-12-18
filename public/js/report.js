export const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
export function documentModel(state, range, anonymous) {
  const { data, stats, filtered, platform, caption } = state
  const sections = [
    { title: '统计概览', note: (data.warnings || []).join(' '), rows: stats.metrics },
    ...stats.sections.map((s) => ({
      title: s.title,
      note: s.note,
      rows: s.rows.map((row) => row.cells),
      bars: barWidths(s.rows),
    })),
  ]
  if (range !== 'summary') {
    const entries = range === 'all' ? stats.entries : filtered
    sections.push({
      title: range === 'all' ? '全部已读取列表' : '筛选列表',
      note: `共 ${entries.length} 项，含所有分页`,
      rows: entries.map((x) => x.cells),
    })
  }
  const report = {
    name: anonymous ? '匿名报告' : data.name,
    caption: `${anonymous && platform === 'steam' ? 'Steam 游戏报告' : caption} · ${state.timestamp}`,
    source: `TasteScope · 大调查 v3.0 · ${state.demo ? '虚构示例数据' : data.source || 'Steam Web API'} · 仅供个人参考`,
    sections,
  }
  return { platform, id: anonymous ? '' : data.id, report }
}

function barWidths(rows) {
  const max = Math.max(1, ...rows.map((r) => r.weight))
  return rows.map((r) => Math.min(100, Math.max(0, Math.round((100 * r.weight) / max))))
}

let css
export async function offline({ platform, report: r }) {
  if (!css) {
    const resp = await fetch('/css/report.css')
    if (!resp.ok) throw Error('报告样式加载失败，请重试。')
    css = await resp.text()
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(r.name)} · TasteScope · 大调查</title><style>${css}</style></head>
 <body class="${platform}"><main><header><strong>TasteScope · 大调查 / ${platform}</strong><h1>${esc(r.name)}</h1><p>${esc(r.caption)}</p></header>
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
export async function poster(model) {
  const r = model.report
  const lines = r.sections.reduce((n, s) => n + s.rows.length, 0)
  const h = 310 + r.sections.length * 116 + lines * 68
  if (h > 16000) throw Error('长图超过画布尺寸，请选择统计摘要或下载 HTML。')
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = h
  const ctx = canvas.getContext('2d')
  const ink = '#1c2948',
    accent = model.platform === 'steam' ? '#4056db' : '#bd3771',
    dim = '#576783'
  function text(s, x, y, size, color, width = 944, right = false) {
    ctx.fillStyle = color
    ctx.textAlign = right ? 'right' : 'left'
    ctx.font = `${size > 23 ? 'bold' : 'normal'} ${size}px "Microsoft YaHei",sans-serif`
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
  for (const s of r.sections) {
    text(s.title, 64, y + 52, 31, accent)
    text(s.note, 64, y + 86, 21, dim)
    y += 116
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
  if (!blob) throw Error('长图生成失败，请改用 HTML。')
  download(blob, model, 'png')
}
