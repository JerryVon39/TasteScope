import { badgeHighlights, medalNames } from './achievements.js'
import { preferenceModes, preferenceNote, preferenceRows } from './preferences.js'
import { esc } from './report.js'
import { num } from './stats.js'

const motifs = {
  hourglass: 'M20 17h24m-24 30h24m-20-29c0 6 2 9 8 14-6 5-8 8-8 14m16-28c0 6-2 9-8 14 6 5 8 8 8 14',
  orbit: 'M32 22a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-17 17c3 7 36-9 34-15-3-7-36 9-34 15Z',
  library: 'M19 44V20h7v24m3 0V17h7v27m4 0V22l6-2 6 22m-34 2h34',
  duo: 'm24 18 4 8 9 1-7 6 2 9-8-5-8 5 2-9-6-6 9-1Zm19 11 3 5 6 1-4 4 1 6-6-3-5 3 1-6-5-4 6-1Z',
  compass: 'M32 15a17 17 0 1 0 0 34 17 17 0 0 0 0-34Zm7 9-4 12-11 4 4-11Z',
  target: 'M32 15a17 17 0 1 0 0 34 17 17 0 0 0 0-34Zm0 9a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 5v6',
  pulse: 'M15 34h10l5-13 6 22 5-9h8',
  screen: 'M15 21h34v24H15Zm7-7 10 7 10-7m-14 13 10 6-10 6Z',
  pen: 'm17 45 4-12 17-17 9 9-17 17Zm18-25 9 9m-23 4 9 9',
  star: 'm32 14 5 12 13 1-10 8 4 14-12-8-12 8 4-14-10-8 13-1Z',
  split: 'M31 17v31M25 24l-8 5v11l8 5m13-23 9 5v11l-9 5',
  gem: 'm22 19-9 11 19 18 19-18-9-11Zm-9 11h38m-29-11 10 29 10-29',
}

function medal(badge) {
  return `<svg class="achievement-medal tier-${badge.tier}" width="58" height="65" viewBox="0 0 64 72" aria-hidden="true">
    <path class="medal-ribbon" d="M18 49h28l4 21-18-7-18 7Z"/>
    <path class="medal-border" d="M32 3 55 16v31L32 60 9 47V16Z"/>
    <path class="medal-inset" d="M32 9 50 19v25L32 54 14 44V19Z"/>
    <path class="medal-icon" d="${motifs[badge.motif]}"/></svg>`
}

export function mountAchievements(root, state) {
  const { badges, title, titleBadge } = state.achievements
  const seen = (state.badgeTiers ??= new Map())
  const fresh = new Set()
  for (const badge of badges) {
    const previous = seen.get(badge.id) || 0
    if (badge.tier > previous) {
      fresh.add(badge.id)
      seen.set(badge.id, badge.tier)
    }
  }
  root.innerHTML = `<section class="card trophy-report" aria-labelledby="trophyTitle">
    <div class="trophy-heading"><div><h3 id="trophyTitle">称号与成就</h3>
    <p class="note">根据当前报告计算，最多选择 3 枚徽章随报告导出。</p></div>
    ${title ? `<div class="profile-title"><strong>${esc(title)}</strong><small>来自「${esc(titleBadge)}」成就 · 仅供娱乐</small></div>` : ''}
    </div>
    <p id="badgeSelection" class="trophy-selection" aria-live="polite"></p>
    <div class="trophy-grid"></div>
    </section>`
  const grid = root.querySelector('.trophy-grid')
  function draw(animate = false) {
    const selected = new Set(badgeHighlights(state).map((badge) => badge.id))
    root.querySelector('#badgeSelection').textContent =
      `${state.achievements.earned.length} / ${badges.length} 项已解锁 · 已选 ${selected.size} / 3 枚`
    grid.innerHTML = badges
      .map((badge) => {
        const next = badge.levels[badge.tier]
        const stateText = badge.value == null ? '资料不足' : medalNames[badge.tier]
        const effect = animate && !state.lightCharts && fresh.has(badge.id) ? ' badge-reveal' : ''
        const checked = selected.has(badge.id)
        return `<article class="trophy-card${effect}">
        <div class="trophy-card-head">${medal(badge)}<div><h4>${esc(badge.name)}</h4><span>${stateText}</span></div></div>
        <p>${esc(badge.note)}</p>
        <small>铜 ${esc(badge.format(badge.levels[0]))} · 银 ${esc(badge.format(badge.levels[1]))} · 金 ${esc(badge.format(badge.levels[2]))}</small>
        <p class="trophy-progress-text">${badge.value == null ? '暂无可比较的进度' : `当前 ${esc(badge.format(badge.value))}${badge.blocked ? ' · 尚未满足满分比例条件' : next === undefined ? ' · 已达最高级' : ' · 下一档 ' + esc(badge.format(next))}`}</p>
        ${next !== undefined && badge.value != null && !badge.blocked ? `<progress max="${next}" value="${Math.min(next, badge.value)}" aria-label="${esc(badge.name)}进度"></progress>` : ''}
        ${badge.tier ? `<label class="trophy-pick"><input type="checkbox" data-badge-id="${badge.id}" aria-label="选用${esc(badge.name)}徽章" ${checked ? 'checked' : ''} ${!checked && selected.size >= 3 ? 'disabled' : ''}>选作代表徽章</label>` : ''}
        </article>`
      })
      .join('')
  }
  grid.onchange = (event) => {
    const checkbox = event.target
    if (!checkbox.matches('input[data-badge-id]')) return
    const id = checkbox.dataset.badgeId
    const selected = new Set(badgeHighlights(state).map((badge) => badge.id))
    if (!checkbox.checked) selected.delete(id)
    else if (selected.size < 3 && state.achievements.earned.some((badge) => badge.id === id))
      selected.add(id)
    state.featuredBadges = [...selected]
    draw()
    grid.querySelector(`[data-badge-id="${id}"]`)?.focus({ preventScroll: true })
  }
  draw(true)
}

export function mountPreferences(root, state) {
  const profile = state.stats.themes
  state.preferenceMode ??= 'watched'
  root.innerHTML = `<section class="card preference-report" aria-labelledby="preferenceTitle">
    <div class="preference-heading"><div><h3 id="preferenceTitle">题材偏好</h3>
    <p class="note">${esc(state.stats.scopeNote)} · ${num(profile.covered)} / ${num(profile.count)} 部有已识别题材</p></div>
    <label>排序 <select id="preferenceMode">${Object.entries(preferenceModes)
      .map(([id, label]) => `<option value="${id}">${label}</option>`)
      .join('')}</select></label></div>
    <p class="note" id="preferenceNote"></p><div id="preferenceRows"></div>
    <details><summary>查看作品形式、来源、公司与年代</summary>
    <p class="note">每类最多显示 6 项。无法归类的 ${num(profile.unclassified)} 个标签不参与题材排名。</p>
    ${profile.groups
      .map(
        (group) =>
          `<p><strong>${esc(group.label)}</strong> · ${
            group.items.length
              ? group.items.map((item) => esc(item.name) + ' ' + num(item.count) + ' 部').join('、')
              : '当前范围暂无资料'
          }</p>`,
      )
      .join('')}
    </details>
    </section>`
  const picker = root.querySelector('#preferenceMode')
  picker.value = state.preferenceMode
  function draw() {
    const rows = preferenceRows(profile, state.preferenceMode)
    root.querySelector('#preferenceNote').textContent = preferenceNote(state.preferenceMode)
    root.querySelector('#preferenceRows').innerHTML = rows.length
      ? `<ol class="preference-rows">${rows
          .map(
            ([name, value, detail]) => `<li>
        <div><strong>${esc(name)}</strong><b>${esc(value)}</b></div><small>${esc(detail)}</small></li>`,
          )
          .join('')}</ol>`
      : '<p class="chart-empty" role="status">当前范围没有符合这一口径的题材数据。</p>'
  }
  picker.onchange = () => {
    state.preferenceMode = picker.value
    draw()
  }
  draw()
}
