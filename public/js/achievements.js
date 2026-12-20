import { hours, num, percent, steamAppKind } from './stats.js'

export const medalNames = ['未解锁', '铜', '银', '金']
const score = (value) => Number.isFinite(value) && value >= 1 && value <= 10
const quantity = (unit) => (value) => num(value) + ' ' + unit
const percentage = (value) => percent(value, 1)
const points = (value) => value.toFixed(2) + ' 分'

function badge(id, name, motif, value, levels, format, note, eligible = true) {
  const tier =
    value == null || !eligible ? 0 : levels.filter((threshold) => value + 1e-9 >= threshold).length
  return { id, name, motif, value, levels, format, note, tier, blocked: value != null && !eligible }
}

function steamBadges(stats) {
  const owned = stats.scopedGames
  const games = (owned || []).filter((app) => steamAppKind(app) === 'game')
  const visible = games.filter((app) => Number.isFinite(app.minutes))
  const played = visible.filter((app) => app.minutes > 0)
  const minutes = played.reduce((sum, app) => sum + app.minutes, 0)
  const first = played[0]
  const recent = stats.scopedRecent
  const active = (recent || []).filter((app) => steamAppKind(app) === 'game' && app.recent > 0)
  const classified = !stats.incompleteClassification && stats.unclassified === 0
  return [
    badge(
      'veteran',
      '千时老兵',
      'hourglass',
      visible.length ? first?.minutes || 0 : null,
      [6000, 30000, 60000],
      hours,
      first ? `单款时长最高的是《${first.title}》。` : '取可见累计时长最长的已识别游戏。',
    ),
    badge(
      'marathon',
      '万时玩家',
      'orbit',
      visible.length ? minutes : null,
      [60000, 300000, 600000],
      hours,
      `累计 ${visible.length} 款已识别游戏的可见时长，应用同时运行时可能重复计时。`,
    ),
    badge(
      'collector',
      '游戏收藏家',
      'library',
      owned ? games.length : null,
      [10, 20, 30],
      quantity('款'),
      `当前范围内有 ${games.length} 款已识别游戏，待分类应用和软件不计入。`,
    ),
    badge(
      'favorites',
      '本命不止一个',
      'duo',
      visible.length ? played.filter((app) => app.minutes >= 60000).length : null,
      [2, 3, 5],
      quantity('款'),
      '按单款达到 1,000 小时的已识别游戏数计算。',
    ),
    badge(
      'explorer',
      '游戏探索者',
      'compass',
      classified && visible.length >= 10 ? played.length / visible.length : null,
      [0.5, 0.7, 0.9],
      percentage,
      classified
        ? `已启动 ${played.length} / ${visible.length} 款时长可见的游戏。至少需要 10 款可计算。`
        : '需要完整的应用分类。仅补全已启动应用会高估启动率，暂不评定。',
    ),
    badge(
      'focused',
      '专注玩家',
      'target',
      played.length >= 20
        ? played.slice(0, 10).reduce((sum, app) => sum + app.minutes, 0) / minutes
        : null,
      [0.5, 0.65, 0.8],
      percentage,
      '统计前 10 款占已启动游戏累计时长的比例，至少需要 20 款。',
    ),
    badge(
      'recent',
      '近期活跃',
      'pulse',
      recent ? active.length : null,
      [3, 5, 10],
      quantity('款'),
      '按近两周有正时长记录的已识别游戏数计算。',
    ),
  ]
}

function bangumiBadges(stats) {
  const items = stats.scopedItems || []
  const watched = items.filter((item) => item.type === 2)
  const rated = items.filter((item) => score(item.rate))
  const paired = rated.filter((item) => score(item.score))
  const full = rated.filter((item) => item.rate === 10).length
  const scarce = rated.length > 0 && full / rated.length <= 0.03
  const withPopularity = rated.filter(
    (item) => Number.isSafeInteger(item.collectionTotal) && item.collectionTotal > 0,
  )
  const reference = withPopularity.length >= 20 && withPopularity.length * 2 >= rated.length
  const ordered = reference
    ? withPopularity.map((item) => item.collectionTotal).sort((a, b) => a - b)
    : []
  const lowest = reference ? ordered[Math.ceil(ordered.length / 4) - 1] : null
  const varied = reference && ordered.at(-1) > lowest
  const discoveries = varied
    ? withPopularity.filter((item) => item.rate >= 8 && item.collectionTotal <= lowest).length
    : null
  return [
    badge(
      'viewer',
      '动画阅历',
      'screen',
      watched.length,
      [100, 500, 1000],
      quantity('部'),
      '按当前范围内标为「看过」的作品数计算。',
    ),
    badge(
      'reviewer',
      '评分记录者',
      'pen',
      rated.length,
      [20, 50, 100],
      quantity('部'),
      `当前范围有 ${items.length} 部作品，评分覆盖率 ${percent(rated.length, items.length)}。`,
    ),
    badge(
      'gatekeeper',
      '满分守门员',
      'star',
      rated.length || null,
      [50, 100, 200],
      quantity('部'),
      `满分 ${full} / ${rated.length} 部。满分占比需在 3% 以内，再按已评部数升级。`,
      scarce,
    ),
    badge(
      'independent',
      '自成一派',
      'split',
      paired.length >= 10
        ? paired.reduce((sum, item) => sum + Math.abs(item.rate - item.score), 0) / paired.length
        : null,
      [0.8, 1.1, 1.5],
      points,
      `取个人评分与平台评分的平均绝对差，至少需要 10 部可比作品。当前 ${paired.length} 部。`,
    ),
    badge(
      'discovery',
      '冷门发掘者',
      'gem',
      discoveries,
      [2, 5, 10],
      quantity('部'),
      varied
        ? `在 ${withPopularity.length} 部有收藏人数的已评作品里，找出热度处于低四分位且个人给 8 分以上的作品。热度上限为 ${num(lowest)} 人收藏。`
        : '需至少 20 部且过半的已评作品有可区分的收藏人数，才比较其中的相对热度。',
    ),
  ]
}

export function analyzeBadges(state) {
  const badges = state.platform === 'steam' ? steamBadges(state.stats) : bangumiBadges(state.stats)
  const earned = badges.filter((badge) => badge.tier > 0).sort((a, b) => b.tier - a.tier)
  const lead = earned[0]
  const titles = {
    veteran: ['长期投入派', '深度玩家', '千时老兵'],
    marathon: ['长时玩家', '长期陪伴派', '万时玩家'],
    collector: ['游戏库探索者', '游戏收藏家', '游戏收藏家'],
    favorites: ['双本命玩家', '多线投入派', '本命不止一个'],
    explorer: ['游戏探索者', '高启动率玩家', '广泛探索派'],
    focused: ['专注玩家', '核心作品派', '核心作品派'],
    recent: ['近期活跃玩家', '近期活跃玩家', '近期活跃玩家'],
    viewer: ['百部动画观众', '五百部动画观众', '千部动画观众'],
    reviewer: ['评分记录者', '评分记录者', '百部评分记录者'],
    gatekeeper: ['满分守门员', '满分守门员', '满分守门员'],
    independent: ['自成一派', '自成一派', '自成一派'],
    discovery: ['冷门发掘者', '冷门发掘者', '冷门发掘者'],
  }
  return {
    badges,
    earned,
    title: lead ? titles[lead.id][lead.tier - 1] : null,
    titleBadge: lead?.name,
  }
}

export function badgeHighlights(state) {
  const earned = state.achievements?.earned || []
  if (state.featuredBadges === undefined) return earned.slice(0, 3)
  return state.featuredBadges
    .map((id) => earned.find((badge) => badge.id === id))
    .filter(Boolean)
    .slice(0, 3)
}
