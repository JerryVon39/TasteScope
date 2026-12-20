export const shareSizes = {
  square: [1080, 1080],
  portrait: [1080, 1920],
  landscape: [1920, 1080],
}

const themes = {
  sky: { bg: '#dceefe', panel: '#f5faff', ink: '#112c54', muted: '#425d80', accent: '#2557ae' },
  mint: { bg: '#cceae1', panel: '#f4fffb', ink: '#0a3430', muted: '#395f5c', accent: '#06665d' },
  night: { bg: '#0d152a', panel: '#172644', ink: '#f6f8ff', muted: '#b3c5e1', accent: '#a5bdff' },
  rose: { bg: '#2b162c', panel: '#432640', ink: '#fff4f8', muted: '#e8bfd4', accent: '#ffabce' },
  paper: { bg: '#ebe7dc', panel: '#fffbf1', ink: '#20292a', muted: '#4d605d', accent: '#356c66' },
}

export const sharePlatforms = { steam: 'Steam', bangumi: 'Bangumi' }

// Fixed QR for https://jerryvon39.github.io/TasteScope/, with a four-module quiet zone.
const siteQR = [
  '0000000000000000000000000000000000000',
  '0000000000000000000000000000000000000',
  '0000000000000000000000000000000000000',
  '0000000000000000000000000000000000000',
  '0000111111101111101111100011111110000',
  '0000100000100100100010111010000010000',
  '0000101110100111001011001010111010000',
  '0000101110101010111110101010111010000',
  '0000101110101011010110000010111010000',
  '0000100000101101011010010010000010000',
  '0000111111101010101010101011111110000',
  '0000000000001010000011100000000000000',
  '0000100010111100100011001111110010000',
  '0000101110010000111010100111111110000',
  '0000000110100000001100001101100010000',
  '0000011110001110001101011011010110000',
  '0000001100111010001001111101000100000',
  '0000110011010000101111100111111110000',
  '0000110000110001111110100011111010000',
  '0000010101001001101101011101000110000',
  '0000100001111100111011001101000100000',
  '0000100010010001001111101011110110000',
  '0000001000111001011101001000001010000',
  '0000000101010011010011100000000110000',
  '0000111000111101010011001111110010000',
  '0000000000001011011111101000100010000',
  '0000111111101001100100111010111010000',
  '0000100000100111001111101000100110000',
  '0000101110101100111001111111110010000',
  '0000101110100110010111100100000010000',
  '0000101110100001011110100100011110000',
  '0000100000100101010101111001110110000',
  '0000111111101100111010011010010100000',
  '0000000000000000000000000000000000000',
  '0000000000000000000000000000000000000',
  '0000000000000000000000000000000000000',
  '0000000000000000000000000000000000000',
]

function box(ctx, x, y, w, h, color) {
  ctx.fillStyle = color
  ctx.fillRect(x, y, w, h)
}

function text(ctx, value, x, y, size, color, limit, weight = 500) {
  ctx.fillStyle = color
  ctx.font = `${weight} ${size}px "Microsoft YaHei", "Segoe UI", sans-serif`
  let label = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (ctx.measureText(label).width > limit) {
    const characters = Array.from(label)
    let low = 0
    let high = characters.length
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (ctx.measureText(characters.slice(0, middle).join('') + '…').width > limit) high = middle - 1
      else low = middle
    }
    label = characters.slice(0, low).join('') + '…'
  }
  ctx.fillText(label, x, y)
}

function picture(ctx, image, x, y, w, h) {
  const ratio = Math.max(w / image.width, h / image.height)
  const sw = w / ratio
  const sh = h / ratio
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h)
}

function paintWork(ctx, work, x, y, w, h, palette, accent, image) {
  box(ctx, x, y, w, h, palette.bg)
  if (image) {
    // Keep the artwork separate from the text so every cover has readable labels.
    const coverWidth = Math.min(Math.round(w * 0.31), h * 1.4)
    picture(ctx, image, x, y, coverWidth, h)
    x += coverWidth
    w -= coverWidth
  }
  box(ctx, x, y, 5, h, accent)
  const titleSize = Math.min(h < 80 ? 28 : 38, Math.round(w / 10))
  text(ctx, work.title, x + 20, y + h / 2 - 3, titleSize, palette.ink, w - 38, 700)
  text(ctx, work.detail, x + 20, y + h / 2 + Math.min(29, h / 2 - 8), 21, palette.muted, w - 38)
}

function paintPlatform(ctx, report, area, palette, accent, images) {
  const { x, y, w, h } = area
  const tall = h > 900
  const wide = w >= 800
  const split = wide && !tall && report.works.length > 0
  const pad = wide ? 46 : 30
  const left = x + pad
  const inner = w - 2 * pad
  const right = x + w - pad
  const mainWidth = split ? Math.round(inner * 0.48) : inner
  const { ink, muted } = palette
  box(ctx, x, y, w, h, palette.panel)
  box(ctx, x, y, w, 6, accent)

  const heading = sharePlatforms[report.platform] + (report.demo ? ' · 公开示例' : '')
  const identityOffset = tall ? 44 : 0
  text(ctx, heading, left, y + 62 + identityOffset, 30, muted, mainWidth, 700)
  const avatar = images.get(report.avatar)
  const shift = avatar ? 70 : 0
  if (avatar) picture(ctx, avatar, left, y + 81 + identityOffset, 52, 52)
  const title = report.name || (report.platform === 'steam' ? '游戏记录' : '动画收藏')
  text(ctx, title, left + shift, y + 127 + identityOffset, wide ? 48 : 42, ink, mainWidth - shift, 750)
  text(ctx, report.scope, left, y + 166 + identityOffset, 23, muted, mainWidth)

  const [main, ...other] = report.metrics
  const mainY = y + (tall ? 430 : 279)
  text(ctx, main[0], left, mainY - (tall ? 108 : 65), 23, muted, mainWidth)
  text(ctx, main[1], left, mainY, tall ? 90 : wide ? 60 : 54, ink, mainWidth, 750)
  const otherY = mainY + (tall ? 125 : 88)
  const metricWidth = mainWidth / other.length
  other.forEach(([label, value], index) => {
    const column = left + metricWidth * index
    text(ctx, label, column, otherY - 39, 21, muted, metricWidth - 12)
    text(ctx, value, column, otherY, wide ? 35 : 30, ink, metricWidth - 12, 700)
  })

  if (report.title || report.badges.length) {
    const top = otherY + 35
    box(ctx, left, top, mainWidth, 2, accent)
    text(ctx, report.title, left, top + 34, 25, ink, mainWidth, 700)
    text(ctx, report.badges.join('　·　'), left, top + (report.title ? 61 : 34), 19, muted, mainWidth)
  }

  if (!report.works.length) return
  const workX = split ? left + mainWidth + 38 : left
  const workWidth = right - workX
  const workY = split ? y + 137 : tall ? y + 770 : y + 492
  const columnCount = tall ? report.works.length : 1
  const workGap = 12
  const tileWidth = (workWidth - (columnCount - 1) * workGap) / columnCount
  const tileHeight = tall ? 510 : split ? 126 : 64
  text(ctx, '代表作品', workX, workY - 12, 22, muted, workWidth, 700)
  report.works.forEach((work, index) => {
    const columnX = workX + (tall ? index * (tileWidth + workGap) : 0)
    const rowY = workY + (tall ? 0 : index * (tileHeight + workGap))
    const image = images.get(work.image)
    if (tall && image) {
      const artHeight = tileHeight - 120
      picture(ctx, image, columnX, rowY, tileWidth, artHeight)
      paintWork(ctx, work, columnX, rowY + artHeight, tileWidth, 120, palette, accent)
    } else {
      paintWork(ctx, work, columnX, rowY, tileWidth, tileHeight, palette, accent, image)
    }
  })
}

function paintQR(ctx, x, y) {
  const size = 3
  box(ctx, x, y, siteQR[0].length * size, siteQR.length * size, '#ffffff')
  siteQR.forEach((row, j) =>
    Array.from(row).forEach((value, i) => {
      if (value === '1') box(ctx, x + i * size, y + j * size, size, size, '#171b24')
    }),
  )
}

function grid(ctx, report, area, palette, accent, images) {
  const { x, y, w, h } = area
  const gap = 12
  const tileWidth = (w - gap * 2) / 3
  const tileHeight = (h - gap * 2) / 3
  for (let index = 0; index < 9; index++) {
    const item = report.works[index]
    const left = x + (index % 3) * (tileWidth + gap)
    const top = y + Math.floor(index / 3) * (tileHeight + gap)
    box(ctx, left, top, tileWidth, tileHeight, palette.panel)
    const art = images.get(item?.image)
    if (art) picture(ctx, art, left, top, tileWidth, tileHeight - 74)
    else
      text(
        ctx,
        String(index + 1).padStart(2, '0'),
        left + 18,
        top + (tileHeight - 74) / 2 + 20,
        56,
        accent,
        tileWidth - 36,
        800,
      )
    if (item) {
      text(ctx, item.title, left + 14, top + tileHeight - 43, 25, palette.ink, tileWidth - 28, 750)
      text(ctx, item.detail, left + 14, top + tileHeight - 13, 19, palette.muted, tileWidth - 28)
    }
  }
}

export function drawShare(canvas, model, images = new Map()) {
  const [width, height] = shareSizes[model.size]
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })
  const palette = themes[model.theme]
  const accent = model.accent || palette.accent
  const margin = 64
  const portrait = height > width
  const gap = 26
  const count = model.reports.length
  const columns = portrait ? 1 : count
  const rows = portrait ? count : 1
  const contentWidth = width - 2 * margin
  const contentY = 280
  const contentHeight = height - contentY - 146
  const w = (contentWidth - (columns - 1) * gap) / columns
  const h = (contentHeight - (rows - 1) * gap) / rows

  box(ctx, 0, 0, width, height, palette.bg)
  if (model.background) {
    ctx.save()
    ctx.globalAlpha = 0.28
    picture(ctx, model.background, 0, 0, width, height)
    ctx.restore()
  }
  box(ctx, 0, 0, width, 12, accent)
  ctx.save()
  ctx.translate(width - 152, 130)
  ctx.strokeStyle = accent
  ctx.globalAlpha = 0.27
  ctx.lineWidth = 3
  for (const radius of [38, 63, 91]) {
    ctx.beginPath()
    ctx.arc(0, 0, radius, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.restore()
  text(ctx, 'TASTESCOPE', margin, 99, 28, palette.muted, 400, 800)
  text(
    ctx,
    model.grid ? '我的作品九宫格' : count === 2 ? '兴趣名片' : '我的兴趣剪影',
    margin,
    195,
    79,
    palette.ink,
    contentWidth - 190,
    750,
  )
  const platforms = model.reports.map((report) => sharePlatforms[report.platform]).join(' × ')
  const gridInfo = model.grid
    ? [model.reports[0].name, model.reports[0].demo ? '示例' : '', model.reports[0].scope]
        .filter(Boolean)
        .join(' · ')
    : ''
  text(
    ctx,
    platforms + (gridInfo ? ' · ' + gridInfo : ''),
    margin,
    240,
    27,
    palette.muted,
    contentWidth - 170,
  )
  model.reports.forEach((report, index) => {
    const x = margin + (portrait ? 0 : index * (w + gap))
    const y = contentY + (portrait ? index * (h + gap) : 0)
    if (model.grid) grid(ctx, report, { x, y, w, h }, palette, accent, images)
    else paintPlatform(ctx, report, { x, y, w, h }, palette, accent, images)
  })
  const footerLimit = contentWidth - (model.qr ? 145 : 0)
  box(ctx, margin, height - 117, footerLimit, 2, accent)
  if (model.signature) text(ctx, model.signature, margin, height - 65, 27, palette.ink, footerLimit)
  text(
    ctx,
    '数据来源 · ' + platforms,
    margin,
    height - (model.signature ? 31 : 62),
    22,
    palette.muted,
    footerLimit,
  )
  if (model.qr) paintQR(ctx, width - margin - 111, height - 126)
}
