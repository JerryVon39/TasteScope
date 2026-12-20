import { analyzeThemes, topicLabels } from './preferences.js'
import { steamAppKind, hours, num, percent } from './stats.js'
import { historyAccount } from './history-model.js'
import { readSnapshots } from './history.js'
import { esc } from './report.js'

// Only near-equivalent labels. "RPG" alone does not imply fantasy, for example.
const aliases = new Map()
for (const [name, tags] of Object.entries({
  动作: ['action'],
  冒险: ['adventure'],
  体育: ['sports', '运动'],
  科幻: ['sci-fi', 'science fiction', 'sf'],
  奇幻: ['fantasy'],
  恐怖: ['horror'],
  悬疑: ['mystery'],
  恋爱: ['romance'],
  音乐: ['music'],
  搞笑: ['comedy', '喜剧'],
  历史: ['historical', 'history'],
  赛博朋克: ['cyberpunk'],
}))
  for (const key of [name, ...tags]) aliases.set(key, name)

function genres(app) {
  return [
    ...new Set(
      (app.genres || [])
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean)
        .map((tag) => aliases.get(tag) || tag),
    ),
  ]
}

export function sharedInterests(steam, bangumi) {
  const games = (steam.stats.scopedGames || []).filter(
    (app) => steamAppKind(app) === 'game' && app.minutes > 0,
  )
  const seen = bangumi.data.items.filter((item) => item.type === 2)
  const subjects = new Map()
  let knownGames = 0,
    knownAnime = 0
  for (const app of games) {
    const tags = genres(app).filter((name) => aliases.has(name))
    if (tags.length) knownGames++
    for (const name of tags) {
      if (!subjects.has(name)) subjects.set(name, { name, games: [], anime: [] })
      subjects.get(name).games.push(app)
    }
  }
  for (const item of seen) {
    const topics = topicLabels(item.tags).filter((name) => aliases.has(name))
    if (topics.length) knownAnime++
    for (const name of topics) subjects.get(name)?.anime.push(item)
  }
  const overlaps = [...subjects.values()].filter((item) => item.anime.length)
  for (const label of overlaps) {
    label.games.sort((a, b) => b.minutes - a.minutes)
    label.anime.sort((a, b) => b.rate - a.rate)
  }
  overlaps.sort(
    (a, b) => Math.min(b.games.length, b.anime.length) - Math.min(a.games.length, a.anime.length),
  )
  return { overlaps, knownGames, knownAnime, games: games.length, seen: seen.length }
}

export function animeSuggestions(items) {
  const watched = analyzeThemes(items.filter((item) => item.type === 2))
  const topics = watched.topics.filter((topic) => topic.watched >= 3)
  const weights = new Map(topics.map((topic) => [topic.name, topic]))
  const ideas = []
  const perTopic = new Map()
  for (const item of items) {
    if (item.type !== 1) continue
    const matched = topicLabels(item.tags)
      .map((name) => weights.get(name))
      .filter(Boolean)
    if (!matched.length) continue
    const score = (topic) =>
      Math.log2(1 + topic.watched) * (topic.rated >= 3 ? topic.adjusted / 10 : 0.5)
    matched.sort((a, b) => score(b) - score(a))
    const top = matched[0]
    const reason =
      '你看过 ' +
      top.watched +
      ' 部「' +
      top.name +
      '」动画' +
      (top.rated >= 3 ? '，其中 ' + top.rated + ' 部已评，均分 ' + top.average.toFixed(2) : '') +
      '。'
    // Give different subjects a turn before repeating the same explanation.
    const round = perTopic.get(top.name) || 0
    perTopic.set(top.name, round + 1)
    ideas.push({ id: item.id, title: item.title, reason, round, score: score(top) })
  }
  return ideas.sort((a, b) => a.round - b.round || b.score - a.score)
}

export function gameSuggestions(state, mode, records = []) {
  const library = state.stats.scopedGames || []
  const games = library.filter((app) => steamAppKind(app) === 'game')
  const recent = new Set(
    (state.stats.scopedRecent || []).filter((app) => app.recent > 0).map((app) => app.id),
  )
  if (mode === 'unknown') {
    return library
      .filter(
        (app) =>
          steamAppKind(app) === 'unknown' &&
          app.minutes === 0 &&
          !(app.recent > 0) &&
          !recent.has(app.id),
      )
      .map((app) => ({
        id: app.id,
        title: app.title,
        score: 0,
        reason: '累计为 0 分钟，尚未确认应用类型。可能是软件，请先核对商店信息。',
      }))
  }
  if (mode === 'return') {
    const key = historyAccount(state)
    const at = Date.parse(state.observedAt)
    if (!key || !Number.isFinite(at)) return []
    const earlier = records
      .filter(
        (record) =>
          record.key === key &&
          record.observedAt &&
          at - Date.parse(record.observedAt) >= 30 * 86400000 &&
          record.games,
      )
      .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0]
    if (!earlier) return []
    const before = new Map(earlier.games.map((item) => [item.id, item.minutes]))
    const days = Math.floor((at - Date.parse(earlier.observedAt)) / 86400000)
    return games
      .filter(
        (g) =>
          g.minutes >= 600 && !(g.recent > 0) && !recent.has(g.id) && before.get(g.id) === g.minutes,
      )
      .map((g) => ({
        id: g.id,
        title: g.title,
        score: g.minutes,
        reason: '累计 ' + hours(g.minutes) + '，与 ' + days + ' 天前快照相比没有新增时长。',
      }))
      .sort((a, b) => b.score - a.score)
  }
  const interests = new Map()
  for (const game of games) {
    if (!(game.minutes > 0)) continue
    for (const genre of genres(game)) interests.set(genre, (interests.get(genre) || 0) + game.minutes)
  }
  return games
    .filter((item) => item.minutes === 0 && !recent.has(item.id) && !(item.recent > 0))
    .map((game) => {
      const best = genres(game)
        .filter((tag) => interests.has(tag))
        .sort((a, b) => interests.get(b) - interests.get(a))[0]
      return {
        id: game.id,
        title: game.title,
        score: interests.get(best) || 0,
        reason: best
          ? '还没启动过。你在「' + best + '」类型中已记录 ' + hours(interests.get(best)) + '。'
          : '已识别为游戏，累计记录为 0 分钟。没有足够的类型记录，按未启动筛选。',
      }
    })
    .sort((a, b) => b.score - a.score)
}

export function openDiscovery(current, other) {
  const dialog = document.getElementById('discoverDialog')
  if (dialog.open) return
  const $ = (name) => dialog.querySelector('#discover' + name)
  const steam = current.platform === 'steam'
  const reports = steam ? [current, other] : [other, current]
  const hidden = (current.skippedIdeas ??= new Set())
  const eligible = reports.every(
    (s) => s?.stats && (s.platform === 'steam' ? s.stats.scopedGames : s.data.complete),
  )
  dialog.innerHTML = `<div class="dialoghead"><h2 id="discoverTitle">${steam ? '今天玩什么' : '下一部看什么'}？</h2><button id="discoverClose" class="border">关闭</button></div>
    <p class="note">${steam ? '默认只从已识别游戏里挑选。也可单独浏览待分类的零时长应用，不计入游戏推荐。' : '从「想看」里挑选，依据已看过的题材和评分。每个题材至少看过 3 部。'} 数据只在本页处理。</p>
    <div class="tools">
    ${steam ? '<select id="discoverMode" aria-label="从哪里推荐"><option value="new">尚未启动的游戏</option><option value="return">回顾老游戏</option><option value="unknown">浏览待分类应用</option></select>' : ''}
    <button class="border" id="discoverMore">换一批</button><button class="border" id="discoverRandom">${steam ? '随机选一款' : '随机选一部'}</button>
    <button id="discoverUndo">恢复排除</button></div>
    <div id="discoverIdeas" aria-live="polite"></div>
    ${steam ? '<button class="border" id="discoverReview" hidden>看看待分类的应用 →</button>' : ''}
    <section class="interest-cross"><h3>游戏和动画里的共同题材</h3>
    <p class="note">由你决定是否合并当前两份报告。按已启动游戏的商店类型与看过动画的标签匹配，部分类型没有对应题材。</p>
    ${reports.map((s, i) => `<label><input type="checkbox" id="discoverSide${i}" ${eligible ? '' : 'disabled'}> ${i ? 'Bangumi' : 'Steam'} · ${s?.stats ? esc(s.data.name) + (s.demo ? '（示例）' : '') : '尚未打开'}</label>`).join('')}
    <div id="discoverCross">${eligible ? '' : '请先打开游戏库和完整动画收藏。'}</div></section>`
  const active = new AbortController()
  let version = 0,
    pool = [],
    offset = 0
  function show(random = false) {
    const available = pool.filter((item) => !hidden.has(item.id))
    if (offset >= available.length) offset = 0
    const visible =
      random && available.length
        ? [available[Math.floor(Math.random() * available.length)]]
        : available.slice(offset, offset + 3)
    $('Undo').disabled = !hidden.size
    $('More').disabled = available.length <= 3
    $('Random').disabled = available.length < 2
    if (steam) {
      $('Review').hidden =
        $('Mode').value !== 'new' || pool.length > 0 || !gameSuggestions(current, 'unknown').length
    }
    const url = steam ? 'https://store.steampowered.com/app/' : 'https://bgm.tv/subject/'
    $('Ideas').innerHTML = visible.length
      ? visible
          .map(
            (item, i) => `
      <article><div><a target="_blank" rel="noreferrer" href="${url}${encodeURIComponent(item.id)}">${esc(item.title)} ↗</a>
        <p class="note">${esc(item.reason)}</p></div>
        <button data-skip="${i}">暂不推荐</button></article>`,
          )
          .join('')
      : '<p class="note">' +
        (pool.length
          ? '候选已全部排除。可点“恢复排除”再选一次。'
          : !steam
            ? '没有匹配的想看作品，或已看过的样本与标签不足。'
            : $('Mode').value === 'unknown'
              ? '当前统计范围内没有零时长的待分类应用。'
              : $('Mode').value === 'return'
                ? '需要至少 30 天前的同账号观测，且游戏累计至少 10 小时、两端时长相同。当前暂无符合条件的游戏。'
                : '没有可确认尚未启动的游戏。可以手动分类后再试。') +
        '</p>'
    $('Ideas').onclick = (e) => {
      const item = visible[e.target.dataset.skip]
      if (item) {
        hidden.add(item.id)
        show()
      }
    }
  }
  async function refresh() {
    const rev = ++version
    offset = 0
    pool = []
    $('Ideas').textContent = '正在整理…'
    $('More').disabled = $('Random').disabled = true
    const mode = $('Mode')?.value
    try {
      const history = mode === 'return' && historyAccount(current) ? await readSnapshots() : []
      if (rev !== version || active.signal.aborted) return
      pool = steam ? gameSuggestions(current, mode, history) : animeSuggestions(current.data.items)
      show()
    } catch {
      if (!active.signal.aborted && rev === version) $('Ideas').textContent = '无法读取本机历史。'
    }
  }
  if (steam) {
    $('Mode').onchange = refresh
    $('Review').onclick = () => {
      $('Mode').value = 'unknown'
      refresh()
      $('Mode').focus()
    }
  }
  $('Undo').onclick = () => {
    hidden.clear()
    offset = 0
    show()
  }
  $('More').onclick = () => {
    offset += 3
    show()
  }
  $('Random').onclick = () => show(true)
  $('Side0').onchange = $('Side1').onchange = () => {
    $('Cross').replaceChildren()
    if (!eligible || !$('Side0').checked || !$('Side1').checked) return
    const x = sharedInterests(...reports)
    const lines = x.overlaps.map(
      (topic) => `<article><b>${esc(topic.name)}</b>
      <div class="interest-counts">
        <span>游戏</span><progress value="${topic.games.length}" max="${x.games}" aria-label="该题材在已启动游戏中的占比"></progress><b>${percent(topic.games.length, x.games)}</b>
        <span>动画</span><progress value="${topic.anime.length}" max="${x.seen}" aria-label="该题材在看过动画中的占比"></progress><b>${percent(topic.anime.length, x.seen)}</b>
      </div>
      <p>游戏 · ${num(topic.games.length)} 款 · ${topic.games
        .slice(0, 2)
        .map((g) => esc(g.title) + '（' + hours(g.minutes) + '）')
        .join('、')}</p>
      <p>动画 · ${num(topic.anime.length)} 部 · ${topic.anime
        .slice(0, 2)
        .map((a) => esc(a.title) + '（' + (a.rate ? a.rate + ' 分' : '未评分') + '）')
        .join('、')}</p>
    </article>`,
    )
    $('Cross').innerHTML =
      `<p class="note">能匹配题材的游戏 ${x.knownGames}/${x.games} 款，动画 ${x.knownAnime}/${x.seen} 部。占比分母分别为已启动的已识别游戏和看过的动画。多标签可重复计入。</p>` +
      (lines.join('') || '<p>暂无共同题材。请检查分类和标签覆盖情况。</p>')
  }
  $('Close').onclick = () => dialog.close()
  dialog.onclose = () => {
    active.abort()
    dialog.replaceChildren()
    dialog.onclose = null
  }
  dialog.showModal()
  refresh()
}
