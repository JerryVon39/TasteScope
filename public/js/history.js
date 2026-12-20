import { renderTrends } from './trends.js'
import { download, esc } from './report.js'
import { hours, num, states, steamScopes } from './stats.js'
import {
  compareHistory,
  historyPeriod,
  historyPeriods,
  historyTime,
  localDay,
} from './history-compare.js'
import {
  canCapture,
  captureHistory,
  historyAccount,
  HISTORY_BYTES,
  HISTORY_LIMIT,
  historyArchive,
  historySize,
  parseHistoryArchive,
} from './history-model.js'

const preference = 'tastescope:history-enabled'
const storeName = 'snapshots'
const $ = (id) => document.getElementById(id)
const platformName = (record) => (record.platform === 'steam' ? 'Steam' : 'Bangumi')
const dateLabel = (value) => new Date(value).toLocaleString('zh-CN', { hour12: false })
const coverageTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  timeZoneName: 'shortOffset',
})
let pendingDB

function database() {
  pendingDB ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('tastescope-history', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'id' })
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  }).catch((error) => {
    pendingDB = null
    throw error
  })
  return pendingDB
}

export async function readSnapshots() {
  const db = await database()
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).getAll()
    request.onerror = () => reject(request.error)
    request.onsuccess = () =>
      resolve(request.result.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)))
  })
}

async function changeSnapshots(change) {
  const db = await database()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite')
    const store = transaction.objectStore(storeName)
    const request = store.getAll()
    let result, error
    request.onsuccess = () => {
      try {
        result = change(store, request.result)
      } catch (failure) {
        error = failure
        transaction.abort()
      }
    }
    transaction.onabort = () => reject(error || transaction.error)
    transaction.oncomplete = () => resolve(result)
  })
}

function addSnapshots(incoming) {
  return changeSnapshots((store, existing) => {
    const known = new Set(existing.map((entry) => entry.id))
    const fresh = incoming.filter((entry) => !known.has(entry.id))
    if (
      existing.length + fresh.length > HISTORY_LIMIT ||
      historySize([...existing, ...fresh]) > HISTORY_BYTES
    )
      throw Error('本机历史已达 120 份或 16 MiB。请先导出并清理旧快照。')
    for (const entry of fresh) store.add(entry)
    return fresh.length
  })
}

function clearSnapshots(account) {
  return changeSnapshots((store, existing) => {
    if (!account) {
      store.clear()
      return existing.length
    }
    const matches = existing.filter((entry) => entry.key === account)
    for (const entry of matches) store.delete(entry.id)
    return matches.length
  })
}

function optedIn() {
  try {
    return localStorage.getItem(preference) === '1'
  } catch {
    return false
  }
}

function steamDetails(entry) {
  const games = entry.games
  const recent = entry.recent
  const time = (rows, field) => {
    const known = rows?.filter((row) => row[field] !== null)
    if (!known?.length) {
      const incomplete =
        entry.scope === 'games' &&
        (field === 'recent' ? entry.incompleteRecentClassification !== false : entry.unclassified !== 0)
      return rows?.length === 0 && !incomplete ? '0 小时' : '不可用'
    }
    return num(known.reduce((total, row) => total + row[field], 0) / 60) + ' 小时'
  }
  return `范围 · ${steamScopes[entry.scope]}。游戏库 ${games ? games.length + ' 款' : '不可用'}，累计 ${time(games, 'minutes')}，近两周 ${time(recent, 'recent')}。`
}

function bangumiDetails(entry) {
  const items = entry.items
  const selected = entry.scope ? items.filter((item) => item.type === entry.scope) : items
  const rated = selected.filter((item) => item.rate > 0)
  const average = rated.length
    ? (rated.reduce((sum, item) => sum + item.rate, 0) / rated.length).toFixed(2)
    : '—'
  return `收藏 ${items.length} 部，看过 ${items.filter((item) => item.type === 2).length} 部。「${states[entry.scope]}」范围内，个人均分 ${average}（${rated.length} 部已评分）。`
}

function renderSnapshot(entry) {
  const detail = $('historyDetail')
  if (!entry) {
    detail.textContent = '当前范围暂无快照。'
    return
  }
  const heading = `<p><strong>${esc(entry.name)}</strong> · ${platformName(entry)} · ${esc(dateLabel(entry.recordedAt))}</p>`
  const summary = entry.platform === 'steam' ? steamDetails(entry) : bangumiDetails(entry)
  const provenance =
    entry.platform === 'bangumi'
      ? '<p>上方时间是保存快照的时间。下面的首播年份与收藏更新时间来自平台。快照没有实际观看日期。</p>'
      : ''
  const preview =
    entry.platform === 'bangumi'
      ? '<ul>' +
        entry.items
          .slice(0, 5)
          .map(
            (item) =>
              `<li>${esc(item.title)} · 首播 ${esc(item.releaseYear ?? '未知')} · 收藏更新 ${esc(item.collectionUpdatedAt ? dateLabel(item.collectionUpdatedAt) : '未知')}</li>`,
          )
          .join('') +
        '</ul>'
      : ''
  detail.innerHTML =
    heading +
    (entry.observedAt ? `<p>数据读取完成于 ${esc(dateLabel(entry.observedAt))}</p>` : '') +
    `<p>${esc(summary)}${entry.partial ? ' 本次资料有缺失。' : ''}</p>` +
    provenance +
    preview
}

function metric(label, value, note) {
  return `<div class="history-metric"><dt>${esc(label)}</dt><dd>${esc(value)}</dd><small>${esc(note)}</small></div>`
}

function listChanges(title, rows, format = (row) => row) {
  if (!rows.length) return ''
  return `<details class="history-changes"><summary>${esc(title)} · ${num(rows.length)} 项</summary>
    <ol>${rows
      .slice(0, 12)
      .map((row) => `<li>${esc(format(row))}</li>`)
      .join('')}</ol>
    ${rows.length > 12 ? '<p class="note">显示前 12 项。</p>' : ''}</details>`
}

const delta = (value) => (value > 0 ? '+' : '') + num(value)
const endpoint = (values) => values.map((value) => (value == null ? '—' : num(value))).join(' → ')
const rateText = (value) => (value ? value + ' 分' : '未评分')

function steamComparison(result) {
  const { counts, recognized, sameScope, played, before, after } = result
  const diff = (values, games = false) => {
    if (!sameScope || values.some((count) => count == null)) return '无法计算同口径净变化'
    if (games && !result.comparableGames) return '分类不完整或覆盖情况未知，暂不计算净变化'
    return '净变化 ' + delta(values[1] - values[0])
  }
  const onlyGames = before.scope === 'games' && after.scope === 'games'
  const counted = played?.minutes
  const time = counted == null ? '—' : `${num(counted / 60n)} 小时 ${num(counted % 60n)} 分钟`
  const notes = [
    `统计范围 · ${steamScopes[before.scope]} → ${steamScopes[after.scope]}`,
    sameScope
      ? '库内数量按当次纳入的应用统计，可能随平台库或应用分类变化。'
      : '两次统计范围或排除规则有差异，应用数量仅列各自的记录值。',
    '累计时长按两端均有记录的应用逐项比较。新出现、已移除、时长缺失或回退的应用不计入新增时长。近两周滚动记录不参与计算。',
  ]
  if (before.partial || after.partial) notes.push('至少一份快照标记为部分数据，结果只反映可比较的记录。')
  return `<dl class="history-metrics">
    ${metric(onlyGames ? '已识别游戏' : '库内应用', endpoint(counts), diff(counts, onlyGames))}
    ${!onlyGames && recognized.some((value) => value != null) ? metric('已识别游戏', endpoint(recognized), diff(recognized, true)) : ''}
    ${metric('可确认的累计增量', time, played ? `${played.eligible} / ${played.common} 款共同应用可比` : '至少一端缺少游戏库')}
    ${metric('共同应用中未计入', played ? num(played.missing + played.decreased) : '—', played ? `时长缺失 ${played.missing} · 时长回退 ${played.decreased}` : '缺少可比较的记录')}
  </dl>
  ${notes.map((note) => `<p class="note">${esc(note)}</p>`).join('')}
  ${listChanges(
    '累计增量作品',
    played?.gains || [],
    (item) => `${item.title} · +${hours(item.minutes)}`,
  )}`
}

function bangumiComparison(result) {
  const { complete, summaries, watched, leftWatched, ratings } = result
  const pair = (key) => endpoint(summaries.map((summary) => summary[key]))
  const difference = (key) =>
    complete ? '净变化 ' + delta(summaries[1][key] - summaries[0][key]) : '部分数据'
  const mean = summaries.map((summary) => summary.mean?.toFixed(2) ?? '—').join(' → ')
  return `<dl class="history-metrics">
    ${metric('记录为看过', pair('watched'), `新增 ${num(watched.length)} 部 · 移出 ${num(leftWatched)} 部`)}
    ${metric('已评分', pair('rated'), difference('rated'))}
    ${metric('个人均分', mean, '每端仅统计有个人评分的动画')}
    ${metric('满分动画', pair('perfect'), difference('perfect'))}
  </dl>
  <p class="note">评分与收藏比较使用快照里的全部动画收藏。新增看过表示状态变为看过，或较晚的快照首次记录该作品且标为看过。快照无法提供实际观看日期。</p>
  ${complete ? '' : '<p class="note">至少一份快照为部分数据。新增或移出看过仅统计两端都可匹配的作品。</p>'}
  ${listChanges('新增看过的作品', watched)}
  ${listChanges(
    '共同作品的个人评分变化',
    ratings,
    (item) => `${item.title} · ${rateText(item.before)} → ${rateText(item.after)}`,
  )}`
}

function renderComparison(result, period = null, mode = 'compare') {
  const detail = $('historyDetail')
  const heading = period
    ? `<h3>${historyPeriods[mode]}</h3><p>日历周期 · ${esc(localDay(period.start))} 至 ${esc(localDay(period.end))}（结束日不含）</p>`
    : '<h3>快照对比</h3>'
  if (!result) {
    const only = period?.last
    detail.innerHTML =
      heading +
      `<p>${
        only
          ? `周期内有 ${num(period.count)} 份快照，只有一个可用时间点（${esc(coverageTime.format(new Date(historyTime(only))))}）。`
          : '至少需要两份同账号、时间不同的快照。'
      } 本期暂无可计算的覆盖区间。</p>`
    return
  }
  const { before, after } = result
  const start = coverageTime.format(new Date(historyTime(before)))
  const end = coverageTime.format(new Date(historyTime(after)))
  const timestamps =
    before.observedAt && after.observedAt
      ? '两端为数据读取完成时间。'
      : '旧快照仅有保存时间，相关端点以保存时间代替读取时间。'
  detail.innerHTML =
    heading +
    `<p><strong>${esc(after.name)}</strong> · ${platformName(after)}</p>
    <p><strong>实际覆盖区间</strong> · ${esc(start)} 至 ${esc(end)}</p>
    <p class="note">${period ? `使用周期内 ${num(period.count)} 份记录中最早和最晚的时间点。` : ''}${timestamps} 数字表示两次记录之间可观察到的变化。</p>` +
    (result.platform === 'steam' ? steamComparison(result) : bangumiComparison(result))
}

export function openHistory(getReport) {
  const dialog = $('historyDialog')
  const account = $('historyAccount')
  const choices = $('historySnapshot')
  const view = $('historyView')
  const baseline = $('historyBaseline')
  const periodDate = $('historyPeriodDate')
  const notice = $('historyStatus')
  const enabled = $('historyEnabled')
  let records = []
  let busy = false

  function updateButtons() {
    dialog.querySelector('.close').disabled = busy
    enabled.disabled = busy
    account.disabled = busy || !records.length
    choices.disabled = busy || choices.options.length === 0
    view.disabled = busy || !choices.value
    baseline.disabled = busy || !baseline.options.length
    periodDate.disabled = busy || !choices.value
    $('historySave').disabled = busy || !enabled.checked || !canCapture(getReport())
    $('historyImport').disabled = busy || !enabled.checked
    $('historyExport').disabled = busy || !choices.value
    $('historyClear').disabled = busy || !choices.value
  }
  dialog.oncancel = (event) => {
    if (busy) event.preventDefault()
  }

  function showView(resetDate = false) {
    const current = records.find((record) => record.id === choices.value)
    $('historyBaselineRow').hidden = view.value !== 'compare'
    $('historyPeriodRow').hidden = !Object.hasOwn(historyPeriods, view.value)
    if (resetDate) {
      periodDate.value = current ? localDay(new Date(historyTime(current))) : ''
      const wanted = baseline.value
      const earlier = current
        ? records
            .filter((record) => record.key === current.key && historyTime(record) < historyTime(current))
            .sort((a, b) => historyTime(b).localeCompare(historyTime(a)))
        : []
      baseline.replaceChildren(
        ...earlier.map((record) => new Option(dateLabel(historyTime(record)), record.id)),
      )
      if (earlier.some((record) => record.id === wanted)) baseline.value = wanted
    }
    if (!current || view.value === 'snapshot') {
      renderSnapshot(current)
    } else if (view.value === 'trend') {
      renderTrends($('historyDetail'), records, current)
    } else if (view.value === 'compare') {
      renderComparison(
        compareHistory(
          records.find((record) => record.id === baseline.value),
          current,
        ),
      )
    } else {
      const period = historyPeriod(records, current.key, view.value, periodDate.value)
      if (period) renderComparison(compareHistory(period.first, period.last), period, view.value)
      else $('historyDetail').textContent = '请选择周期内的有效日期。'
    }
  }

  function showAccount(wanted) {
    const scoped = records.filter((record) => !account.value || record.key === account.value)
    choices.replaceChildren(
      ...scoped.map(
        (record) =>
          new Option(
            `${dateLabel(record.recordedAt)} · ${platformName(record)} · ${record.name}`,
            record.id,
          ),
      ),
    )
    if (scoped.some((record) => record.id === wanted)) choices.value = wanted
    $('historyExport').textContent = account.value ? '导出该账号的历史' : '导出全部历史'
    $('historyClear').textContent = account.value ? '清空该账号的历史' : '清空全部历史'
    showView(true)
  }

  async function refresh(wantedAccount = account.value, wantedId = choices.value) {
    records = await readSnapshots()
    const groups = new Map()
    for (const record of records) {
      if (!groups.has(record.key)) {
        groups.set(record.key, `${platformName(record)} · ${record.name}（${record.account}）`)
      }
    }
    account.replaceChildren(
      new Option('全部账号', ''),
      ...Array.from(groups, ([key, name]) => new Option(name, key)),
    )
    account.value = groups.has(wantedAccount) ? wantedAccount : ''
    showAccount(wantedId)
  }

  async function perform(task) {
    if (busy) return
    busy = true
    notice.textContent = ''
    updateButtons()
    try {
      notice.textContent = (await task()) || ''
    } catch (error) {
      notice.textContent =
        error instanceof DOMException ? '无法读写本地 IndexedDB，请检查浏览器存储限制。' : error.message
    } finally {
      busy = false
      updateButtons()
    }
  }

  enabled.checked = optedIn()
  view.value = 'snapshot'
  enabled.onchange = () => {
    try {
      localStorage.setItem(preference, enabled.checked ? '1' : '0')
      notice.textContent = enabled.checked ? '已开启手动保存。' : '已暂停保存，可继续查看和管理历史。'
    } catch {
      enabled.checked = optedIn()
      notice.textContent = '浏览器无法保存历史设置。'
    }
    updateButtons()
  }
  account.onchange = () => {
    showAccount()
    updateButtons()
  }
  choices.onchange = () => {
    showView(true)
    updateButtons()
  }
  view.onchange = baseline.onchange = periodDate.onchange = () => showView()
  $('historySave').onclick = () =>
    perform(async () => {
      const record = captureHistory(getReport())
      await addSnapshots([record])
      await refresh(record.key, record.id)
      return '已保存到当前浏览器。'
    })
  const file = $('historyFile')
  $('historyImport').onclick = () => file.click()
  file.onchange = () => {
    const selected = file.files[0]
    file.value = ''
    if (!selected) return
    perform(async () => {
      if (selected.size > HISTORY_BYTES) throw Error('快照文件超过 16 MiB。')
      const imported = parseHistoryArchive(await selected.text())
      const count = await addSnapshots(imported)
      await refresh()
      return `已导入 ${count} 份，跳过 ${imported.length - count} 份已有快照。`
    })
  }
  $('historyExport').onclick = () =>
    perform(() => {
      const recordsToExport = records.filter((record) => !account.value || record.key === account.value)
      const blob = new Blob([historyArchive(recordsToExport)], { type: 'application/json' })
      download(blob, { platform: 'TasteScope', report: { name: 'history' } }, 'json')
      return `已导出 ${recordsToExport.length} 份快照，文件包含账号标识。`
    })
  $('historyClear').onclick = () => {
    const target = account.value
    if (!confirm(target ? '清空选中账号的本地快照？' : '清空此浏览器中的全部历史快照？')) return
    perform(async () => {
      const deleted = await clearSnapshots(target)
      await refresh()
      return `已清理 ${deleted} 份快照。`
    })
  }
  dialog.showModal()
  perform(() => refresh(historyAccount(getReport()), ''))
}
