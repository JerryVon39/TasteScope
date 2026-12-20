const topics = {
  搞笑: ['喜剧'],
  恋爱: ['爱情'],
  恋爱喜剧: [],
  日常: ['日常系'],
  科幻: ['SF'],
  悬疑: [],
  推理: [],
  战斗: [],
  动作: [],
  冒险: [],
  奇幻: ['Fantasy'],
  异世界: [],
  异世界转生: [],
  校园: ['学园'],
  治愈: ['治愈系', '療癒'],
  百合: [],
  后宫: [],
  音乐: [],
  青春: [],
  体育: ['运动'],
  热血: [],
  穿越: [],
  历史: [],
  搞怪: [],
  魔法少女: [],
  机战: ['机器人'],
  恐怖: [],
  美食: ['料理'],
  公路: [],
  家庭: [],
  职场: [],
  赛博朋克: [],
  末世: ['末日'],
  超自然: [],
  偶像: [],
  群像: [],
  友情: [],
  成长: [],
  悬疑惊悚: ['惊悚'],
}
const forms = {
  TV: ['电视动画'],
  剧场版: ['剧场动画', '电影'],
  OVA: [],
  OAD: [],
  WEB: ['ONA', '网络动画'],
  短篇: ['短片'],
  泡面番: [],
}
const sources = {
  漫画改: ['漫改', '漫画改编'],
  轻小说改: ['轻改', '轻小说改编'],
  小说改: [],
  游戏改: ['GAL改'],
  原创: [],
}
const studios = {
  京都动画: ['京阿尼', 'Kyoto Animation'],
  'J.C.STAFF': ['JCSTAFF'],
  'A-1 Pictures': ['A-1Pictures'],
  'SILVER LINK.': ['SILVERLINK.'],
  SHAFT: [],
  动画工房: ['Doga Kobo'],
  CloverWorks: [],
  MADHOUSE: [],
  'WHITE FOX': ['WHITEFOX'],
  'project No.9': ['projectNo.9'],
  Passione: [],
  'feel.': ['Feel.'],
  'Production I.G': ['ProductionIG'],
  MAPPA: [],
  BONES: ['骨头社'],
  ufotable: [],
  'P.A.WORKS': ['PAWORKS'],
  TRIGGER: [],
  'WIT STUDIO': ['WITSTUDIO'],
  Sunrise: ['日升'],
  東映動畫: ['东映动画', 'Toei Animation'],
  満福神社: ['满福神社'],
}

const key = (tag) => tag.normalize('NFKC').trim().toLowerCase().replaceAll(/\s+/g, '')
const taxonomy = new Map()
for (const [category, labels] of Object.entries({ topics, forms, sources, studios })) {
  for (const [label, aliases] of Object.entries(labels)) {
    for (const alias of [label, ...aliases]) taxonomy.set(key(alias), { category, label })
  }
}

export function topicLabels(tags = []) {
  const found = new Set()
  for (const tag of tags) {
    if (typeof tag !== 'string') continue
    const match = taxonomy.get(key(tag))
    if (match?.category === 'topics') found.add(match.label)
  }
  return [...found]
}

const group = (name) => ({ name, count: 0, watched: 0, rated: 0, paired: 0, total: 0, difference: 0 })
const categories = { forms: '作品形式', sources: '改编来源', studios: '制作公司', decades: '首播年代' }
const minimumRatings = 3
const priorWeight = 5
const validScore = (rating) => Number.isFinite(rating) && rating >= 1 && rating <= 10
const number = (value) => value.toFixed(2)
const signed = (value) => (value > 0 ? '+' : '') + number(value) + ' 分'

export const preferenceModes = {
  watched: '看得多',
  rated: '个人评分高',
  relative: '相对平台偏爱',
}

export function analyzeThemes(items) {
  const groups = {
    topics: new Map(),
    forms: new Map(),
    sources: new Map(),
    studios: new Map(),
    decades: new Map(),
  }
  const otherTags = new Set()
  const all = group('当前范围')
  let covered = 0
  for (const item of items) {
    const tags = new Map()
    for (const tag of item.tags || []) {
      if (typeof tag !== 'string' || !tag.trim()) continue
      const known = taxonomy.get(key(tag))
      if (known) tags.set(known.label, known.category)
      else if (!/^\d{4}(?:年\d{1,2}月(?:番)?)?$/.test(tag.trim())) otherTags.add(key(tag))
    }
    if (/^\d{4}$/.test(item.year)) tags.set(Math.floor(Number(item.year) / 10) * 10 + ' 年代', 'decades')
    if ([...tags.values()].includes('topics')) covered++
    const rated = validScore(item.rate)
    const paired = rated && validScore(item.score)
    const watched = item.type === 2
    const entries = [all]
    for (const [label, category] of tags) {
      if (!groups[category].has(label)) groups[category].set(label, group(label))
      entries.push(groups[category].get(label))
    }
    for (const entry of entries) {
      entry.count++
      if (watched) entry.watched++
      if (rated) {
        entry.rated++
        entry.total += item.rate
      }
      if (paired) {
        entry.paired++
        entry.difference += item.rate - item.score
      }
    }
  }

  const priorRating = all.rated ? all.total / all.rated : 0
  const priorDelta = all.paired ? all.difference / all.paired : 0
  const themes = [...groups.topics.values()].map((entry) => ({
    ...entry,
    average: entry.rated ? entry.total / entry.rated : null,
    delta: entry.paired ? entry.difference / entry.paired : null,
    adjusted: (entry.total + priorWeight * priorRating) / (entry.rated + priorWeight),
    adjustedDelta: (entry.difference + priorWeight * priorDelta) / (entry.paired + priorWeight),
  }))
  const sort = (filter, metric, count) =>
    themes
      .filter(filter)
      .sort(
        (a, b) => b[metric] - a[metric] || b[count] - a[count] || a.name.localeCompare(b.name, 'zh-CN'),
      )
  return {
    count: items.length,
    covered,
    topics: [...themes].sort((a, b) => b.count - a.count),
    unclassified: otherTags.size,
    groups: Object.entries(categories).map(([name, label]) => ({
      label,
      items: [...groups[name].values()].sort((a, b) => b.count - a.count).slice(0, 6),
    })),
    watched: sort((entry) => entry.watched > 0, 'watched', 'count'),
    rated: sort((entry) => entry.rated >= minimumRatings, 'adjusted', 'rated'),
    relative: sort((entry) => entry.paired >= minimumRatings, 'adjustedDelta', 'paired'),
  }
}

export function preferenceRows(profile, mode) {
  return (profile[mode] || []).slice(0, 12).map((entry) => {
    if (mode === 'watched')
      return [entry.name, `${entry.watched} 部看过`, `当前范围共有 ${entry.count} 部带此题材标签。`]
    const relative = mode === 'relative'
    const count = relative ? entry.paired : entry.rated
    const hint = count < 5 ? ' · 样本偏少' : ''
    return [
      entry.name,
      relative ? signed(entry.delta) : number(entry.average) + ' 分',
      `${count} 部${relative ? '双方都有分' : '已评'}${hint} · 排序值 ${relative ? signed(entry.adjustedDelta) : number(entry.adjusted) + ' 分'}`,
    ]
  })
}

export function preferenceNote(mode) {
  if (mode === 'watched') return '只计当前范围中标为「看过」的作品。同义标签在同一作品内只计一次。'
  const statistic = mode === 'relative' ? '排名依据配对分差，个人减平台。' : '排名依据个人评分。'
  return `${statistic} 至少 ${minimumRatings} 部样本才上榜，以当前范围均值作为 ${priorWeight} 部的权重做平滑。图中保留原始均值与样本数。`
}
