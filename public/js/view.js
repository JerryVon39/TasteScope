import { esc } from './report.js'
import { animateMetrics, mountVisualizations } from './visualizations.js'
import { mountAchievements, mountPreferences } from './taste-panels.js'

import { states, steamScopes, steamStoreCandidates } from './stats.js'
const paths = {
  archive: 'M4 7V4h16v3H4Zm1 0v13h14V7m-9 5h4',
  namecard: 'M3 5h18v14H3V5Zm5 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm-3 7q3-4 6 0m3-6h4m-4 4h3',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  pad: 'M8 6h8c3 0 4 3 5 7l1 5a2.5 2.5 0 0 1-4 2l-4-4h-4l-4 4a2.5 2.5 0 0 1-4-2l1-5q1-7 5-7ZM6 11h4m-2-2v4m7-1h.2m2-2h.2',
  tv: 'M4 7h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V9q0-2 2-2Zm4 5v3m8-3v3M7 2l5 5 5-5',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 4 3q-1 .5-1 2m0 3h.1',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  close: 'M5 5l14 14M5 19 19 5',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  graph: 'M4 19v-7m8 7V5m8 14V9',
  star: 'm12 2 3 6 7 1-5 5 1.3 7L12 18l-6.3 3L7 14 2 9l7-1z',
}
export function icons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    el.innerHTML = `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${paths[el.dataset.icon]}"/></svg>`
  }
}
const options = (labels, selected) =>
  labels
    .map((name, i) => `<option value="${i}" ${selected === i ? 'selected' : ''}>${name}</option>`)
    .join('')
function card(section) {
  const max = Math.max(...section.rows.map((x) => x.weight), 1)
  return `<section class="card"><h3>${esc(section.title)}</h3><p class="note">${esc(section.note)}</p>${
    section.rows
      .map(
        ({ cells: [k, v, d], weight }) => `<div class="row"><b>${esc(k)}</b><span>${esc(v)}</span>
 ${weight !== null ? `<div class="track" title="${esc([k, v, d].join(' · '))}"><i style="--bar:${Number((100 * weight) / max) || 0}%"></i></div>` : ''}${d ? `<small>${esc(d)}</small>` : ''}</div>`,
      )
      .join('') || '<p class="muted">暂无可统计数据</p>'
  }</section>`
}
function picture(url, cls) {
  if (!url) return ''
  try {
    const image = new URL(url)
    if (
      image.protocol !== 'https:' ||
      image.username ||
      image.password ||
      ![
        'lain.bgm.tv',
        'lain.bangumi.lol',
        'avatars.steamstatic.com',
        'avatars.fastly.steamstatic.com',
        'avatars.akamai.steamstatic.com',
        'shared.fastly.steamstatic.com',
        'shared.akamai.steamstatic.com',
        'shared.cloudflare.steamstatic.com',
        'cdn.akamai.steamstatic.com',
        'cdn.cloudflare.steamstatic.com',
      ].includes(image.hostname)
    )
      return ''
    return `<img alt="" referrerpolicy="no-referrer" class="${cls}" src="${esc(image.href)}" loading="lazy">`
  } catch {
    return ''
  }
}
document.addEventListener(
  'error',
  (e) => {
    if (e.target instanceof HTMLImageElement) e.target.remove()
  },
  true,
)
export function render(s) {
  navListener?.abort()
  const root = document.querySelector('#dashboard')
  const { platform, data, stats, demo } = s
  const steam = platform === 'steam'
  if (!steam && data.total === null) {
    root.innerHTML = `<div class="card"><h3>${esc(data.name)}</h3><p class="note">暂未取得收藏数据。</p><button id="reset">查看示例</button></div>`
    return
  }
  const profileUrl =
    demo && data.asOf && steam
      ? 'https://steamcommunity.com/id/' + encodeURIComponent(data.id) + '/'
      : steam
        ? 'https://steamcommunity.com/profiles/' + encodeURIComponent(data.id)
        : 'https://bgm.tv/user/' + encodeURIComponent(data.username)
  const iconSet = steam ? ['pad', 'clock', 'pulse', 'graph'] : ['tv', 'clock', 'star', 'graph']
  const canExtend = steam
    ? data.ticket && steamStoreCandidates(data).length
    : data.complete &&
      data.items.some((x) => !x.full && !x.unavailable && (!s.scope || x.type === s.scope))
  const insights = stats.sections.find((section) => section.kind === 'insights')
  const steamSettings = steam
    ? `<div class="card steam-scope">
      <label for="steamScope">统计范围</label>
      <select id="steamScope" data-steam-edit>${Object.entries(steamScopes)
        .map(
          ([key, label]) =>
            `<option value="${key}" ${key === s.steamScope ? 'selected' : ''}>${label}</option>`,
        )
        .join('')}</select>
      ${s.excludedApps.size ? `<button id="clearExclusions" data-steam-edit>清除 ${s.excludedApps.size} 项手动排除</button>` : ''}
      <button type="button" id="manageClasses" data-steam-edit class="border">手动分类</button>
      <p class="note">${esc(stats.scopeNote)} ${esc(stats.classificationNote)} ${s.steamScope === 'games' ? '待分类应用也在范围外。' : ''}</p>
    </div>`
    : ''
  root.innerHTML = `<div class="profile"><div class="identity">
 <span class="avatar">${esc(Array.from(data.name)[0] || '?')}${picture(data.avatar, 'face')}</span><div><h2>${esc(data.name)} <span class="badge">${demo ? '示例报告' : data.complete ? '调查报告' : '部分数据'}</span></h2>
 <p class="detail">${esc(s.caption)}${data.asOf || (!demo && data.id) ? ' · ' + `<a class="profileLink" href="${profileUrl}" target="_blank" rel="noreferrer">${esc(data.username || data.id)} ↗</a>` : ''}</p></div></div>
 <div class="tools">
 ${!demo ? '<button id="reset">查看示例</button>' : ''}
 ${!steam ? `<select id="analysis" aria-label="分析范围">${options(states, s.scope)}</select>` : ''}
 ${!demo && canExtend ? `<button class="border" id="extend">${steam ? '补全分类与类型' : '补全更多标签'}</button>` : ''}
 <button class="border" id="transfer" hidden>导出 JSON</button>
 <button class="border" id="openDuo" type="button">好友对比</button>
 <button class="border" id="openRecap">趣味回顾</button>
 <button class="border" id="sharePoster" type="button">分享海报</button>
 <button class="primary" id="export"><span data-icon="download"></span>导出报告</button></div></div>
 ${(data.warnings || []).map((x) => `<p class="note">${esc(x)}</p>`).join('')}
 ${data.sign ? `<details class="signature"><summary>个人签名</summary>${esc(data.sign)}</details>` : ''}
 ${steamSettings}
 <div class="metrics" id="reportOverview">${stats.metrics.map(([name, value, note], i) => `<article class="metric"><span><span data-icon="${iconSet[i]}"></span>${esc(name)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></article>`).join('')}</div>
 ${
   insights?.rows.length
     ? `<section class="card report-insights"><h3>数据解读</h3>
 <p class="note">${esc(insights.note)}</p><div class="insight-grid">${insights.rows
   .map(
     ({ cells: [label, value, reason] }) =>
       `<article><h4>${esc(label)}</h4><strong>${esc(value)}</strong><p>${esc(reason)}</p></article>`,
   )
   .join('')}</div></section>`
     : ''
 }
 <button class="open-discovery" id="openDiscover" type="button"><span data-icon="star"></span>
   <strong>${steam ? '今天玩什么？' : '下一部看什么？'}</strong>
   <span>探索收藏与跨平台共同题材</span><span data-icon="arrow"></span>
 </button>
 <div id="reportAchievements"></div>
 ${steam ? '' : '<div id="reportPreferences"></div>'}
 <div id="reportCharts" class="report-charts"></div>
 <div class="panels" id="reportStats">${stats.sections
   .filter((section) => section.kind !== 'insights')
   .map(card)
   .join('')}</div>
 <section class="card full" id="reportLibrary"><div class="head"><h3>${steam ? '应用库' : '动画收藏'}</h3><div class="tools"><input id="keyword" type="search" placeholder="搜索作品" value="${esc(s.keyword)}" aria-label="搜索作品">
 <select id="filter" aria-label="列表筛选">${options(steam ? ['全部应用', '启动过', '未启动', '时长未知'] : states, s.filter)}</select></div></div>
 ${steam ? `<label class="manage-apps"><input type="checkbox" id="manageApps" data-steam-edit ${s.manageApps ? 'checked' : ''}>显示范围外及仅有近期记录的应用</label>` : ''}
 <div id="list"></div></section>`
  mountReportNav(root, steam)
  icons(root)
  mountAchievements(root.querySelector('#reportAchievements'), s)
  if (!steam) mountPreferences(root.querySelector('#reportPreferences'), s)
  mountVisualizations(root.querySelector('#reportCharts'), s, picture)
  animateMetrics(root, s)
  list(s)
}
export function list(s) {
  const { platform, stats, keyword, filter } = s
  const search = keyword.trim().toLowerCase()
  const matches = (e) => (!filter || e.type === filter) && e.title.toLowerCase().includes(search)
  s.filtered = stats.entries.filter(matches)
  const steam = platform === 'steam'
  const displayed = steam && s.manageApps ? stats.applicationEntries.filter(matches) : s.filtered
  const count = displayed.length
  const pages = Math.max(1, Math.ceil(count / 12))
  s.page = Math.min(pages, Math.max(1, s.page))
  const base = platform === 'steam' ? 'https://store.steampowered.com/app/' : 'https://bgm.tv/subject/'
  document.querySelector('#list').innerHTML =
    displayed
      .slice((s.page - 1) * 12, s.page * 12)
      .map((e) => {
        const [name, v, d] = e.cells
        const excluded = steam && s.excludedApps.has(e.id)
        const action = steam
          ? `<button class="app-exclusion" type="button" data-steam-edit data-exclude-app="${esc(e.id)}" ${s.steamEditingDisabled ? 'disabled' : ''} aria-label="${excluded ? '恢复' : '排除'} ${esc(name)}">${excluded ? '恢复' : '排除'}</button>`
          : ''
        const scopeMark = steam && !e.included ? ' · 当前范围外' : ''
        return `<div class="row">${s.demo && !s.data.asOf ? `<b>${esc(name)}</b>` : `<a href="${base}${encodeURIComponent(e.id)}" target="_blank" rel="noreferrer">${picture(e.cover, 'cover')}${esc(name)} ↗</a>`}<span>${esc(v)}</span><small>${esc(d + scopeMark)}${e.comment ? ' · ' + esc(e.comment) : ''}</small>${action}</div>`
      })
      .join('') +
    (count ? '' : '<p class="note">当前列表没有符合条件的应用或作品。</p>') +
    `<div class="pager"><button id="prev" ${s.page === 1 ? 'disabled' : ''}>上一页</button><span>${s.page} / ${pages} · 共 ${count} 项</span><button id="next" ${s.page === pages ? 'disabled' : ''}>下一页</button></div>`
}

let navListener
function mountReportNav(root, steam) {
  const destinations = [
    ['reportOverview', '概览'],
    ['reportAchievements', '成就'],
    ...(!steam ? [['reportPreferences', '题材']] : []),
    ['reportCharts', '图表'],
    ['reportStats', '统计'],
    ['reportLibrary', steam ? '应用库' : '收藏'],
  ]
  const bar = document.createElement('div')
  bar.className = 'report-nav'
  bar.setAttribute('role', 'navigation')
  bar.setAttribute('aria-label', '报告章节')
  bar.innerHTML =
    destinations
      .map(([id, label]) => '<button type="button" data-jump="' + id + '">' + label + '</button>')
      .join('') + '<button type="button" data-jump="hero" aria-label="返回查询">↑</button>'
  root.querySelector('.profile').after(bar)
  bar.onclick = (event) => {
    const dest = document.getElementById(event.target.dataset.jump)
    if (!dest) return
    dest.tabIndex = -1
    dest.focus({ preventScroll: true })
    dest.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }
  const updateActive = () => {
    let current = destinations[0][0]
    for (const [id] of destinations)
      if (document.getElementById(id).getBoundingClientRect().top <= 98) current = id
    for (const btn of bar.children) {
      if (btn.dataset.jump === current) btn.setAttribute('aria-current', 'location')
      else btn.removeAttribute('aria-current')
    }
  }
  navListener = new AbortController()
  window.addEventListener('scroll', updateActive, { passive: true, signal: navListener.signal })
  updateActive()
}
