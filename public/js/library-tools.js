import { steamAppKind, num } from './stats.js'
import { esc } from './report.js'

const pref = 'tastescope:app-classes:1'
const labels = { game: '游戏', software: '软件 / 工具', unknown: '待分类' }

export function readClasses() {
  try {
    const items = JSON.parse(localStorage.getItem(pref) || '[]')
    return new Map(
      items.filter(
        ([id, kind]) => Number.isSafeInteger(id) && id > 0 && ['game', 'software'].includes(kind),
      ),
    )
  } catch {
    return new Map()
  }
}

export function openClasses(state, apply) {
  const dialog = document.getElementById('classDialog')
  const $ = (id) => dialog.querySelector('#class' + id)
  const apps = new Map()
  for (const app of [...(state.data.games || []), ...(state.data.recent || [])]) {
    if (!apps.has(app.id))
      apps.set(app.id, { ...app, appType: app.appType ?? state.data.appTypes?.[app.id] })
  }
  const saved = readClasses()
  const changes = new Map(state.manualClasses)
  const original = (app) => steamAppKind(app)
  const selected = new Set()
  let start = 0,
    found = []
  dialog.innerHTML = `<div class="dialoghead"><h2 id="classTitle">管理应用分类</h2><button class="border" id="classClose">取消</button></div>
    <p class="note">按应用编号修正游戏和软件。恢复自动识别会撤销手动标记，保留商店或文件中的原始分类。</p>
    <div class="tools"><input type="search" placeholder="名称或 App ID" aria-label="搜索分类列表" id="classSearch">
    <select id="classFilter" aria-label="筛选分类"><option value="">全部应用</option><option value="unknown">待分类</option>
    <option value="game">游戏</option><option value="software">软件 / 工具</option><option value="manual">手动标记</option></select></div>
    <div class="tools class-actions"><button id="classPage">选中本页</button><button id="classClear">取消选择</button>
    <button data-class-set="game" class="border">设为游戏</button><button data-class-set="software" class="border">设为软件</button>
    <button data-class-set="auto" class="border">恢复自动</button></div>
    <p class="note" id="classCount" role="status"></p><div id="classRows"></div>
    <div class="pager"><button id="classPrev">上一页</button><span id="classPages"></span><button id="classNext">下一页</button></div>
    <p class="note"><label><input type="checkbox" id="classKeep"> 在此浏览器记住分类，供其他 Steam 报告复用</label></p>
    <p class="note">只保存 App ID 和分类，不保存账号。取消勾选并应用将清除本机记住的分类。示例和导入文件默认独立。</p>
    <div class="tools"><button class="primary" id="classApply">应用分类</button>
    <button id="classRestore">全部恢复自动</button><span role="status" id="classStatus"></span></div>`
  $('Keep').checked = saved.size > 0
  function count() {
    $('Count').textContent =
      '筛选结果 ' + num(found.length) + ' 款 · 已选择 ' + num(selected.size) + ' 款（跨页保留）'
    for (const btn of dialog.querySelectorAll('[data-class-set]')) btn.disabled = !selected.size
  }
  function render() {
    const filter = $('Filter').value
    const q = $('Search').value.trim().toLowerCase()
    found = [...apps.values()].filter((app) => {
      const matches = !q || app.title.toLowerCase().includes(q) || String(app.id) === q
      return (
        matches &&
        (!filter ||
          (filter === 'manual'
            ? changes.has(app.id)
            : (changes.get(app.id) || original(app)) === filter))
      )
    })
    start = Math.min(start, Math.max(0, Math.floor((found.length - 1) / 10) * 10))
    $('Rows').innerHTML =
      found
        .slice(start, start + 10)
        .map(
          (app) =>
            `<label><input type="checkbox" data-app="${app.id}" ${selected.has(app.id) ? 'checked' : ''}>
      <span>${esc(app.title)} <small>· ${app.id}</small></span>
      <small>${changes.has(app.id) ? '手动 · ' : ''}${labels[changes.get(app.id) || original(app)]}</small></label>`,
        )
        .join('') || '<p class="note">没有符合条件的应用。</p>'
    $('Prev').disabled = !start
    $('Next').disabled = start + 10 >= found.length
    $('Pages').textContent = start / 10 + 1 + ' / ' + Math.max(1, Math.ceil(found.length / 10))
    count()
  }
  $('Rows').onchange = (e) => {
    const id = Number(e.target.dataset.app)
    if (e.target.checked) selected.add(id)
    else selected.delete(id)
    count()
  }
  $('Filter').onchange = $('Search').oninput = () => {
    start = 0
    render()
  }
  $('Page').onclick = () => {
    for (const app of found.slice(start, start + 10)) selected.add(app.id)
    render()
  }
  $('Clear').onclick = () => {
    selected.clear()
    render()
  }
  $('Prev').onclick = () => {
    start -= 10
    render()
  }
  $('Next').onclick = () => {
    start += 10
    render()
  }
  for (const btn of dialog.querySelectorAll('[data-class-set]'))
    btn.onclick = () => {
      for (const id of selected) {
        if (btn.dataset.classSet === 'auto') changes.delete(id)
        else changes.set(id, btn.dataset.classSet)
      }
      selected.clear()
      render()
    }
  $('Restore').onclick = () => {
    for (const id of apps.keys()) changes.delete(id)
    selected.clear()
    render()
  }
  $('Close').onclick = () => dialog.close()
  $('Apply').onclick = () => {
    try {
      if ($('Keep').checked) {
        for (const id of apps.keys()) {
          if (changes.has(id)) saved.set(id, changes.get(id))
          else if (state.manualClasses.has(id)) saved.delete(id)
        }
        localStorage.setItem(pref, JSON.stringify([...saved]))
      } else if (saved.size) localStorage.removeItem(pref)
    } catch {
      $('Status').textContent = '浏览器无法保存设置，请取消勾选后重试。'
      return
    }
    apply(changes)
    dialog.close()
    document.getElementById('manageClasses')?.focus({ preventScroll: true })
  }
  dialog.onclose = () => {
    dialog.replaceChildren()
    dialog.onclose = null
  }
  render()
  dialog.showModal()
}
