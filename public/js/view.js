import { esc } from './report.js'

import { states } from './stats.js'
const paths = {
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
      ![
        'lain.bgm.tv',
        'lain.bangumi.lol',
        'avatars.steamstatic.com',
        'avatars.fastly.steamstatic.com',
        'avatars.akamai.steamstatic.com',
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
    ? data.ticket
    : data.complete &&
      data.items.some((x) => !x.full && !x.unavailable && (!s.scope || x.type === s.scope))
  root.innerHTML = `<div class="profile"><div class="identity">
 <span class="avatar">${esc(Array.from(data.name)[0] || '?')}${picture(data.avatar, 'face')}</span><div><h2>${esc(data.name)} <span class="badge">${demo ? '示例报告' : data.complete ? '调查报告' : '部分数据'}</span></h2>
 <p class="detail">${esc(s.caption)}${data.asOf || (!demo && data.id) ? ' · ' + `<a class="profileLink" href="${profileUrl}" target="_blank" rel="noreferrer">${esc(data.username || data.id)} ↗</a>` : ''}</p></div></div>
 <div class="tools">
 ${!demo ? '<button id="reset">查看示例</button>' : ''}
 ${!steam ? `<select id="analysis" aria-label="分析范围">${options(states, s.scope)}</select>` : ''}
 ${!demo && canExtend ? `<button class="border" id="extend">${steam ? '分析游戏类型' : '补全更多标签'}</button>` : ''}
 <button class="border" id="transfer" hidden>导出 JSON</button>
 <button class="primary" id="export"><span data-icon="download"></span>导出报告</button></div></div>
 ${(data.warnings || []).map((x) => `<p class="note">${esc(x)}</p>`).join('')}
 ${data.sign ? `<details class="signature"><summary>个人签名</summary>${esc(data.sign)}</details>` : ''}
 <div class="metrics">${stats.metrics.map(([name, value, note], i) => `<article class="metric"><span><span data-icon="${iconSet[i]}"></span>${esc(name)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></article>`).join('')}</div>
 <div class="panels">${stats.sections.map(card).join('')}</div>
 <section class="card full"><div class="head"><h3>${steam ? '游戏库' : '动画收藏'}</h3><div class="tools"><input id="keyword" type="search" placeholder="搜索作品" value="${esc(s.keyword)}" aria-label="搜索作品">
 <select id="filter" aria-label="列表筛选">${options(steam ? ['全部游戏', '玩过', '未启动', '时长未知'] : states, s.filter)}</select></div></div><div id="list"></div></section>`
  icons(root)
  list(s)
}
export function list(s) {
  const { platform, stats, keyword, filter } = s
  const search = keyword.trim().toLowerCase()
  s.filtered = stats.entries.filter(
    (e) => (!filter || e.type === filter) && e.title.toLowerCase().includes(search),
  )
  const count = s.filtered.length
  const pages = Math.max(1, Math.ceil(count / 12))
  s.page = Math.min(pages, Math.max(1, s.page))
  const base = platform === 'steam' ? 'https://store.steampowered.com/app/' : 'https://bgm.tv/subject/'
  document.querySelector('#list').innerHTML =
    s.filtered
      .slice((s.page - 1) * 12, s.page * 12)
      .map((e) => {
        const [name, v, d] = e.cells
        return `<div class="row">${s.demo && !s.data.asOf ? `<b>${esc(name)}</b>` : `<a href="${base}${encodeURIComponent(e.id)}" target="_blank" rel="noreferrer">${picture(e.cover, 'cover')}${esc(name)} ↗</a>`}<span>${esc(v)}</span><small>${esc(d)}${e.comment ? ' · ' + esc(e.comment) : ''}</small></div>`
      })
      .join('') +
    `<div class="pager"><button id="prev" ${s.page === 1 ? 'disabled' : ''}>上一页</button><span>${s.page} / ${pages} · 共 ${count} 项</span><button id="next" ${s.page === pages ? 'disabled' : ''}>下一页</button></div>`
}
