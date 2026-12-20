import { connectionUI } from './steam-connection.js'
import {
  pages,
  request,
  authRequest,
  health,
  loginURLAllowed,
  steamTarget,
  setSteamRoute,
} from './runtime.js'
import { snapshotJSON, readSteamFile } from './steam-file.js'
import { openDiscovery } from './discover.js'
import { openDuo } from './duo.js'
import { openClasses, readClasses } from './library-tools.js'
import { openHistory } from './history.js'
import { openRecap } from './recap.js'
import { openShare } from './share.js'
import { analyzeBadges } from './achievements.js'
import { steamStats, bangumiStats, states, steamScopes, steamStoreCandidates } from './stats.js'

import { documentModel, download, renderPoster, offline, reportCharts } from './report.js'

import { icons, render, list } from './view.js'

import { sample } from './demo.js'
const $ = (id) => document.getElementById(id)
let lastBangumiRoute = ''
let probe
let loggingOut = false
const bangumiRouteName = (route) => (route === 'relay' ? 'Cloudflare 转发' : '官方直连')
function showLastRoute() {
  $('bangumiRouteStatus').textContent = lastBangumiRoute
    ? '最近成功 · ' + bangumiRouteName(lastBangumiRoute)
    : ''
}
let state,
  job,
  retry,
  config = {},
  snapshot,
  revision = 0
const frame = document.querySelector('iframe')
const diagnostics = connectionUI(steamTarget, () => config.version, retryLabel)
$('steamRoute').hidden = !steamTarget()?.alternate
$('steamRoute').onchange = () => {
  diagnostics.cancel()
  setSteamRoute($('steamRoute').value)
  retryLabel()
}
const themePreference = {
  read() {
    try {
      return localStorage.getItem('survey-theme')
    } catch {
      return null
    }
  },
  save(value) {
    try {
      localStorage.setItem('survey-theme', value)
    } catch {
      /* 浏览器禁用本地存储时仅保留当前页面主题 */
    }
  },
}
let theme =
  themePreference.read() || (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light')
function applyTheme() {
  document.documentElement.dataset.theme = theme
  $('theme').dataset.icon = theme === 'dark' ? 'sun' : 'moon'
  icons(document.querySelector('.nav'))
}
$('theme').onclick = () => {
  theme = theme === 'dark' ? 'light' : 'dark'
  applyTheme()
  themePreference.save(theme)
}
$('help').onclick = () => $('guide').showModal()
$('openHistory').onclick = () => openHistory(() => (job ? null : state))
for (const el of document.querySelectorAll('.close')) el.onclick = () => el.closest('dialog').close()
icons()
applyTheme()

async function api(path, payload, signal) {
  signal?.throwIfAborted()
  const controller = new AbortController()
  const timeout = path === 'steam/guest-summary' ? 80000 : path === 'steam/summary' ? 65000 : 24000
  const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), timeout)
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel)
  try {
    const bangumi = pages && path.startsWith('bangumi/')
    const data = await request(
      path,
      bangumi ? { ...payload, mode: $('bangumiRoute').value } : payload,
      controller.signal,
      diagnostics.record,
    )
    controller.signal.throwIfAborted()
    if (bangumi && data.route) {
      lastBangumiRoute = data.route
      showLastRoute()
    }
    return data
  } catch (e) {
    if (e.probing && e.wait) {
      // Auto routing was stopped before any account was submitted.
      diagnostics.limit(e.wait)
      e.wait = 0
    }
    if (path.startsWith('steam/guest-') && e.status) e.guest = true
    if (e.name === 'AbortError') throw Error('请求超时，请检查网络或稍后重试。')
    if (pages && path.startsWith('steam/') && (e instanceof TypeError || e instanceof SyntaxError))
      throw Error('浏览器未取得可读响应。请检测连接，或导入 JSON。')
    if (e instanceof TypeError || e instanceof SyntaxError)
      throw Error(
        pages
          ? '无法读取 Bangumi 官方接口。请检查网络或跨域访问限制，也可以使用 Python 本地版。'
          : '无法连接服务，请检查网络或启动窗口。',
      )
    throw e
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}
const tabs = new Map()
const steamWait = { guest: 0, personal: 0 }
let timer
function retryLabel() {
  clearInterval(timer)
  const now = Date.now()
  const remaining = Math.ceil(((state.retryAt || 0) - now) / 1000)
  const online = config.public && state.platform === 'steam'
  const guestUntil = Math.max(steamWait.guest, diagnostics.autoWait)
  const guestWait = online && guestUntil > now
  const personalWait = online && steamWait.personal > now
  $('retry').disabled = remaining > 0 || (online && state.retryProbe && diagnostics.autoWait > now)
  $('bangumiRoute').disabled = !!job || !!probe || remaining > 0
  $('bangumiProbe').disabled = !!job || !!probe || remaining > 0
  $('submit').disabled = !!job || (online ? loggingOut || guestWait : remaining > 0)
  $('identityAction').disabled = loggingOut || !!job || personalWait || !config.steam
  if ($('extend'))
    $('extend').disabled =
      !!job || (online ? (state.data.guest ? steamWait.guest > now : personalWait) : remaining > 0)
  if (online && config.steamGuest)
    $('searchLabel').textContent = guestWait
      ? `等待 ${Math.ceil((guestUntil - now) / 1000)} 秒`
      : '查询游戏库'
  $('retry').textContent = remaining > 0 ? `等待 ${remaining} 秒` : '重试'
  if (remaining > 0 || guestWait || personalWait) timer = setInterval(retryLabel, 1000)
}
function status(message = '', again = null, wait = 0) {
  $('status').hidden = !message
  $('message').textContent = message
  $('cancel').hidden = !job || job.saving
  retry = again
  $('retry').hidden = !again || !!job
  state.retryAt = Date.now() + wait * 1000
  retryLabel()
  $('q').readOnly = !!job
  $('chooseFile').disabled = !!job
  $('steamRoute').disabled = !!job
  $('openHistory').disabled = !!job
  for (const id of [
    'export',
    'analysis',
    'transfer',
    'openDuo',
    'openDiscover',
    'openRecap',
    'sharePoster',
    'openShareCard',
  ])
    if ($(id)) $(id).disabled = !!job
  state.steamEditingDisabled = !!job
  for (const control of document.querySelectorAll('[data-steam-edit]')) control.disabled = !!job
}
function stop() {
  diagnostics.cancel()
  if (probe) {
    probe.abort()
    probe = null
    showLastRoute()
  }
  job?.controller.abort()
  job = null
}
// Local actions must not replace an interrupted query or shorten its cooldown.
function localNotice(message) {
  $('status').hidden = false
  $('message').textContent = message
}
async function run(action) {
  stop()
  const token = (job = { controller: new AbortController(), retry: action })
  const before = state
  try {
    const result = await action(token.controller.signal)
    if (token === job) {
      job = null
      status(result)
    }
  } catch (e) {
    if (token !== job) return
    job = null
    state.retryProbe = Boolean(e.probing)
    if (config.public && state.platform === 'steam' && e.wait)
      steamWait[e.guest ? 'guest' : 'personal'] = Date.now() + e.wait * 1000
    if (e.status === 401 && !e.guest && config.public && state.platform === 'steam') {
      config.logged_in = false
      clearAccount()
      status('登录已过期，请重新登录。')
      return
    }
    update()
    const suffix =
      token.search && before === state
        ? state.demo
          ? ' 下方是示例报告。'
          : ' 下方仍是上次的结果（' + state.data.name + '）。'
        : ''
    status(e.message + suffix, token.retry ? () => run(token.retry) : null, e.wait || 0)
  }
}
$('cancel').onclick = () => {
  const resume = job?.resume
  stop()
  update()
  status('已取消。' + (resume ? '已读取的数据仍可使用。' : ''), resume ? () => run(resume) : null)
}
$('retry').onclick = () => retry?.()
$('bangumiProbe').onclick = async () => {
  if (probe || job) return
  probe = new AbortController()
  const { signal } = probe
  const label = $('bangumiRouteStatus')
  label.textContent = '正在检测 Bangumi 连接…'
  retryLabel()
  let message
  let wait = 0
  try {
    const data = await api('bangumi/profile', { q: 'hoshinagi' }, signal)
    message = 'Bangumi 连接正常 · ' + bangumiRouteName(data.route)
  } catch (error) {
    message = error.message
    wait = error.wait || 0
  }
  if (signal.aborted) return
  probe = null
  // 检测结果单独展示，保留分页失败的原因与原来的续读操作。
  if (retry) {
    label.textContent = message
    state.retryAt = Math.max(state.retryAt, Date.now() + wait * 1000)
    retryLabel()
  } else {
    showLastRoute()
    status(message, null, wait)
  }
}
function update() {
  const { data, platform, scope } = state
  const steam = platform === 'steam'
  state.stats = steam
    ? steamStats(data, state.steamScope, state.excludedApps, state.manualClasses)
    : bangumiStats(data, scope)
  state.achievements = analyzeBadges(state)
  state.caption = steam
    ? [
        'Steam 游戏报告',
        data.created ? new Date(data.created * 1000).toISOString().slice(0, 10) + ' 注册' : '',
        data.country,
      ]
        .filter(Boolean)
        .join(' · ')
    : `Bangumi 动画报告 · 分析范围 ${states[scope]}${data.complete ? '' : ` · 仅读取 ${data.items.length}/${data.total ?? '未知'}`}`
  if (data.imported) state.caption += ' · JSON 导入'
  if (data.guest) state.caption += ' · 访客查询'
  if (state.demo) state.caption += data.asOf ? ' · 公开快照 ' + data.asOf : ' · 示例文件'
  render(state)
  if ($('transfer'))
    $('transfer').hidden = !(
      config.local &&
      steam &&
      !state.demo &&
      !data.imported &&
      (data.games || data.recent)
    )
  if (job) status($('message').textContent)
  else retryLabel()
}
function restoreSteamMetadata(data, metadata) {
  const now = Date.now()
  for (const [id, cached] of metadata) {
    if (cached.expiresAt <= now) metadata.delete(id)
  }
  // 游戏库暂不可见时保留商店缓存。时长、名称和查询凭证始终来自本次查询。
  if (!metadata.size) return
  for (const list of [data.games, data.recent]) {
    for (const app of list || []) {
      const cached = metadata.get(app.id)
      if (!cached) continue
      app.appType ??= cached.appType
      app.genres ??= cached.genres
      app.cover ??= cached.cover
      app.storeMetadataLoaded = true
    }
  }
}
function setData(platform, data, demo = false, previousSteam = null) {
  const now = new Date()
  const storeMetadata = previousSteam?.storeMetadata ?? new Map()
  if (previousSteam) restoreSteamMetadata(data, storeMetadata)
  state = {
    platform,
    data,
    demo,
    scope: 2,
    storeMetadata,
    manualClasses:
      previousSteam?.manualClasses ??
      (platform === 'steam' && !demo && !data.imported ? readClasses() : new Map()),
    steamScope: previousSteam?.steamScope ?? 'all',
    excludedApps: previousSteam?.excludedApps ?? new Set(),
    manageApps: previousSteam?.manageApps ?? false,
    featuredBadges: previousSteam?.featuredBadges,
    page: 1,
    keyword: '',
    filter: 0,
    timestamp: now.toLocaleString('zh-CN', { hour12: false }),
    observedAt: platform === 'steam' && !demo && !data.imported ? now.toISOString() : undefined,
  }
  update()
}
function selectedPlatform() {
  if (location.hash === '#steam' || location.hash.startsWith('#steam-')) return 'steam'
  return pages || location.hash === '#bangumi' ? 'bangumi' : 'steam'
}
function switchPlatform(reset = false) {
  if ($('discoverDialog').open) $('discoverDialog').close()
  if ($('classDialog').open) $('classDialog').close()
  if ($('duoDialog').open) $('duoDialog').close()
  if ($('preview').open) $('preview').close()
  if ($('recapDialog').open) $('recapDialog').close()
  if ($('shareDialog').open) $('shareDialog').close()
  if (state && !reset) {
    const resume = job?.resume
    tabs.set(state.platform, {
      state,
      input: $('q').value,
      retry: resume ? () => run(resume) : retry,
      message: job ? (resume ? '查询已暂停，可继续读取。' : '查询已取消。') : $('message').textContent,
    })
  }
  stop()
  const steam = selectedPlatform() === 'steam'
  const platform = steam ? 'steam' : 'bangumi'
  document.body.dataset.platform = platform
  for (const id of ['steam', 'bangumi']) $(id).toggleAttribute('aria-current', id === platform)
  $(platform).setAttribute('aria-current', 'page')
  $('kicker').textContent = steam ? 'STEAM   /   游戏时光' : 'BANGUMI   /   动画收藏'
  $('headline').innerHTML = steam
    ? '你的游戏时间，<br><em>都去了哪里？</em>'
    : '你的动画世界，<br><em>是什么样子？</em>'
  $('q').placeholder = steam ? 'SteamID64 或主页链接' : 'Bangumi 用户名、ID 或主页链接'
  $('q').value = ''
  $('hint').textContent = steam
    ? '支持自定义名称 · 请在 Steam 隐私设置中公开游戏详情'
    : '仅统计公开的动画收藏 · 请使用唯一用户名或数字 ID'
  accessView()
  const saved = tabs.get(platform)
  tabs.delete(platform)
  if (saved && !reset) {
    state = saved.state
    $('q').value = saved.input
    update()
    status(saved.message, saved.retry, Math.max(0, (state.retryAt - Date.now()) / 1000) || 0)
  } else {
    setData(platform, sample(platform), true)
    status()
  }
}
document.querySelector('.nav').addEventListener('click', (event) => {
  const link = event.target.closest('a[href^="#"]')
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  if (location.hash !== link.hash) history.pushState(null, '', link.hash)
  if (state.platform !== link.hash.slice(1)) switchPlatform()
})
window.addEventListener('hashchange', () => {
  if (state.platform !== selectedPlatform()) switchPlatform()
})
switchPlatform()
function acceptPage(d, seen, page) {
  // 先验证本页再入库，防止上游重排时拼出一份错误的完整报告。
  const ids = new Set(page.items.map((item) => item.id))
  const changed =
    (d.total !== null && page.total !== d.total) ||
    ids.size !== page.items.length ||
    page.items.some((item) => seen.has(item.id)) ||
    d.offset + page.items.length > page.total ||
    (!page.items.length && page.total > d.offset)
  if (changed) {
    throw Error('分页数据不完整或收藏已变化，请重新查询。')
  }
  d.total = page.total
  for (const item of page.items) {
    d.items.push(item)
    seen.add(item.id)
  }
  d.offset += page.items.length
  d.complete = d.offset === d.total
}

async function lookupComparison(q, signal, progress) {
  const { platform } = state
  const until =
    platform === 'steam' && config.public
      ? Math.max(steamWait.guest, diagnostics.autoWait)
      : state.retryAt
  if (until > Date.now()) throw Error('请等待 ' + Math.ceil((until - Date.now()) / 1000) + ' 秒再查询。')
  try {
    let data, stats
    if (platform === 'steam') {
      const path = config.public ? 'steam/guest-summary' : 'steam/summary'
      data = await api(path, { q }, signal)
      signal.throwIfAborted()
      if (!data.games) throw Error('未取得可对比的游戏库。')
      // Only reuse in-memory Store lookups keyed by App ID, never the first player's library.
      restoreSteamMetadata(data, state.storeMetadata)
      data.complete = !data.warnings.length
      stats = steamStats(data, 'all', new Set(), readClasses())
    } else {
      const profile = await api('bangumi/profile', { q }, signal)
      data = { ...profile, items: [], offset: 0, total: null, complete: false }
      const seen = new Set()
      while (!data.complete) {
        progress('读取收藏 · ' + data.offset + ' / ' + (data.total ?? '…'))
        const page = await api('bangumi/collections', { q: data.username, offset: data.offset }, signal)
        signal.throwIfAborted()
        acceptPage(data, seen, page)
        if (data.offset >= 50000 && !data.complete) break
      }
    }
    return { platform, stats, data, observedAt: new Date().toISOString() }
  } catch (error) {
    if (!signal.aborted && error.wait) {
      const next = Date.now() + error.wait * 1000
      if (error.guest) steamWait.guest = next
      else state.retryAt = next
      retryLabel()
    }
    throw error
  }
}

async function collect(signal) {
  const d = state.data
  const seen = new Set(d.items.map((x) => x.id))
  job.resume = job.retry = collect
  while (!d.complete) {
    status(`正在读取动画收藏 · ${d.items.length} / ${d.total ?? '…'}`)
    const page = await api('bangumi/collections', { q: d.username, offset: d.offset }, signal)
    signal.throwIfAborted()
    try {
      acceptPage(d, seen, page)
    } catch (error) {
      job.retry = (next) => search('bangumi', d.query, next)
      throw error
    }
    if (d.complete) state.observedAt = new Date().toISOString()
    if (!d.complete && d.offset >= 50000) {
      job.retry = null
      throw Error('已达到 50,000 条读取上限，当前为部分报告。')
    }
    if (!d.complete && d.offset === page.items.length) update()
  }
  update()
}
async function autosave(signal) {
  job.saving = true
  status('正在保存本地摘要…')
  const model = documentModel(state, 'summary', false)
  model.report.charts = await reportCharts(state, { signal })
  const result = await api('local/save', model, signal)
  return '已自动保存到 ' + result.relative_path
}
async function search(platform, q, signal) {
  job.search = true
  status('正在获取公开资料…')
  if (platform === 'steam') {
    const guest = Boolean(config.public && q)
    const data = await api(guest ? 'steam/guest-summary' : 'steam/summary', q ? { q } : {}, signal)
    signal.throwIfAborted()
    const previousSteam =
      !state.demo &&
      !state.data.imported &&
      Boolean(state.data.guest) === guest &&
      data.id &&
      data.id === state.data.id
        ? state
        : null
    setData(
      platform,
      { ...data, guest, query: q, complete: !data.warnings.length },
      false,
      previousSteam,
    )
    await ready
    signal.throwIfAborted()
    if (config.autosave) {
      job.retry = autosave
      return autosave(signal)
    }
    return data.games === null ? '本次未取得游戏库，请查看报告中的说明。' : '游戏库查询成功。'
  } else {
    const data = await api('bangumi/profile', { q }, signal)
    signal.throwIfAborted()
    setData(platform, { ...data, query: q, items: [], offset: 0, total: null, complete: false })
    await collect(signal)
  }
}
$('lookup').onsubmit = (e) => {
  e.preventDefault()
  if (job || $('submit').disabled) return
  const q = $('q').value.trim(),
    platform = state.platform
  if (!config.version || $('lookup').hidden || (platform === 'steam' && loggingOut)) return
  if (!q) return localNotice('请先输入账号或主页链接。')
  run((signal) => search(platform, q, signal))
}
async function extend(signal) {
  const steam = state.platform === 'steam'
  const d = state.data
  const batch = steam
    ? steamStoreCandidates(d)
    : d.items
        .filter((x) => !x.full && !x.unavailable && (!state.scope || x.type === state.scope))
        .slice(0, 30)
  if (!batch.length) return '当前范围已没有可补充的条目。'
  job.resume = extend
  let failed = 0
  for (const [index, item] of batch.entries()) {
    status(`${steam ? '补全 Steam 应用分类与标签' : '补全条目标签'} · ${index + 1} / ${batch.length}`)
    try {
      const result = await (steam
        ? api(
            d.guest ? 'steam/guest-genres' : 'steam/genres',
            { id: item.id, ticket: d.ticket, guestRoute: d.guestRoute },
            signal,
          )
        : api('bangumi/subject', { q: item.id }, signal))
      signal.throwIfAborted()
      if (steam) {
        item.genres = result.genres
        if (result.appType) item.appType = result.appType
        if (result.cover) item.cover = result.cover
        item.storeMetadataLoaded = Boolean(result.appType || result.genres.length)
        if (item.storeMetadataLoaded) {
          state.storeMetadata.set(item.id, {
            appType: item.appType,
            genres: item.genres,
            cover: item.cover,
            expiresAt: Date.now() + 7 * 86_400_000,
          })
        } else failed++
      } else {
        item.tags = result.tags.length ? result.tags : item.tags
        if (result.collectionTotal) item.collectionTotal = result.collectionTotal
        item.full = true
        item.year = result.year || item.year
        item.score = result.score || item.score
      }
    } catch (e) {
      if (steam && e.status === 403) job.retry = (next) => search('steam', d.query, next)
      if (steam || e.status !== 404) throw e
      item.unavailable = true
      failed++
    }
    if (!steam && index + 1 < batch.length) await new Promise((resolve) => setTimeout(resolve, 400))
    signal.throwIfAborted()
  }
  update()
  if (steam)
    return failed ? `有 ${failed} 款应用缺少分类与标签，已保留可用信息。` : '应用分类与标签补全完成。'
  return (
    `当前范围已补全 ${batch.length - failed} 部作品。` +
    (failed ? `${failed} 部暂不可用，已保留摘要标签。` : '')
  )
}
function startShare(current = null) {
  if (job || !state) return
  const other = state.platform === 'steam' ? 'bangumi' : 'steam'
  openShare({ [state.platform]: state, [other]: tabs.get(other)?.state }, current)
}
$('openShareCard').onclick = () => startShare()
$('dashboard').addEventListener('click', (event) => {
  const button = event.target.closest('button')
  const id = button?.id
  if (id === 'reset') switchPlatform(true)
  if (id === 'extend') run(extend)
  if (id === 'export') openPreview()
  if (id === 'openDiscover' && !job)
    openDiscovery(state, tabs.get(state.platform === 'steam' ? 'bangumi' : 'steam')?.state)
  if (id === 'openDuo' && !job) {
    const canQuery =
      state.platform === 'bangumi' || (config.steam && (!(config.public || pages) || config.steamGuest))
    openDuo(state, canQuery ? lookupComparison : null)
  }
  if (id === 'sharePoster') startShare(state.platform)
  if (id === 'openRecap' && !job) {
    const report = state
    openRecap(
      report,
      () => {
        if (state === report && !job) openPreview()
      },
      () => {
        if (state === report) startShare(report.platform)
      },
    )
  }
  if (id === 'transfer' && config.local && state.platform === 'steam' && !state.demo)
    saveSteamFile(state.data, false)
  if (id === 'prev' || id === 'next') {
    state.page += id === 'prev' ? -1 : 1
    list(state)
  }
  if (state.platform !== 'steam' || job) return
  if (id === 'manageClasses') {
    openClasses(state, (classes) => {
      state.manualClasses = classes
      update()
    })
  }
  if (id === 'clearExclusions') {
    state.excludedApps.clear()
    update()
    $('steamScope')?.focus({ preventScroll: true })
  }
  if (button?.dataset.excludeApp) {
    const appId = Number(button.dataset.excludeApp)
    if (state.excludedApps.has(appId)) state.excludedApps.delete(appId)
    else state.excludedApps.add(appId)
    state.steamScope = 'custom'
    // Keep the edited row visible so users can immediately undo the change.
    state.manageApps = true
    update()
    const nextControl = document.querySelector(`[data-exclude-app="${appId}"]`) || $('manageApps')
    nextControl?.focus({ preventScroll: true })
  }
})
$('dashboard').addEventListener('input', (e) => {
  const { id, value } = e.target
  if (id === 'analysis') {
    state.scope = Number(value)
    update()
  }
  if (id === 'steamScope' && !job && Object.hasOwn(steamScopes, value)) {
    state.steamScope = value
    state.page = 1
    update()
    $('steamScope')?.focus({ preventScroll: true })
  }
  if (id === 'manageApps' && !job) {
    state.manageApps = e.target.checked
    state.page = 1
    list(state)
  }
  if (id === 'filter' || id === 'keyword') {
    state[id] = id === 'filter' ? Number(value) : value
    state.page = 1
    list(state)
  }
})
let saving = false
let previewWork
let previewCharts
let posterRequest
function exportControls() {
  for (const id of ['save', 'print', 'poster', 'download'])
    $(id).disabled =
      !snapshot || (id === 'save' && saving) || (id === 'poster' && posterRequest === snapshot)
}
async function refreshPreview() {
  previewWork?.abort()
  previewWork = new AbortController()
  const rev = ++revision
  snapshot = null
  exportControls()
  $('saved').textContent = '正在生成预览…'
  frame.removeAttribute('srcdoc')
  try {
    const model = documentModel(state, $('scope').value, $('anonymous').checked)
    const covers = $('exportCovers').checked
    // Charts do not contain identity or list rows. Share only the chart work within this dialog.
    if (!previewCharts || previewCharts.covers !== covers) {
      previewCharts?.controller.abort()
      const controller = new AbortController()
      previewCharts = {
        covers,
        controller,
        result: reportCharts(state, { covers, signal: controller.signal }),
      }
    }
    model.report.charts = await previewCharts.result
    if (rev !== revision) return
    const html = await offline(model)
    if (rev !== revision) return
    frame.onload = () => {
      if (rev !== revision || !frame.contentDocument?.querySelector('main')) return
      snapshot = { model, html }
      $('saved').textContent = ''
      exportControls()
    }
    frame.srcdoc = html
  } catch (e) {
    if (rev === revision) {
      previewCharts = null
      $('saved').textContent = e.message
    }
  }
}
function openPreview() {
  $('exportCovers').checked = false
  $('exportCovers').disabled = Boolean(state.lightCharts)
  $('exportCoverLabel').textContent = state.lightCharts ? '轻量模式已停用封面' : '嵌入可用封面'
  $('scope').value = 'summary'
  $('scope').options[2].disabled = state.platform === 'steam' ? !state.data.games : !state.data.complete
  $('save').hidden = !config.local
  $('preview').showModal()
  refreshPreview()
}
$('anonymous').onchange = $('scope').onchange = $('exportCovers').onchange = refreshPreview
$('preview').onclose = () => {
  previewWork?.abort()
  previewCharts?.controller.abort()
  previewCharts = null
  revision++
  snapshot = null
  frame.onload = null
  frame.removeAttribute('srcdoc')
}
$('print').onclick = () => {
  if (snapshot) frame.contentWindow.print()
}
$('poster').onclick = async () => {
  const current = snapshot
  if (!current || posterRequest === current) return
  const { signal } = previewWork
  const isCurrent = () => snapshot === current && $('preview').open && !signal.aborted
  posterRequest = current
  exportControls()
  try {
    const blob = await renderPoster(current.model, signal)
    if (isCurrent()) download(blob, current.model, 'png')
  } catch (error) {
    if (isCurrent()) $('saved').textContent = error.message
  } finally {
    if (posterRequest === current) {
      posterRequest = null
      exportControls()
    }
  }
}
$('download').onclick = () => {
  if (snapshot)
    download(new Blob([snapshot.html], { type: 'text/html;charset=utf-8' }), snapshot.model, 'html')
}
$('save').onclick = async () => {
  if (!snapshot) return
  const rev = revision
  saving = true
  exportControls()
  try {
    const result = await api('local/save', snapshot.model)
    if (rev === revision) $('saved').textContent = '已保存到报告目录 · ' + result.relative_path
  } catch (e) {
    if (rev === revision) $('saved').textContent = e.message
  } finally {
    saving = false
    exportControls()
  }
}
function accessView() {
  const steam = document.body.dataset.platform === 'steam'
  $('steamConnection').hidden = !steam || !steamTarget()
  $('bangumiConnection').hidden = !pages || steam || !config.version
  $('bangumiRoute').querySelector('[value="relay"]').disabled = !config.bangumiRelay
  if (!probe) showLastRoute()
  $('importArea').hidden = !steam
  const active = config.public && steam
  $('lookup').hidden = !config.version || (steam && (config.public || pages) && !config.steamGuest)
  $('searchLabel').textContent = steam && config.steamGuest ? '查询游戏库' : '开始调查'
  $('steamAccess').hidden = !active
  if (pages) {
    $('hint').textContent = steam
      ? '仅在本机解析 · 不上传文件 · 支持拖放，最大 20 MiB'
      : '输入用户名、数字 ID 或主页链接，分析公开的动画收藏。'
  }
  if (!active) return
  $('hint').textContent = config.steamGuest
    ? '支持自定义名称 · 仅限授权查询，结果取决于密钥权限'
    : '可通过 Steam 登录查询本人，或在本机导入 JSON。'
  $('steamInfo').textContent = !config.steam
    ? 'Steam 在线查询暂未开放，仍可导入 JSON。'
    : config.logged_in
      ? 'Steam 已登录 · 下方按钮查询本人。'
      : '查询自己的游戏库也可通过 Steam 官方登录，本站不接收密码。'
  $('identityAction').firstChild.textContent = config.logged_in ? '生成我的报告 ' : '通过 Steam 登录 '
  $('identityAction').hidden = !config.steam
  $('logout').hidden = !config.logged_in
}
function clearAccount() {
  if ($('shareDialog').open) $('shareDialog').close()
  tabs.delete('steam')
  if (state.platform === 'steam') switchPlatform(true)
}
for (const button of document.querySelectorAll('.policyLink'))
  button.onclick = () => $('policy').showModal()
$('identityAction').onclick = async () => {
  if (job || loggingOut || !config.public || !config.steam || Date.now() < steamWait.personal) return
  if (config.logged_in) return run((signal) => search('steam', '', signal))
  $('identityAction').disabled = true
  try {
    const data = await authRequest('login')
    const url = new URL(data.url)
    if (!loginURLAllowed(url)) throw Error('登录地址无效。')
    location.assign(url.href)
  } catch (e) {
    $('identityAction').disabled = false
    status(e.message)
  }
}
$('logout').onclick = async () => {
  if (loggingOut) return
  loggingOut = true
  $('logout').disabled = true
  stop()
  clearAccount()
  const current = state
  let message
  try {
    await authRequest('logout')
    config.logged_in = false
    message = '已退出 Steam，当前页面内的游戏报告已清除。'
  } catch {
    // Pages 无论远端请求是否成功都会丢弃内存凭证。Flask 的 Cookie 仍可用于重试。
    if (pages) config.logged_in = false
    message = pages
      ? '已清除本页登录凭证和报告，未能确认服务端撤销。原会话最迟将在登录后一小时过期。'
      : '未能确认退出，请稍后重试。'
  } finally {
    loggingOut = false
    $('logout').disabled = false
    accessView()
    if (current === state && !job) status(message)
    else retryLabel()
  }
}
window.addEventListener('pageshow', (event) => {
  if (event.persisted && config.public) location.reload()
})
const ready = health()
  .then((info) => {
    config = info
    accessView()
    retryLabel()
    $('save').hidden = !info.local
    $('mode').textContent =
      `${info.local ? '本地模式' : '网页模式'} · ${info.mirror ? 'Bangumi 镜像' : '官方 API'}`
    $('config').textContent = info.steam
      ? '已配置 Steam API Key。'
      : 'Steam 尚未配置。请按本地版使用说明配置密钥并重启。'
    const browserStorage =
      '浏览器按站点保存主题、你选择记住的应用分类和主动保存的历史快照。可在「历史快照」中导出或清理记录。'
    $('privacy').textContent =
      `页面图片来自平台，嵌入报告或海报的 Bangumi 封面由本机服务读取。查询账号将发送至对应平台${info.mirror ? '，Bangumi 使用 api.bangumi.lol 镜像' : ''}。${browserStorage}${info.autosave ? 'Steam 查询会在本机自动保存摘要。' : '报告仅在你选择下载或保存时写入文件。'}`
    if (pages) {
      $('mode').textContent = '静态版 · GitHub Pages'
      $('steamGuide').textContent =
        '点击“选择 JSON”或拖入文件。支持 TasteScope 本地版导出的游戏库，或 Steam GetOwnedGames 的 JSON 响应。静态版不会请求 Steam 密钥。'
      $('config').textContent =
        '只有独立的近期记录才能统计近两周时长。需要更多类型信息时，可先在本地版补全分类再导出。'
      $('privacy').textContent =
        'Steam 文件在浏览器本地解析。Bangumi 请求发往 api.bgm.tv，备用线路会经 Cloudflare 转发。两条线路均不发送登录 Cookie。'
      $('processing').textContent = $('privacy').textContent
      $('retention').textContent =
        browserStorage +
        '刷新会清除当前查询结果。托管平台会收到网页访问请求，Bangumi 和图片服务器会收到相应的查询和图片请求。'
      if (info.steam) {
        $('mode').textContent = 'GitHub Pages · Cloudflare Workers'
        $('steamGuide').textContent =
          '输入 SteamID64、自定义名称或主页链接查询游戏库。也可登录后点击“生成我的报告”。会话最多一小时，刷新页面后请重新登录。'
        $('config').textContent = '不登录也可以选择或拖放 JSON 文件，文件只在本机解析。'
        $('privacy').textContent =
          'Steam 在线查询经 Cloudflare Workers。访客查询会发送输入的账号，并按来源和目标账号限流。JSON 在浏览器本地解析。Bangumi 可直连官方接口，也可经 Cloudflare 转发查询参数。'
        $('processing').textContent =
          $('privacy').textContent +
          ' 登录会跳转 Steam 官方页面，站点不收集密码。页面图片来自各平台。启用封面后，嵌入报告或海报的 Bangumi 封面由 Cloudflare 转发，仅发送公开封面路径。'
        $('retention').textContent =
          browserStorage +
          '临时验证串保存在标签页，登录凭证只保存在当前页面内存。Cloudflare 处理登录和请求，保存限流摘要、一次性验证与会话标记，过期后定期清理。会话最长 1 小时，汇总配额最长 25 小时，公开游戏类型缓存 7 天。个人查询结果不写入服务端数据库。公开示例为经本人授权的固定快照，随仓库发布。'
        $('regions').textContent =
          '站点托管及登录依赖 GitHub、Cloudflare 和 Steam，服务商可能在不同地区处理请求及访问日志。'
        if (info.notice) status(info.notice)
      }
    } else if (info.public) {
      $('steamGuide').textContent =
        '可在本机导入 JSON，或通过 Steam 登录后生成本人报告。启用访客查询的站点也可输入 SteamID64、自定义名称或主页链接。'
      $('config').textContent = info.steam
        ? '登录最多保留一小时，可随时退出。'
        : 'Steam 在线查询暂未开放。'
      $('privacy').textContent = '访客查询会发送输入的账号。JSON 和报告在浏览器内处理。'
      $('processing').textContent =
        '登录由 Steam OpenID 完成。浏览器使用安全 Cookie 保存签名后的 SteamID 和会话标识，最长一小时，退出后服务端凭证失效。我们不收集 Steam 密码。输入的 Bangumi 查询信息会发送至官方 API。页面图片来自平台，嵌入报告或海报的 Bangumi 封面由本站服务端读取。'
      $('retention').textContent =
        browserStorage +
        '报告在浏览器中生成。共享存储保留来源与账号的带密钥摘要用于限流（通常 60 秒）、登录验证标记（最长一小时）、全站调用计数（24 小时）及公开游戏类型（最多 7 天）。托管服务可能按其日志策略记录访问 IP、请求地址和登录回调中的账号标识。'
      $('regions').textContent = '服务数据处理地区 · ' + info.regions
      $('project').hidden = $('feedback').hidden = !info.repository
      if (info.repository) {
        $('project').href = info.repository
        $('feedback').href = info.repository + '/issues'
        $('project').hidden = $('feedback').hidden = false
      }
      const login = new URLSearchParams(location.search).get('login')
      if (login) {
        history.replaceState(null, '', '/#steam')
        status(
          login === 'ok' && info.logged_in
            ? 'Steam 登录成功。'
            : login === 'cancel'
              ? '已取消登录。'
              : '登录验证未通过，请重新登录。',
        )
      }
    } else $('retention').textContent = $('privacy').textContent
    if (info.steamGuest) {
      $('processing').textContent +=
        ' 访客查询不发送登录凭证。服务器不读取好友列表。游戏详情按服务端密钥的可见范围返回，可能包含仅好友或本人可见的内容。'
      $('retention').textContent += ' 访客查询按访问来源和目标账号的摘要限流，单来源日限额保留 24 小时。'
    }
  })
  .catch(() => {
    $('mode').textContent = '配置未加载，请刷新页面'
    if (!job) status('无法读取服务配置，请刷新页面。')
  })

function saveSteamFile(data, demo) {
  try {
    const stats = demo ? steamStats(data) : state.stats
    const json = snapshotJSON(
      {
        libraryScope: demo ? 'all' : state.steamScope,
        games: stats.scopedGames,
        recent: stats.scopedRecent,
        incompleteClassification: !demo && state.steamScope === 'games' && stats.unclassified > 0,
        incompleteRecentClassification: stats.incompleteRecentClassification,
      },
      { demo },
    )
    const filename = demo ? 'TasteScope-sample' : 'TasteScope-library'
    download(
      new Blob([json], { type: 'application/json;charset=utf-8' }),
      { platform: 'steam', report: { name: filename } },
      'json',
    )
    if (!demo) localNotice('已导出当前统计范围内的应用与近期记录。')
  } catch (e) {
    localNotice(e.message)
  }
}
function importSteam(files) {
  if (state.platform !== 'steam' || job || loggingOut) return
  run(async (signal) => {
    job.retry = null
    job.search = true
    status('正在本机解析 JSON…')
    const data = await readSteamFile(files, signal)
    signal.throwIfAborted()
    setData('steam', data, data.demo)
    return '已在本机读取文件，未上传任何内容。'
  })
}
function bindSteamImport() {
  $('howFile').onclick = () => $('importGuide').showModal()
  $('exampleJson').onclick = () => saveSteamFile(sample('steam'), true)
  $('chooseFile').onclick = () => $('steamFile').click()
  $('steamFile').onchange = (event) => {
    const files = Array.from(event.target.files)
    event.target.value = ''
    if (files.length) importSteam(files)
  }
  const drop = $('dropZone')
  for (const type of ['dragover', 'drop'])
    window.addEventListener(type, (e) => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      const active = drop.contains(e.target) && !job && state.platform === 'steam'
      drop.classList.toggle('over', active && type === 'dragover')
      if (type === 'drop' && active) importSteam(Array.from(e.dataTransfer.files))
    })
  drop.ondragleave = (e) => {
    if (!drop.contains(e.relatedTarget)) drop.classList.remove('over')
  }
}
bindSteamImport()
