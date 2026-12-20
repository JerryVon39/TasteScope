import { requestCover } from './runtime.js'
import { num, percent } from './stats.js'

const width = 880
const colors = ['#4b68c6', '#bc5585', '#288780', '#8764be', '#a76725', '#687588']
const ink = '#172544'
const muted = '#536584'
const grid = '#d9e1ee'
const background = '#f5f8fd'
const photoHosts = new Set([
  'lain.bgm.tv',
  'lain.bangumi.lol',
  'avatars.steamstatic.com',
  'avatars.fastly.steamstatic.com',
  'avatars.akamai.steamstatic.com',
  'shared.akamai.steamstatic.com',
  'shared.fastly.steamstatic.com',
  'shared.cloudflare.steamstatic.com',
  'cdn.akamai.steamstatic.com',
  'cdn.cloudflare.steamstatic.com',
])

function canvas(height) {
  const surface = document.createElement('canvas')
  surface.width = width
  surface.height = height
  const ctx = surface.getContext('2d')
  ctx.fillStyle = background
  ctx.fillRect(0, 0, width, height)
  return { surface, ctx }
}

function text(
  ctx,
  value,
  x,
  y,
  { size = 20, color = ink, align = 'left', limit = 820, bold = false } = {},
) {
  ctx.font = `${bold ? 'bold ' : ''}${size}px "Microsoft YaHei","Segoe UI",sans-serif`
  ctx.textAlign = align
  ctx.fillStyle = color
  let label = String(value)
  if (ctx.measureText(label).width > limit) {
    const letters = Array.from(label)
    while (letters.length && ctx.measureText(letters.join('') + '…').width > limit) letters.pop()
    label = letters.join('') + '…'
  }
  ctx.fillText(label, x, y)
}

function line(ctx, x1, y1, x2, y2, color = grid, weight = 1) {
  ctx.strokeStyle = color
  ctx.lineWidth = weight
  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()
}

function box(ctx, x, y, w, h, color) {
  ctx.fillStyle = color
  ctx.fillRect(x, y, w, h)
}

function dot(ctx, x, y, radius, color) {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fill()
}

function cover(ctx, image, x, y, w, h) {
  if (!image) return
  const ratio = Math.max(w / image.width, h / image.height)
  const sw = w / ratio
  const sh = h / ratio
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h)
}

function map(spec, images) {
  const { surface, ctx } = canvas(546)
  const total = spec.tiles.reduce((sum, tile) => sum + tile.minutes, 0)
  spec.tiles.forEach((tile, index) => {
    const x = tile.x * 8.8,
      y = tile.y * 8.8,
      w = tile.width * 8.8,
      h = tile.height * 8.8
    box(ctx, x, y, w, h, colors[index % colors.length])
    cover(ctx, images.get(tile.image), x, y, w, h)
    if (w >= 90 && h >= 40) {
      box(ctx, x, y + h - 39, w, 39, 'rgba(16, 33, 55, 0.85)')
      text(ctx, tile.title, x + 5, y + h - 21, { size: 16, color: '#fff', limit: w - 10, bold: true })
      text(ctx, percent(tile.minutes, total), x + 5, y + h - 5, {
        size: 14,
        color: '#e8eeff',
        limit: w - 10,
      })
    }
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 1
    ctx.strokeRect(x, y, w, h)
  })
  return surface
}

function scatter(spec) {
  const { surface, ctx } = canvas(500)
  const left = 236,
    top = 30,
    edge = 406
  const x = (score) => left + ((score - 1) / 9) * edge
  const y = (score) => top + ((10 - score) / 9) * edge
  text(ctx, '个人评分', left, 23, { color: muted })
  text(ctx, 'Bangumi 评分', left + edge / 2, 482, { align: 'center', color: muted })
  box(ctx, x(8), top, (edge * 2) / 9, (edge * 2) / 9, '#dbe9fa')
  for (let score = 1; score <= 10; score++) {
    line(ctx, x(score), top, x(score), top + edge)
    line(ctx, left, y(score), left + edge, y(score))
    text(ctx, score, x(score), top + edge + 22, { size: 17, align: 'center', color: muted })
    text(ctx, score, left - 11, y(score) + 6, { size: 17, align: 'right', color: muted })
  }
  line(ctx, x(1), y(1), x(10), y(10), muted, 2)
  const color = { both: colors[0], personal: colors[1], platform: colors[3], below: colors[5] }
  for (const point of spec.points) {
    dot(ctx, x(point.x), y(point.y), point.count > 1 ? 10 : 5, color[point.region] ?? colors[5])
    if (point.count > 1)
      text(ctx, point.count > 99 ? '99+' : point.count, x(point.x), y(point.y) + 4, {
        size: 12,
        color: '#fff',
        align: 'center',
        bold: true,
      })
  }
  return surface
}

function wall(spec, images) {
  const columns = Math.min(6, spec.cards.length)
  const step = Math.min(160, width / columns)
  const left = (width - columns * step) / 2
  const { surface, ctx } = canvas(Math.ceil(spec.cards.length / columns) * 252 + 12)
  spec.cards.forEach((card, index) => {
    const x = left + (index % columns) * step + 5
    const y = 6 + Math.floor(index / columns) * 252
    const w = step - 10
    box(ctx, x, y, w, 190, '#ecd5e5')
    text(ctx, card.rate, x + w / 2, y + 109, { size: 46, color: '#8d3d66', align: 'center', bold: true })
    cover(ctx, images.get(card.image), x, y, w, 190)
    text(ctx, card.title, x, y + 211, { size: 16, limit: w, bold: true })
    text(
      ctx,
      `个人 ${num(card.rate)} · ${card.score > 0 ? '平台 ' + num(card.score) : '平台无分'}`,
      x,
      y + 231,
      { size: 14, color: muted, limit: w },
    )
  })
  return surface
}

function ring(spec) {
  const { surface, ctx } = canvas(330)
  const total = spec.series.reduce((sum, row) => sum + row.value, 0)
  let angle = -Math.PI / 2
  spec.series.forEach((row, i) => {
    if (row.value > 0 && total) {
      const next = angle + (row.value / total) * Math.PI * 2
      ctx.beginPath()
      ctx.arc(242, 166, 113, angle, next)
      ctx.lineWidth = 35
      ctx.strokeStyle = colors[i % colors.length]
      ctx.stroke()
      angle = next
    }
    box(ctx, 430, 70 + i * 49, 15, 15, colors[i % colors.length])
    text(ctx, row.name + ' · ' + num(row.value), 455, 84 + i * 49, { size: 22 })
  })
  text(ctx, spec.center, 242, 180, { size: 38, bold: true, align: 'center' })
  return surface
}

const plot = { left: 100, right: 838, top: 48, bottom: 337 }
const axisX = (n) => plot.left + n * (plot.right - plot.left)
const axisY = (n) => plot.bottom - n * (plot.bottom - plot.top)
function axes(ctx, max, xLabel, yLabel) {
  for (let i = 0; i <= 4; i++) {
    const y = axisY(i / 4)
    line(ctx, plot.left, y, plot.right, y)
    text(ctx, num((max * i) / 4), plot.left - 12, y + 7, { align: 'right', size: 18, color: muted })
  }
  text(ctx, xLabel, axisX(0.5), 398, { align: 'center', color: muted })
  text(ctx, yLabel, plot.left, 27, { color: muted })
}

function legend(ctx, points, start) {
  points.forEach((point, i) => {
    const x = i % 2 === 0 ? 104 : 455
    const y = start + Math.floor(i / 2) * 26
    text(ctx, `${i + 1}. ${point.name}`, x, y, {
      size: 16,
      limit: 320,
      color: colors[i % colors.length],
    })
  })
}

function quantitative(spec) {
  const additional = spec.kind === 'bubble' ? 17 + Math.ceil(spec.points.length / 2) * 26 : 0
  const { surface, ctx } = canvas(416 + additional)
  if (spec.kind === 'curve') {
    axes(ctx, 100, '已启动应用数', '累计占比 %')
    for (let i = 0; i <= 4; i++)
      text(ctx, num(Math.round((spec.count * i) / 4)), axisX(i / 4), 366, { align: 'center', size: 18 })
    ctx.beginPath()
    ctx.moveTo(axisX(0), axisY(0))
    for (const point of spec.points) ctx.lineTo(axisX(point.x), axisY(point.y))
    ctx.strokeStyle = colors[0]
    ctx.lineWidth = 4
    ctx.stroke()
  } else if (spec.kind === 'bars') {
    const max = Math.max(4, ...spec.bins.flatMap((bin) => bin.values))
    axes(ctx, max, '', '作品数')
    const step = (plot.right - plot.left) / spec.bins.length
    const w = Math.min(28, (step * 0.7) / spec.series.length)
    spec.bins.forEach((bin, index) => {
      const x = plot.left + step * (index + 0.5)
      bin.values.forEach((value, i) =>
        box(
          ctx,
          x - (w * spec.series.length) / 2 + i * w,
          axisY(value / max),
          w - 1,
          plot.bottom - axisY(value / max),
          colors[i],
        ),
      )
      text(ctx, bin.name, x, 365, { size: 16, align: 'center', limit: step - 3 })
    })
    spec.series.forEach((name, i) =>
      text(ctx, name, plot.left + i * 170, 399, { color: colors[i], bold: true }),
    )
  } else {
    const maxX = Math.max(1, ...spec.points.map((p) => p.x))
    const maxY = spec.yMax ?? Math.max(1, ...spec.points.map((p) => p.y))
    axes(ctx, maxY, spec.xLabel, spec.yLabel)
    for (let i = 0; i <= 4; i++)
      text(ctx, num((maxX * i) / 4), axisX(i / 4), 365, { align: 'center', size: 16 })
    spec.points.forEach((p, i) => {
      const x = axisX(p.x / maxX)
      const y = axisY(p.y / maxY)
      dot(ctx, x, y, Math.min(19, 6 + Math.sqrt(p.size)), colors[i % colors.length])
      text(ctx, i + 1, x, y + 5, { size: 14, align: 'center', color: '#fff', bold: true })
    })
    legend(ctx, spec.points, 432)
  }
  return surface
}

function rank(spec) {
  const { surface, ctx } = canvas(380 + Math.ceil(spec.points.length / 2) * 26)
  const max = Math.max(2, ...spec.points.flatMap((point) => [point.x, point.y]))
  const y = (rank) => 55 + ((rank - 1) * 280) / (max - 1)
  text(ctx, '累计排名', 220, 34, { align: 'center', color: muted })
  text(ctx, '近两周排名', 660, 34, { align: 'center', color: muted })
  line(ctx, 220, 55, 220, 335)
  line(ctx, 660, 55, 660, 335)
  spec.points.forEach((point, i) => {
    const color = colors[i % colors.length]
    line(ctx, 220, y(point.x), 660, y(point.y), color, 3)
    dot(ctx, 220, y(point.x), 5, color)
    dot(ctx, 660, y(point.y), 5, color)
    text(ctx, i + 1, 440, (y(point.x) + y(point.y)) / 2, { size: 16, color, bold: true })
  })
  legend(
    ctx,
    spec.points.map((point) => ({
      name: `${point.name}（${point.x} → ${point.y}）`,
    })),
    382,
  )
  return surface
}

export function drawChart(spec, images = new Map()) {
  if (spec.kind === 'map') return map(spec, images)
  if (spec.kind === 'scatter') return scatter(spec)
  if (spec.kind === 'wall') return wall(spec, images)
  if (spec.kind === 'ring') return ring(spec)
  if (spec.kind === 'rank') return rank(spec)
  return quantitative(spec)
}

// Only send a public Bangumi cover key. Account data and URL parameters stay in the browser.
const coverPath =
  /^\/pic\/cover\/[lcmsg]\/([a-f0-9]{2}\/[a-f0-9]{2}\/[1-9]\d{0,9}(?:_[A-Za-z0-9]{1,32})?\.jpg)$/

export async function loadCover(source, signal) {
  let url
  try {
    url = new URL(source)
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !photoHosts.has(url.hostname) ||
      signal.aborted
    )
      return null
    if (url.hostname === 'lain.bgm.tv' || url.hostname === 'lain.bangumi.lol') {
      const key = coverPath.exec(url.pathname)?.[1]
      if (key) {
        const res = await requestCover(key, signal)
        if (res) {
          if (!res.ok) return null
          const blob = await res.blob()
          if (
            !['image/jpeg', 'image/png', 'image/webp'].includes(
              blob.type.split(';')[0].trim().toLowerCase(),
            )
          )
            return null
          const image = await createImageBitmap(blob)
          if (!signal.aborted) return image
          image.close()
          return null
        }
      }
    }
  } catch {
    return null
  }
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null)
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.referrerPolicy = 'no-referrer'
    const finish = (value) => {
      signal.removeEventListener('abort', abort)
      image.onload = image.onerror = null
      resolve(value)
    }
    const abort = () => {
      finish(null)
      image.removeAttribute('src')
    }
    signal.addEventListener('abort', abort, { once: true })
    image.onload = () => finish(image.width && image.height ? image : null)
    image.onerror = () => finish(null)
    image.src = url.href
  })
}

export async function prepareCharts(specifications, { covers = false, signal } = {}) {
  const images = new Map()
  try {
    if (covers) await loadChartImages(specifications, images, signal)
    signal?.throwIfAborted()
    return specifications.map((spec) => encodeChart(spec, images))
  } finally {
    for (const image of images.values()) image.close?.()
  }
}

async function loadChartImages(specifications, images, signal) {
  const sources = new Set(
    specifications.flatMap((spec) =>
      (spec.tiles || spec.cards || []).map((entry) => entry.image).filter(Boolean),
    ),
  )
  const wait = AbortSignal.timeout(8000)
  const deadline = signal ? AbortSignal.any([signal, wait]) : wait
  // Leave slots for other queries on the local server, which accepts eight concurrent POSTs.
  const queue = sources.values()
  async function loadNext() {
    for (const source of queue) {
      if (deadline.aborted) break
      const image = await loadCover(source, deadline)
      if (image) images.set(source, image)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, sources.size) }, loadNext))
}

function encodeChart(spec, images) {
  const surface = drawChart(spec, images)
  let image = surface.toDataURL()
  if (image.length > 1_800_000) image = surface.toDataURL('image/jpeg', 0.84)
  const rows = spec.rows.slice(0, 80)
  const note = spec.rows.length > rows.length ? spec.note + ` 明细显示前 ${rows.length} 条。` : spec.note
  return { title: spec.title, note, rows, image, aspect: surface.width / surface.height }
}
