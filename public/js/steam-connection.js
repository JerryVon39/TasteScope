// Only fixed stage names and locally derived values may enter diagnostic records.
const labels = {
  health: '服务状态 GET',
  probe: '跨域请求 POST',
  localProbe: '请求测试 POST',
  'guest-summary': '访客查询',
  summary: '本人查询',
  local: '本机查询',
  genres: '分类补全',
  'guest-genres': '访客分类',
  exchange: '登录验证',
  logout: '退出',
}
const categories = {
  network: '浏览器未取得可读响应。请检测连接，或换网络后再试。',
  timeout: '请求超时，请稍后重试。已发送的请求可能仍会计入配额。',
  interrupted: '读取响应时连接中断，请检查网络后重试。',
  format: '服务返回了无法解析的内容，请检测连接或稍后再试。',
  configuration: '服务可达，但尚未配置 Steam 查询。可先导入 JSON。',
  paused: '访客查询暂时停用。仍可通过 Steam 登录或导入 JSON。',
  upstream: 'Steam 上游请求超时，请稍后重试。',
  cancelled: '已取消。',
}
const statuses = {
  400: '请检查 SteamID64、自定义名称或主页链接。',
  401: '登录已过期，请重新登录。',
  403: '无法读取此账号，请检查个人资料和游戏详情的可见性。',
  404: '未找到对应账号，请检查名称或链接。',
  413: '数据量过大，请尝试本地版。',
  429: '请求过于频繁，请等待倒计时结束。',
  500: '服务处理请求时出错，请稍后重试。',
  502: '上游服务暂时无法响应，请稍后重试。',
  503: '在线服务暂不可用，可先导入 JSON。',
  504: categories.upstream,
}
export function retrySeconds(header) {
  if (!header) return 60
  const value = /^\d+$/.test(header)
    ? Number(header)
    : Math.ceil((Date.parse(header) - Date.now()) / 1000)
  return Number.isFinite(value) ? Math.min(86400, Math.max(1, value)) : 60
}

function validLibrary(rows) {
  if (rows === null) return true
  if (!Array.isArray(rows) || rows.length > 50000) return false
  const ids = new Set()
  for (const app of rows) {
    if (
      !Number.isSafeInteger(app?.id) ||
      app.id < 1 ||
      app.id > 4294967295 ||
      ids.has(app.id) ||
      typeof app.title !== 'string' ||
      [app.minutes, app.recent].some((n) => n != null && (!Number.isSafeInteger(n) || n < 0))
    )
      return false
    ids.add(app.id)
  }
  return true
}

function failure(category, stage, response) {
  const status = response?.status
  const probing = ['health', 'probe', 'localProbe'].includes(stage)
  let message = categories[category] || statuses[status] || '服务拒绝了请求，请稍后重试。'
  if (status === 403 && stage?.endsWith('genres')) message = '分类凭证无效或已过期，请重新查询。'
  if (probing && [401, 403, 404].includes(status))
    message = '无法访问检测接口，请检查站点地址或联系维护者。'
  if (probing && status === 429) message = '连接检测过于频繁，请等待倒计时结束。仍可用手动线路查询。'
  const prefix = status && !response.ok ? 'HTTP ' + status + ' · ' : ''
  return Object.assign(Error(prefix + message), {
    category,
    probing,
    status,
    wait: status === 429 ? retrySeconds(response.headers.get('Retry-After')) : 0,
  })
}

export async function steamFetch(url, init, stage, record, timeout = 0) {
  const started = performance.now()
  const controller = new AbortController()
  const stop = () => controller.abort()
  init.signal?.throwIfAborted()
  const timer = timeout ? setTimeout(stop, timeout) : null
  let response,
    category = 'ok'
  init.signal?.addEventListener('abort', stop, { once: true })
  try {
    response = await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
    // HTTP errors take precedence even when an intermediary returns HTML or an empty body.
    if (!response.ok) {
      const httpError = failure(response.status === 504 ? 'upstream' : 'http', stage, response)
      void response.body?.cancel().catch(() => {})
      throw httpError
    }
    const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
    if (type && type !== 'application/json' && !type.endsWith('+json'))
      throw failure('format', stage, response)
    const data = await response.json()
    controller.signal.throwIfAborted()
    if (data?.ok !== true) throw failure('format', stage, response)
    if (stage === 'health' && typeof (data.configured ?? data.steam) !== 'boolean')
      throw failure('format', stage, response)
    if (stage === 'probe' || stage === 'localProbe') {
      if (data.probe !== true || typeof data.configured !== 'boolean' || typeof data.guest !== 'boolean')
        throw failure('format', stage, response)
      if (!data.configured) throw failure('configuration', stage, response)
      if (!data.guest) throw failure('paused', stage, response)
    }
    if (
      ['guest-summary', 'summary', 'local'].includes(stage) &&
      (typeof data.id !== 'string' ||
        typeof data.name !== 'string' ||
        !Array.isArray(data.warnings) ||
        data.warnings.some((warning) => typeof warning !== 'string') ||
        !validLibrary(data.games) ||
        !validLibrary(data.recent))
    )
      throw failure('format', stage, response)
    if (
      stage.endsWith('genres') &&
      (!Array.isArray(data.genres) || data.genres.some((name) => typeof name !== 'string'))
    )
      throw failure('format', stage, response)
    if (data.games === null) category = 'partial'
    return data
  } catch (error) {
    category =
      error.category ||
      (init.signal?.aborted && init.signal.reason?.name !== 'TimeoutError'
        ? 'cancelled'
        : controller.signal.aborted || error.name === 'TimeoutError'
          ? 'timeout'
          : error instanceof SyntaxError
            ? 'format'
            : response
              ? 'interrupted'
              : 'network')
    throw error.category ? error : failure(category, stage, response)
  } finally {
    clearTimeout(timer)
    init.signal?.removeEventListener('abort', stop)
    record?.({
      stage: labels[stage] || 'Steam 请求',
      at: new Date().toISOString(),
      ms: Math.max(0, Math.round(performance.now() - started)),
      status: response?.status || 0,
      category,
    })
  }
}

export async function probeConnection(target, signal, record) {
  const init = { credentials: 'omit', cache: 'no-store', signal }
  await steamFetch(target.health, init, 'health', record, 6500)
  signal?.throwIfAborted()
  await steamFetch(
    target.probe,
    {
      ...init,
      method: 'POST',
      body: '{}',
      headers: { 'Content-Type': 'application/json' },
    },
    target.local ? 'localProbe' : 'probe',
    record,
    6500,
  )
}

const categoryNames = {
  ok: '通过',
  partial: '数据不完整',
  http: 'HTTP 错误',
  network: '无可读响应',
  timeout: '超时',
  interrupted: '正文中断',
  format: '格式异常',
  configuration: '未配置',
  paused: '访客不可用',
  upstream: '上游超时',
  cancelled: '已取消',
}
const resultLine = (r) =>
  [r.route, r.stage, categoryNames[r.category], r.status ? 'HTTP ' + r.status : '无状态码', r.ms + ' ms']
    .filter(Boolean)
    .join(' · ')

export function connectionUI(getTarget, getVersion, onLimit) {
  const el = (id) => document.getElementById(id)
  const panel = el('connectionPanel')
  const probe = el('steamProbe')
  const label = el('probeLabel')
  const preview = el('probePreview')
  let checking,
    lastRequest,
    steps = [],
    cooldown = 0,
    timer
  function refreshText() {
    const target = getTarget()
    const version = String(getVersion() || '')
    const lines = [
      'TasteScope ' + (/^\d+\.\d+\.\d+(?:\.dev\d+)?$/.test(version) ? version : '—'),
      target?.label || '—',
    ]
    if (lastRequest) lines.push(lastRequest.at + '  ' + resultLine(lastRequest))
    for (const step of steps) lines.push(step.at + '  ' + resultLine(step))
    preview.textContent = lines.join('\n')
    el('copyNotice').textContent = ''
    el('copyProbe').disabled = Boolean(checking)
  }
  function show(message, help = '') {
    panel.hidden = false
    el('probeResult').textContent = message
    el('probeHelp').textContent = help
    el('probeSteps').replaceChildren(
      ...steps.map((step) => {
        const line = document.createElement('span')
        line.dataset.ok = String(step.category === 'ok')
        line.textContent =
          new Date(step.at).toLocaleTimeString('zh-CN', { hour12: false }) + ' · ' + resultLine(step)
        return line
      }),
    )
    refreshText()
  }
  function updateButton() {
    clearTimeout(timer)
    const wait = Math.ceil((cooldown - Date.now()) / 1000)
    probe.disabled = wait > 0
    label.textContent = checking ? '取消检测' : wait > 0 ? '等待 ' + wait + ' 秒' : '检测连接'
    if (wait > 0) timer = setTimeout(updateButton, 1000)
  }
  function cancel() {
    checking?.abort()
    checking = null
    updateButton()
    panel.hidden = true
  }
  function limit(wait) {
    cooldown = Math.max(cooldown, Date.now() + wait * 1000)
    updateButton()
    onLimit()
  }
  probe.onclick = async () => {
    if (checking) return cancel()
    const target = getTarget()
    if (!target || cooldown > Date.now()) return
    const request = new AbortController()
    checking = request
    steps = []
    el('probeDetails').open = false
    updateButton()
    show('正在检查服务状态…', '不会发送账号、登录凭证或消耗 Steam 查询配额。')
    try {
      for (const endpoint of target.auto ? [target, getTarget('alternate')] : [target]) {
        try {
          await probeConnection(endpoint, request.signal, (record) => {
            if (checking !== request) return
            steps.push({ ...record, route: endpoint.label })
            if (record.category === 'ok') show('正在检查 POST 请求…')
          })
          break
        } catch (error) {
          if (
            endpoint !== target ||
            !target.auto ||
            !['network', 'timeout', 'interrupted'].includes(error.category)
          )
            throw error
          show('正在检查备用线路…')
        }
      }
      if (checking === request)
        show('连接检测通过', '服务可达。实际查询后才能确认 Steam 能否返回游戏库。')
    } catch (error) {
      if (checking !== request) return
      if (error.wait) limit(error.wait)
      show(
        (steps.at(-1)?.stage || '检测') + ' 未通过 · ' + error.message,
        error.wait ? '检测限流不影响游戏库查询。' : '可切换网络、换用系统浏览器复测，或导入本机 JSON。',
      )
    } finally {
      if (checking === request) {
        checking = null
        updateButton()
        refreshText()
      }
    }
  }
  el('closeProbe').onclick = () => {
    cancel()
    probe.focus()
  }
  el('copyProbe').onclick = async () => {
    try {
      await navigator.clipboard.writeText(preview.textContent)
      el('copyNotice').textContent = '已复制，不含账号及凭证。'
    } catch {
      const range = document.createRange()
      range.selectNodeContents(preview)
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(range)
      el('copyNotice').textContent = '已选中，请手动复制。'
    }
  }
  return {
    cancel,
    limit,
    get autoWait() {
      return getTarget()?.auto ? cooldown : 0
    },
    record(result) {
      lastRequest = result
      if (checking) return refreshText()
      steps = []
      if (result.category === 'ok' || result.category === 'partial') {
        panel.hidden = true
      } else if (result.category !== 'cancelled') {
        show(resultLine(result), '可检测连接，或展开下方诊断信息后复制。不会包含查询账号。')
      }
    },
  }
}
