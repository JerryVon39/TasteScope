import { badgeHighlights } from './achievements.js'
import { hours, num, percent, states } from './stats.js'

const minutesVisible = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
const rated = (value) => Number.isFinite(value) && value >= 1 && value <= 10

function numericQuestion(toGuess, value, format, evidence, maximum = Infinity) {
  const answer = format(value)
  const candidates =
    value === 0
      ? [1, 3, 7]
      : [
          Math.floor(value * 0.55),
          Math.floor(value * 0.82),
          Math.ceil(value * 1.32),
          Math.ceil(value * 1.8),
        ]
  candidates.push(value - 1, value + 1)
  if (Number.isFinite(maximum)) candidates.push(maximum)
  const wrong = [...new Set(candidates.filter((n) => n >= 0 && n <= maximum).map(format))]
    .filter((label) => label !== answer)
    .slice(0, 3)
  if (wrong.length < 2) return null
  const position = Math.trunc(value) % (wrong.length + 1)
  const options = [...wrong]
  options.splice(position, 0, answer)
  return { prompt: toGuess, options, answer: position, evidence }
}

function titleQuestion(prompt, work, alternatives, evidence, offset) {
  const options = [...new Set(alternatives.map((item) => item.title))]
    .filter((name) => name && name !== work.title)
    .slice(0, 3)
  if (options.length < 2) return null
  const answer = offset % (options.length + 1)
  options.splice(answer, 0, work.title)
  return { prompt, options, answer, evidence }
}

function steamChapters(state) {
  const games = state.stats.scopedGames
  const visible = (games || []).filter((app) => minutesVisible(app.minutes))
  const played = visible.filter((app) => app.minutes > 0).sort((a, b) => b.minutes - a.minutes)
  const total = played.reduce((sum, app) => sum + app.minutes, 0)
  const chapters = []
  if (visible.length) {
    chapters.push({
      key: 'started',
      label: '探索足迹',
      title: '先猜猜，你启动过多少款应用？',
      value: `${num(played.length)} 款`,
      note: `当前范围有 ${num(visible.length)} 款时长可见的应用。记录时长大于零的算作启动过。`,
      bars: [
        {
          label: '启动率',
          ratio: played.length / visible.length,
          value: percent(played.length, visible.length),
        },
      ],
      quiz: numericQuestion(
        '哪一个是当前范围内的启动数？',
        played.length,
        (value) => `${num(value)} 款`,
        `按 Steam 记录时长大于零计算，分母为 ${num(visible.length)} 款时长可见的应用。`,
        visible.length,
      ),
    })
  }
  if (total > 0) {
    const days = num(total / 1440)
    chapters.push({
      key: 'time',
      label: '时间账本',
      title: '把累计时长换成天',
      value: `${days} 天`,
      note: `以 24 小时换算为 1 天，仅累计当前范围内的可见时长。应用同时运行时可能重复计时。`,
      quiz: numericQuestion(
        '猜猜累计记录了多少时长？',
        total,
        hours,
        `${hours(total)} 来自当前范围的可见累计时长，约合 ${days} 天。`,
      ),
    })
    const leader = played[0]
    const tied = played.filter((app) => app.minutes === leader.minutes)
    const evidence = `《${leader.title}》累计记录 ${hours(leader.minutes)}，占当前可见累计时长的 ${percent(leader.minutes, total)}。`
    chapters.push({
      key: 'favorite-game',
      label: '核心应用',
      title: tied.length > 1 ? '累计时长并列榜首' : '哪款应用占据了最多时间？',
      value: tied.length > 1 ? `${num(tied.length)} 款并列` : leader.title,
      note:
        tied.length > 1
          ? tied
              .slice(0, 4)
              .map((app) => app.title)
              .join('、') + `均记录 ${hours(leader.minutes)}。`
          : evidence,
      bars: [
        {
          label: '榜首单款的时长占比',
          ratio: leader.minutes / total,
          value: percent(leader.minutes, total),
        },
      ],
      quiz:
        tied.length === 1
          ? titleQuestion(
              '哪款应用的累计记录时长最高？',
              leader,
              played.slice(1, 10),
              evidence,
              played.length,
            )
          : null,
    })
  }

  const recent = (state.stats.scopedRecent || [])
    .filter((app) => minutesVisible(app.recent) && app.recent > 0)
    .sort((a, b) => b.recent - a.recent)
  if (recent.length) {
    const minutes = recent.reduce((sum, app) => sum + app.recent, 0)
    const old = new Map(played.map((app) => [app.id, app]))
    chapters.push({
      key: 'recent',
      label: '近两周',
      title: '最近的时间都去了哪里？',
      value: hours(minutes),
      note: `${num(recent.length)} 款应用有正时长记录。条形图按近两周可见时长计算。`,
      bars: recent.slice(0, 3).map((app) => ({
        label: app.title,
        ratio: app.recent / minutes,
        value: hours(app.recent),
        detail: old.has(app.id) ? `累计 ${hours(old.get(app.id).minutes)}` : '',
      })),
    })
  }
  const typeSection = state.stats.sections.find((section) => section.title === '类型偏好')
  if (typeSection?.rows.length)
    chapters.push({
      key: 'types',
      label: '偏好',
      title: '最常出现的类型标签',
      value: typeSection.rows[0].cells[0],
      note: typeSection.note,
      facts: typeSection.rows.slice(0, 3).map(({ cells }) => [cells[0], cells[1]]),
    })
  return chapters
}

function bangumiChapters(state) {
  const items = state.stats.scopedItems || []
  const personal = items.filter((item) => rated(item.rate))
  const perfect = personal.filter((item) => item.rate === 10)
  const chapters = []
  if (items.length) {
    chapters.push({
      key: 'ratings',
      label: '评分足迹',
      title: '这些作品里，有多少部留下了评分？',
      value: `${num(personal.length)} / ${num(items.length)} 部`,
      note: `范围「${states[state.scope]}」。评分覆盖率按当前报告实际读取的作品计算。`,
      bars: [
        {
          label: '评分覆盖率',
          ratio: personal.length / items.length,
          value: percent(personal.length, items.length),
        },
      ],
    })
  }
  if (personal.length) {
    const percentage = percent(perfect.length, personal.length)
    const evidence = `在「${states[state.scope]}」已评的 ${num(personal.length)} 部作品中，${num(perfect.length)} 部给过 10 分。`
    const favorite = perfect[0]
    const titleQuiz = favorite
      ? titleQuestion(
          '哪一部获得了你的 10 分？',
          favorite,
          personal.filter((item) => item.rate < 10).slice(0, 10),
          `你给《${favorite.title}》打了 10 分。${evidence}`,
          perfect.length,
        )
      : null
    chapters.push({
      key: 'perfect',
      label: '满分作品',
      title: '哪些作品拿到了满分？',
      value: `${num(perfect.length)} 部`,
      note: `${evidence} 满分占 ${percentage}。`,
      facts: perfect.slice(0, 4).map((item) => [item.title, '个人 10 分']),
      quiz:
        titleQuiz ||
        numericQuestion(
          '猜猜你给过几个满分？',
          perfect.length,
          (value) => `${num(value)} 部`,
          evidence,
          personal.length,
        ),
    })
  }
  const paired = personal
    .filter((item) => rated(item.score))
    .map((item) => ({ ...item, distance: Math.round(Math.abs(item.rate - item.score) * 100) }))
    .sort((a, b) => b.distance - a.distance)
  const largest = paired[0]
  if (largest && largest.distance > 0) {
    const tied = paired.filter((item) => item.distance === largest.distance)
    const evidence = `《${largest.title}》个人 ${num(largest.rate)} 分、平台 ${num(largest.score)} 分，相差 ${(largest.distance / 100).toFixed(2)} 分。仅比较双方都有分的 ${num(paired.length)} 部作品。`
    chapters.push({
      key: 'disagreement',
      label: '评分分歧',
      title: '和平台评分差得最远的一次',
      value: tied.length === 1 ? largest.title : `${num(tied.length)} 部并列`,
      note: evidence,
      facts: tied
        .slice(0, 4)
        .map((item) => [item.title, `个人 ${num(item.rate)} · 平台 ${num(item.score)}`]),
      quiz:
        tied.length === 1
          ? titleQuestion(
              '哪部作品的绝对分差最大？',
              largest,
              paired.filter((item) => item.distance < largest.distance).slice(0, 10),
              evidence,
              paired.length,
            )
          : null,
    })
  }
  const profile = state.stats.themes
  if (profile?.watched.length || profile?.rated.length || profile?.relative.length) {
    const facts = []
    const watched = profile.watched[0],
      personal = profile.rated[0],
      relative = profile.relative[0]
    if (watched) facts.push([watched.name, `看过 ${num(watched.watched)} 部`])
    if (personal)
      facts.push([personal.name, `均分 ${personal.average.toFixed(2)} · ${personal.rated} 部已评分`])
    if (relative)
      facts.push([relative.name, `平均分差 ${relative.delta.toFixed(2)} · ${relative.paired} 部可比`])
    chapters.push({
      key: 'themes',
      label: '题材偏好',
      title: '常看、高分与相对平台偏爱',
      note: '三种口径各取第一项。评分排名采用详细报告中的样本门槛和平滑规则。',
      facts,
    })
  }
  return chapters
}

export function buildRecap(state) {
  const platform = state.platform === 'steam' ? 'Steam' : 'Bangumi'
  const did = state.platform === 'steam' ? steamChapters(state) : bangumiChapters(state)
  const achievements = badgeHighlights(state)
  const hasTitle = state.achievements?.title
  const chapters = [
    {
      key: 'profile',
      label: '开始',
      title: `${state.data.name}的 ${platform} 回顾`,
      note: state.caption,
      facts: state.stats.metrics
        .filter(([, value]) => value !== '—')
        .map(([label, value]) => [label, value]),
    },
    ...did,
  ]
  if (hasTitle || achievements.length)
    chapters.push({
      key: 'badges',
      label: '成就',
      title: '这一份报告的趣味成就',
      value: hasTitle,
      note: '称号按当前报告计算。可在详细报告调整随报告导出的代表徽章。',
      facts: achievements.map((badge) => [badge.name, badge.format(badge.value)]),
    })
  chapters.push({
    key: 'share',
    label: '完成',
    title: '回顾结束',
    note: '可以返回详细报告继续探索，也可以打开报告导出预览。',
    export: true,
  })
  return chapters
}
