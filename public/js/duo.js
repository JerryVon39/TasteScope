import { comparePair, comparisonSource, comparisonSnapshot, sortedRows, pairValue } from './duo-model.js'
import { readSnapshots } from './history.js'
import { readSteamFile } from './steam-file.js'
import { steamScopes, steamStats, num, hours } from './stats.js'
import { esc, download } from './report.js'
import { loadCover } from './chart-canvas.js'

const pageSize = 10
const when = (v) => {
  if (!v) return '时间未知'
  return v.includes('T') && Number.isFinite(Date.parse(v))
    ? new Date(v).toLocaleString('zh-CN', { hour12: false })
    : v
}
const option = (value, text) => '<option value="' + esc(value) + '">' + esc(text) + '</option>'

function drawPair(canvas, pair, sources, picks, settings, images) {
  canvas.width = canvas.height = 1080
  const ctx = canvas.getContext('2d')
  const ink = '#1b2948',
    accent = pair.steam ? '#264ec8' : '#a81e54'
  const rect = (x, y, w, h, color) => {
    ctx.fillStyle = color
    ctx.fillRect(x, y, w, h)
  }
  const text = (str, x, y, width, size, color = ink) => {
    ctx.font = 'bold ' + size + 'px "Segoe UI","Microsoft YaHei",sans-serif'
    ctx.fillStyle = color
    ctx.fillText(str, x, y, width)
  }
  rect(0, 0, 1080, 1080, pair.steam ? '#e9f1ff' : '#fff0f4')
  rect(0, 0, 1080, 258, accent)
  text('TasteScope    /    ' + (pair.steam ? 'STEAM' : 'BANGUMI'), 60, 76, 800, 32, 'white')
  text('我们的共同收藏', 60, 177, 935, 67, 'white')
  text(sources.some((s) => s.demo) ? '含示例' : '双人报告', 843, 75, 176, 28, 'white')
  const names = sources.map((s, i) => (settings.named ? s.name : 'AB'[i]))
  names.forEach((name, i) => text(name, 64 + i * 516, 337, 426, 46))
  text('×', 516, 337, 48, 46, accent)
  for (const [i, [key, value]] of pair.metrics.entries()) {
    text(key, 62 + i * 246, 426, 224, 26)
    text(value, 62 + i * 246, 487, 226, 42, accent)
  }
  if (!picks.length) text('尚未选取代表作品', 62, 665, 920, 32)
  picks.forEach((r, i) => {
    const y = 540 + i * 136
    rect(60, y, 960, 122, 'white')
    const image = images.get(r.image)
    if (image) {
      const w = image.width,
        h = image.height,
        side = Math.min(w, h)
      ctx.drawImage(image, (w - side) / 2, (h - side) / 2, side, side, 72, y + 8, 106, 106)
    }
    const x = image ? 201 : 86
    text(r.title, x, y + (settings.values ? 53 : 74), 990 - x, 32)
    if (settings.values)
      text(
        'A   ' + pairValue(r.x, pair.steam) + '       B   ' + pairValue(r.y, pair.steam),
        x,
        y + 95,
        990 - x,
        24,
        accent,
      )
  })
  text(pair.reason, 64, 1010, 952, 24)
}

export function openDuo(state, lookup) {
  const dialog = document.getElementById('duoDialog')
  if (dialog.open) return
  const steam = state.platform === 'steam'
  const $ = (id) => dialog.querySelector('#duo' + id)
  const current = comparisonSource(state)
  const sources = [current, null]
  let pair,
    rows = [],
    picks = [],
    page = 0,
    selection = 1
  let pending,
    painting,
    revision = 0,
    alive = true
  const cache = new Map()
  const listeners = new AbortController()
  const on = (id, event, callback) =>
    $(id).addEventListener(event, callback, { signal: listeners.signal })
  dialog.innerHTML = `
    <div class="dialoghead"><h2 id="duoTitle">和朋友比一比</h2>
    <button id="duoClose" class="border">退出对比</button></div>
    <p class="note">两份${steam ? '游戏库' : '动画报告'}仅在本页对比。关闭后清除临时选择。</p>
    <div class="pair-sides"><button id="duoA"></button><button id="duoSwap" aria-label="交换双方">⇄</button><button id="duoB"></button></div>
    <div id="duoPicker">
      <div class="tools"><b id="duoPickLabel"></b>
      <button id="duoCurrent" class="border">当前报告</button>
      <button id="duoHistory" class="border">选历史快照</button>
      <button id="duoFile" class="border" ${steam ? '' : 'hidden'}>导入 JSON</button>
      <input type="file" id="duoInput" accept=".json,application/json" hidden></div>
      <div class="tools" id="duoSaved" hidden><select id="duoSavedList" aria-label="同平台快照"></select>
      <button class="border" id="duoUse">使用快照</button></div>
      <form id="duoForm" ${lookup ? '' : 'hidden'}>
        <input id="duoQuery" aria-label="对比账号" autocomplete="off" maxlength="256" required placeholder="${steam ? 'SteamID64、自定义名称或主页链接' : 'Bangumi 用户名、ID 或主页链接'}">
        <button id="duoSubmit" class="primary">查询</button>
      </form>
      <p class="note" ${lookup ? '' : 'hidden'}>仅查询获授权的账号。查询会发送输入的账号，${steam ? '游戏详情以服务端密钥可见范围为准。' : '仅比较双方标记为看过的动画。'}</p>
    </div>
    <div class="tools"><p id="duoNotice" class="note" role="status"></p><button id="duoCancel" class="border" hidden>取消读取</button></div>
    <div id="duoResult" hidden>
      <div id="duoSummary"></div>
      <div class="tools pair-filters">
        <select id="duoFilter" aria-label="作品范围"></select>
        <select id="duoSort" aria-label="作品排序">
          <option value="shared">${steam ? '双方都玩得多' : '双方都给高分'}</option>
          <option value="gap">${steam ? '时长差最大' : '评分差最大'}</option>
          <option value="x">A 优先</option><option value="y">B 优先</option>
        </select>
        <input type="search" placeholder="搜索共同作品" id="duoSearch" aria-label="搜索共同作品">
        <button id="duoDraw" class="border">${steam ? '一起挑一款游戏' : '随机挑一部'}</button>
      </div>
      <p class="note" id="duoDrawResult" role="status"></p>
      <p class="note">勾选最多 3 部作品加入双人卡片。差值按 A 减 B 计算。</p>
      <div id="duoRows"></div>
      <div class="pager"><button id="duoPrev">上一页</button><span id="duoPage"></span><button id="duoNext">下一页</button></div>
      <details id="duoArt"><summary>制作双人卡片</summary>
        <div class="pair-art"><div>
          <p>正方形 PNG · 1080 × 1080</p>
          <p class="note">默认匿名。作品选择仍可能体现个人偏好。加载封面会访问图片服务。</p>
          <div id="duoChosen"></div>
          <label><input id="duoNames" type="checkbox">显示双方昵称</label>
          <label><input id="duoValues" type="checkbox">显示具体${steam ? '时长' : '评分'}</label>
          <label><input id="duoImages" type="checkbox">加载可用封面</label>
          <button class="primary" id="duoDownload">下载双人卡片</button>
          <p id="duoImageNote" class="note" role="status"></p>
        </div><canvas id="duoCanvas" role="img" aria-label="双人卡片预览"></canvas></div>
      </details>
    </div>`

  function sides() {
    sources.forEach((s, i) => {
      const button = $(i ? 'B' : 'A')
      const scope = s && (steam ? steamScopes[s.scope] : '看过')
      button.innerHTML =
        '<b>' +
        'AB'[i] +
        '</b><strong>' +
        esc(s?.name || '选择第二份报告') +
        '</strong><small>' +
        (s
          ? esc(
              [s.origin, scope, num(s.items.length) + ' 项', s.complete ? '' : '部分数据', when(s.time)]
                .filter(Boolean)
                .join(' · '),
            )
          : '点击选择来源') +
        '</small>'
      button.setAttribute('aria-pressed', String(i === selection && !$('Picker').hidden))
    })
    $('Swap').disabled = !sources[1] || !!pending
    $('PickLabel').textContent = '选择 ' + 'AB'[selection]
  }
  function busy(active) {
    $('Cancel').hidden = !active
    for (const node of dialog.querySelectorAll('#duoPicker button,#duoPicker input,.pair-sides button'))
      node.disabled = active
    sides()
  }
  function pick(i) {
    selection = i
    $('Picker').hidden = false
    $('Saved').hidden = true
    $('Query').value = ''
    $('Notice').textContent = ''
    sides()
  }
  function resetArt() {
    ++revision
    painting?.abort()
    for (const img of cache.values()) img.close?.()
    cache.clear()
    $('Canvas').width = 1
    $('Art').open = false
    for (const id of ['Names', 'Values', 'Images']) $(id).checked = false
  }
  function recompute() {
    sides()
    resetArt()
    if (!sources[1]) return
    pair = comparePair(...sources)
    $('Picker').hidden = true
    sides()
    $('Result').hidden = false
    $('Summary').innerHTML =
      '<dl class="history-metrics">' +
      pair.metrics
        .map(
          ([name, value]) =>
            '<div class="history-metric"><dt>' + esc(name) + '</dt><dd>' + esc(value) + '</dd></div>',
        )
        .join('') +
      '</dl><p class="note">' +
      esc(pair.reason + ' ' + pair.note) +
      '</p>' +
      (pair.labels.length
        ? '<p class="pair-topics"><b>共同' +
          (steam ? '类型' : '题材') +
          '</b> ' +
          pair.labels.map((v) => esc(v.name) + '（' + v.a + ' / ' + v.b + '）').join('　') +
          '</p>'
        : '')
    $('Filter').innerHTML = Object.entries(pair.filters)
      .map(([key, [title]]) => option(key, title))
      .join('')
    $('Sort').value = 'shared'
    $('Search').value = ''
    picks = []
    refresh()
  }

  function refresh() {
    rows = sortedRows(pair, $('Filter').value, $('Sort').value, $('Search').value)
    $('DrawResult').textContent = ''
    $('Draw').disabled = !rows.some((row) => !steam || row.game)
    page = 0
    list()
  }
  function list() {
    const count = Math.max(1, Math.ceil(rows.length / pageSize))
    $('Rows').innerHTML =
      rows
        .slice(page * pageSize, (page + 1) * pageSize)
        .map((r, i) => {
          const checked = picks.includes(r)
          const diff = r.paired
            ? (r.diff > 0 ? '+' : r.diff < 0 ? '−' : '') +
              (steam ? hours(Math.abs(r.diff)) : Math.abs(r.diff) + ' 分')
            : '—'
          return `<label class="pair-row">
        <input type="checkbox" data-index="${page * pageSize + i}" ${checked ? 'checked' : picks.length >= 3 ? 'disabled' : ''}>
        <span>${esc(r.title)}${steam ? '<small> · ' + (r.game ? '共同游戏' : '应用或分类未确认') + (r.active ? ' · 各自近两周 ' + hours(r.recentA) + ' / ' + hours(r.recentB) : '') + '</small>' : ''}</span>
        <small>A · ${esc(pairValue(r.x, steam))}</small><small>B · ${esc(pairValue(r.y, steam))}</small>
        <strong>${esc(diff)}</strong></label>`
        })
        .join('') || '<p class="note">没有符合条件的共同作品。</p>'
    $('Prev').disabled = page === 0
    $('Next').disabled = page + 1 >= count
    $('Page').textContent = page + 1 + ' / ' + count + ' · 共 ' + num(rows.length) + ' 项'
  }
  async function renderArt() {
    const version = ++revision
    painting?.abort()
    if (!$('Art').open) return
    const controller = (painting = new AbortController())
    const btn = $('Download')
    btn.disabled = true
    const settings = { named: $('Names').checked, values: $('Values').checked, art: $('Images').checked }
    const canvas = $('Canvas')
    const images = new Map()
    $('Chosen').textContent = picks.map((x) => x.title).join('、') || '尚未选择作品'
    if (settings.art) {
      // Remove a previous named/valued canvas immediately, before asynchronous cover reads.
      drawPair(canvas, pair, sources, picks, settings, images)
      $('ImageNote').textContent = '正在读取封面…'
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
      await Promise.all(
        picks.map(async ({ image }) => {
          if (!image) return
          const img = cache.get(image) || (await loadCover(image, signal))
          if (!img) return
          if (controller.signal.aborted) {
            if (!cache.has(image)) img.close?.()
            return
          }
          cache.set(image, img)
          images.set(image, img)
        }),
      )
    }
    if (!alive || version !== revision) return
    drawPair(canvas, pair, sources, picks, settings, images)
    $('ImageNote').textContent =
      settings.art && picks.some((p) => !images.has(p.image)) ? '部分封面不可用，已保留文字。' : ''
    btn.disabled = false
  }

  let snapshots = []
  async function read(task) {
    if (pending) return
    const controller = (pending = new AbortController())
    const progress = (msg) => {
      if (!controller.signal.aborted) $('Notice').textContent = msg
    }
    busy(true)
    progress('正在读取…')
    try {
      const source = await task(controller.signal, progress)
      if (!alive || controller.signal.aborted) return
      if (source) {
        sources[selection] = source
        $('Query').value = ''
        $('Saved').hidden = true
        progress('')
        recompute()
      }
    } catch (error) {
      progress(error.message)
    } finally {
      if (alive && pending === controller) {
        pending = null
        busy(false)
      }
    }
  }
  on('Form', 'submit', (event) => {
    event.preventDefault()
    const q = $('Query').value.trim()
    if (q && lookup)
      read(async (signal, progress) => comparisonSource(await lookup(q, signal, progress)))
  })
  on('History', 'click', () =>
    read(async (signal, progress) => {
      snapshots = (await readSnapshots()).filter((s) => s.platform === state.platform)
      signal.throwIfAborted()
      if (!snapshots.length) return progress('暂无同平台快照。可先到历史快照中手动保存或导入。')
      $('SavedList').innerHTML = snapshots
        .map((s, i) => option(i, s.name + ' · ' + when(s.observedAt || s.recordedAt)))
        .join('')
      $('Saved').hidden = false
      progress('')
    }),
  )
  on('Use', 'click', () => read(() => comparisonSnapshot(snapshots[Number($('SavedList').value)])))
  on('File', 'click', () => $('Input').click())
  on('Input', 'change', () => {
    const files = Array.from($('Input').files)
    $('Input').value = ''
    if (files.length)
      read(async (signal) => {
        const data = await readSteamFile(files, signal)
        return comparisonSource({
          platform: 'steam',
          data,
          stats: steamStats(data),
          steamScope: 'all',
          demo: data.demo,
          timestamp: new Date().toLocaleString('zh-CN'),
        })
      })
  })
  on('A', 'click', () => pick(0))
  on('B', 'click', () => pick(1))
  on('Swap', 'click', () => {
    sources.reverse()
    recompute()
  })
  on('Current', 'click', () => read(() => current))
  on('Filter', 'change', refresh)
  on('Sort', 'change', refresh)
  on('Search', 'input', refresh)
  on('Draw', 'click', () => {
    const candidates = rows.filter((row) => !steam || row.game)
    const item = candidates[Math.floor(Math.random() * candidates.length)]
    if (!item) return
    $('DrawResult').textContent =
      '从当前筛选的 ' +
      num(candidates.length) +
      ' 个共同' +
      (steam ? '游戏' : '作品') +
      '中随机选出《' +
      item.title +
      '》。' +
      (steam ? '仅代表双方均拥有该游戏，请另行确认联机支持。' : '')
  })
  on('Prev', 'click', () => {
    page--
    list()
  })
  on('Next', 'click', () => {
    page++
    list()
  })
  on('Rows', 'change', (event) => {
    const index = event.target.dataset.index
    const row = rows[Number(index)]
    if (!row) return
    if (event.target.checked && picks.length < 3) picks.push(row)
    else picks = picks.filter((item) => item !== row)
    list()
    $('Rows')
      .querySelector('[data-index="' + index + '"]')
      ?.focus({ preventScroll: true })
    renderArt()
  })
  on('Art', 'toggle', renderArt)
  for (const id of ['Names', 'Values', 'Images']) on(id, 'change', renderArt)
  on('Download', 'click', () => {
    const version = revision
    $('Download').disabled = true
    $('Canvas').toBlob((blob) => {
      if (!alive || version !== revision || !$('Art').open) return
      $('Download').disabled = false
      if (blob) download(blob, { platform: 'TasteScope', report: { name: 'duo' } }, 'png')
      else $('ImageNote').textContent = '图片生成失败，请重试。'
    })
  })
  on('Cancel', 'click', () => {
    pending?.abort()
    pending = null
    busy(false)
    $('Notice').textContent = '已取消读取，已有报告已保留。'
  })
  on('Close', 'click', () => dialog.close())
  dialog.onclose = () => {
    alive = false
    listeners.abort()
    pending?.abort()
    resetArt()
    dialog.replaceChildren()
    dialog.onclose = null
  }
  sides()
  dialog.showModal()
}
