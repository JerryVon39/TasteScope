import { pages, request, authRequest, health, loginURLAllowed } from './runtime.js'
import { snapshotJSON, readSteamFile } from './steam-file.js'
import { steamStats, bangumiStats, states } from './stats.js'

import { documentModel, download, poster, offline } from './report.js'

import { icons, render, list } from './view.js'

import { sample } from './demo.js'
const $ = (id) => document.getElementById(id)
let state,
  job,
  retry,
  config = {},
  snapshot,
  revision = 0
const frame = document.querySelector('iframe')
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
for (const el of document.querySelectorAll('.close')) el.onclick = () => el.closest('dialog').close()
icons()
applyTheme()

async function api(path, payload, signal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), path === 'steam/summary' ? 65000 : 24000)
  const cancel = () => controller.abort()
  signal?.throwIfAborted()
  signal?.addEventListener('abort', cancel)
  try {
    return await request(path, payload, controller.signal)
  } catch (e) {
    if (e.name === 'AbortError') throw Error('请求超时，请检查网络或稍后重试。')
    if (pages && path.startsWith('steam/') && (e instanceof TypeError || e instanceof SyntaxError))
      throw Error('Steam 在线服务连接失败，请稍后再试或导入 JSON。')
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
let timer
function retryLabel() {
  clearInterval(timer)
  const remaining = Math.ceil((state.retryAt - Date.now()) / 1000)
  $('retry').disabled = remaining > 0
  $('submit').disabled = !!job || remaining > 0
  $('identityAction').disabled = !!job || remaining > 0 || !config.steam
  if ($('extend')) $('extend').disabled = !!job || remaining > 0
  $('retry').textContent = remaining > 0 ? `等待 ${remaining} 秒` : '重试'
  if (remaining > 0) timer = setInterval(retryLabel, 1000)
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
  $('identityAction').disabled = !!job || wait > 0 || !config.steam
  for (const id of ['export', 'analysis', 'transfer']) if ($(id)) $(id).disabled = !!job
}
function stop() {
  job?.controller.abort()
  job = null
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
    if (e.status === 401 && config.public) {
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
          : ' 下方仍是上次的结果。'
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
function update() {
  const { data, platform, scope } = state
  const steam = platform === 'steam'
  state.stats = steam ? steamStats(data) : bangumiStats(data, scope)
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
  if (state.demo) state.caption += data.asOf ? ' · 公开快照 ' + data.asOf : ' · 示例文件'
  render(state)
  if ($('transfer'))
    $('transfer').hidden = !(config.local && steam && !state.demo && (data.games || data.recent))
  if (job) status($('message').textContent)
  else retryLabel()
}
function setData(platform, data, demo = false) {
  state = {
    platform,
    data,
    demo,
    scope: 2,
    page: 1,
    keyword: '',
    filter: 0,
    timestamp: new Date().toLocaleString('zh-CN', { hour12: false }),
  }
  update()
}
function selectedPlatform() {
  if (location.hash === '#steam' || location.hash.startsWith('#steam-')) return 'steam'
  return pages || location.hash === '#bangumi' ? 'bangumi' : 'steam'
}
function switchPlatform(reset = false) {
  if ($('preview').open) $('preview').close()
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
  $('kicker').textContent = steam ? 'STEAM / PLAYTIME' : 'BANGUMI / ANIME'
  $('headline').innerHTML = steam ? '你的时间，都花在<em>哪款游戏</em>？' : '你最偏爱<em>哪类动画</em>？'
  $('q').placeholder = steam ? 'SteamID64、自定义名称或主页链接' : 'Bangumi 用户名、ID 或主页链接'
  $('q').value = ''
  $('hint').textContent = steam
    ? '仅查询公开资料 · 请在 Steam 隐私设置中公开游戏详情'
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
async function collect(signal) {
  const d = state.data
  const seen = new Set(d.items.map((x) => x.id))
  job.resume = job.retry = collect
  while (!d.complete) {
    status(`正在读取动画收藏 · ${d.items.length} / ${d.total ?? '…'}`)
    const page = await api('bangumi/collections', { q: d.username, offset: d.offset }, signal)
    signal.throwIfAborted()
    // 先验证本页再入库，防止上游重排时拼出一份错误的完整报告。
    const ids = new Set(page.items.map((item) => item.id))
    const changed =
      (d.total !== null && page.total !== d.total) ||
      ids.size !== page.items.length ||
      page.items.some((item) => seen.has(item.id)) ||
      d.offset + page.items.length > page.total ||
      (!page.items.length && page.total > d.offset)
    if (changed) {
      job.retry = (next) => search('bangumi', d.query, next)
      throw Error('分页数据不完整或收藏已变化，请重新查询。')
    }
    d.total = page.total
    for (const item of page.items) {
      d.items.push(item)
      seen.add(item.id)
    }
    d.offset += page.items.length
    d.complete = d.offset === d.total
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
  const result = await api('local/save', documentModel(state, 'summary', false), signal)
  return '已自动保存到 ' + result.relative_path
}
async function search(platform, q, signal) {
  job.search = true
  status('正在获取公开资料…')
  if (platform === 'steam') {
    const data = await api('steam/summary', config.public ? {} : { q }, signal)
    signal.throwIfAborted()
    setData(platform, { ...data, query: q, complete: !data.warnings.length })
    await ready
    signal.throwIfAborted()
    if (config.autosave) {
      job.retry = autosave
      return autosave(signal)
    }
  } else {
    const data = await api('bangumi/profile', { q }, signal)
    signal.throwIfAborted()
    setData(platform, { ...data, query: q, items: [], offset: 0, total: null, complete: false })
    await collect(signal)
  }
}
$('lookup').onsubmit = (e) => {
  e.preventDefault()
  if (job || Date.now() < state.retryAt) return
  const q = $('q').value.trim(),
    platform = state.platform
  if ((config.public || pages) && platform === 'steam') return
  if (!q) return status('请先输入账号或主页链接。')
  run((signal) => search(platform, q, signal))
}
async function extend(signal) {
  const steam = state.platform === 'steam'
  const d = state.data
  const batch = steam
    ? state.stats.top.filter((g) => !g.genres?.length)
    : d.items
        .filter((x) => !x.full && !x.unavailable && (!state.scope || x.type === state.scope))
        .slice(0, 30)
  if (!batch.length) return '当前范围已没有可补充的条目。'
  job.resume = extend
  let failed = 0
  for (const [index, item] of batch.entries()) {
    status(`${steam ? '分析游戏类型' : '补全条目标签'} · ${index + 1} / ${batch.length}`)
    try {
      const result = await (steam
        ? api('steam/genres', { id: item.id, ticket: d.ticket }, signal)
        : api('bangumi/subject', { q: item.id }, signal))
      signal.throwIfAborted()
      if (steam) {
        item.genres = result.genres
        if (!result.genres.length) failed++
      } else {
        item.tags = result.tags.length ? result.tags : item.tags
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
  if (steam) return failed ? `有 ${failed} 款游戏缺少类型，已保留可用数据。` : '游戏类型分析完成。'
  return (
    `当前范围已补全 ${batch.length - failed} 部作品。` +
    (failed ? `${failed} 部暂不可用，已保留摘要标签。` : '')
  )
}
$('dashboard').addEventListener('click', (event) => {
  const id = event.target.closest('button')?.id
  if (id === 'reset') switchPlatform(true)
  if (id === 'extend') run(extend)
  if (id === 'export') openPreview()
  if (id === 'transfer' && config.local && state.platform === 'steam' && !state.demo)
    saveSteamFile(state.data, false)
  if (id === 'prev' || id === 'next') {
    state.page += id === 'prev' ? -1 : 1
    list(state)
  }
})
$('dashboard').addEventListener('input', (e) => {
  const { id, value } = e.target
  if (id === 'analysis') {
    state.scope = Number(value)
    update()
  }
  if (id === 'filter' || id === 'keyword') {
    state[id] = id === 'filter' ? Number(value) : value
    state.page = 1
    list(state)
  }
})
let saving = false
function exportControls() {
  for (const id of ['save', 'print', 'poster', 'download'])
    $(id).disabled = !snapshot || (id === 'save' && saving)
}
async function refreshPreview() {
  const rev = ++revision
  snapshot = null
  exportControls()
  $('saved').textContent = '正在生成预览…'
  frame.removeAttribute('srcdoc')
  const model = documentModel(state, $('scope').value, $('anonymous').checked)
  try {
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
    if (rev === revision) $('saved').textContent = e.message
  }
}
function openPreview() {
  $('scope').value = 'summary'
  $('scope').options[2].disabled = state.platform === 'steam' ? !state.data.games : !state.data.complete
  $('save').hidden = !config.local
  $('preview').showModal()
  refreshPreview()
}
$('anonymous').onchange = $('scope').onchange = refreshPreview
$('preview').onclose = () => {
  revision++
  snapshot = null
  frame.onload = null
  frame.removeAttribute('srcdoc')
}
$('print').onclick = () => {
  if (snapshot) frame.contentWindow.print()
}
$('poster').onclick = () => {
  const rev = revision
  if (snapshot)
    poster(snapshot.model).catch((e) => {
      if (rev === revision) $('saved').textContent = e.message
    })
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
  $('importArea').hidden = !(pages && steam)
  const active = config.public && steam
  $('lookup').hidden = active || (pages && steam) || !config.version
  $('steamAccess').hidden = !active
  if (pages) {
    $('hint').textContent = steam
      ? '仅在本机解析 · 不上传文件 · 支持拖放，最大 20 MiB'
      : '浏览器直连 Bangumi 官方 API · 仅统计公开动画收藏'
  }
  if (!active) return
  $('hint').textContent = '你的游戏详情需要设为公开，Steam 密码仅在官方页面输入。'
  $('steamInfo').textContent = !config.steam
    ? 'Steam 在线查询暂未开放，可体验下方示例或切换到 Bangumi。'
    : config.logged_in
      ? 'Steam 已登录。点击下方按钮读取你的公开游戏资料。'
      : '通过 Steam 官方页面确认身份，只生成你自己的报告。'
  $('identityAction').firstChild.textContent = config.logged_in ? '生成我的报告 ' : '通过 Steam 登录 '
  if (pages) {
    $('hint').textContent = '仅查询本人公开数据，也可直接导入 JSON。'
    $('steamInfo').textContent = config.logged_in
      ? 'Steam 已登录 · 仅本次页面有效'
      : '通过 Steam 官方页面验证身份，本站不接收密码。'
  }
  $('identityAction').hidden = !config.steam
  $('logout').hidden = !config.logged_in
}
function clearAccount() {
  tabs.delete('steam')
  if (state.platform === 'steam') switchPlatform(true)
}
for (const button of document.querySelectorAll('.policyLink'))
  button.onclick = () => $('policy').showModal()
$('identityAction').onclick = async () => {
  if (job || !config.public || !config.steam) return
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
  $('logout').disabled = true
  stop()
  clearAccount()
  $('identityAction').disabled = true
  try {
    await authRequest('logout')
    config.logged_in = false
    accessView()
    status('已退出 Steam，当前页面内的游戏报告已清除。')
  } catch {
    status('未能确认退出，请稍后重试。')
  } finally {
    $('logout').disabled = false
    retryLabel()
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
    $('privacy').textContent =
      `头像与封面由平台图片服务器加载。查询账号将发送至对应平台${info.mirror ? '，Bangumi 使用 api.bangumi.lol 镜像' : ''}。浏览器仅持久保存主题偏好。${info.autosave ? 'Steam 查询会在本机自动保存摘要。' : '报告仅在你选择下载或保存时写入文件。'}`
    if (pages) {
      $('mode').textContent = '静态版 · GitHub Pages'
      $('steamGuide').textContent =
        '点击“选择 JSON”或拖入文件。支持 TasteScope 本地版导出的游戏库，或 Steam GetOwnedGames 的 JSON 响应。静态版不会请求 Steam 密钥。'
      $('config').textContent =
        '只有独立的近期记录才能统计近两周时长。想分析类型，请先在本地版完成类型分析再导出。'
      $('privacy').textContent =
        'Steam 文件在浏览器本地解析，不上传。Bangumi 查询由浏览器直接请求 api.bgm.tv，不发送登录 Cookie。'
      $('processing').textContent = $('privacy').textContent
      $('retention').textContent =
        '浏览器仅保留主题偏好。刷新后清除本页数据。托管平台会收到网页访问请求，Bangumi 和图片服务器会收到相应的查询和图片请求。'
      if (info.steam) {
        $('mode').textContent = 'GitHub Pages · Cloudflare Workers'
        $('steamGuide').textContent =
          '通过 Steam 登录后点击“生成我的报告”。仅可读取本人的公开游戏详情。会话最多一小时，刷新页面后请重新登录。'
        $('config').textContent = '不登录也可以选择或拖放 JSON 文件，文件只在本机解析。'
        $('privacy').textContent =
          '在线查询通过 Cloudflare Workers 访问 Steam。JSON 分析在浏览器本地完成。Bangumi 直连官方公开接口。'
        $('processing').textContent =
          $('privacy').textContent + ' 登录会跳转 Steam 官方页面，站点不收集密码。头像和封面来自各平台。'
        $('retention').textContent =
          '临时验证串保存在标签页，登录凭证只保存在当前页面内存。Cloudflare 处理登录和请求，保存限流摘要、一次性验证与会话标记，过期后定期清理。会话最长 1 小时，汇总配额最长 25 小时，公开游戏类型缓存 7 天。个人查询结果不写入数据库。公开示例为经本人授权的固定快照，随仓库发布。'
        $('regions').textContent =
          '站点托管及登录依赖 GitHub、Cloudflare 和 Steam，服务商可能在不同地区处理请求及访问日志。'
        if (info.notice) status(info.notice)
      }
    } else if (info.public) {
      $('steamGuide').textContent =
        '先在 Steam 官方页面登录，返回后点击“生成我的报告”。仅能读取本人的公开游戏详情。'
      $('config').textContent = info.steam
        ? '登录最多保留一小时，可随时退出。'
        : 'Steam 在线查询暂未开放。'
      $('privacy').textContent = '服务器只转发查询和整理数据。报告在浏览器生成，不上传到服务器。'
      $('processing').textContent =
        '登录由 Steam OpenID 完成。浏览器使用安全 Cookie 保存签名后的 SteamID 和会话标识，最长一小时，退出后服务端凭证失效。我们不收集 Steam 密码。输入的 Bangumi 查询信息会发送至官方 API。头像和封面由平台直接提供，平台会收到访问请求。'
      $('retention').textContent =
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
  })
  .catch(() => {
    $('mode').textContent = '配置未加载，请刷新页面'
    if (!job) status('无法读取服务配置，请刷新页面。')
  })

function saveSteamFile(data, demo) {
  try {
    const json = snapshotJSON(data, { demo })
    const filename = demo ? 'TasteScope-sample' : 'TasteScope-library'
    download(
      new Blob([json], { type: 'application/json;charset=utf-8' }),
      { platform: 'steam', report: { name: filename } },
      'json',
    )
    if (!demo) status('已导出游戏库和可用的近期记录。文件不含账号、头像或密钥。')
  } catch (e) {
    status(e.message)
  }
}
function importSteam(files) {
  if (!pages || state.platform !== 'steam' || job) return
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
if (pages) {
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
