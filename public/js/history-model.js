import { steamAppKind } from './stats.js'

export const HISTORY_FORMAT = 'tastescope-history'
export const HISTORY_BYTES = 16 * 1024 * 1024
export const HISTORY_LIMIT = 120
const VERSION = 1
const ENTRY_LIMIT = 50000
const encoder = new TextEncoder()

function validDate(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    return false
  const day = value.slice(0, 10)
  const midnight = new Date(day + 'T00:00:00Z')
  return Number.isFinite(midnight.getTime()) && midnight.toISOString().startsWith(day + 'T')
}

function invalid() {
  throw Error('历史快照的字段或版本不受支持。')
}

function timestamp(value) {
  if (value == null) return null
  if (!validDate(value)) return invalid()
  return new Date(value).toISOString()
}

function title(value, limit = 1024) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) return invalid()
  return value
}

function minutes(value) {
  if (value == null) return null
  if (!Number.isSafeInteger(value) || value < 0) return invalid()
  return value
}

function score(value, personal) {
  if (!Number.isFinite(value) || value < 0 || value > 10 || (personal && !Number.isInteger(value)))
    return invalid()
  return value
}

function cleanList(list, normalize) {
  if (list === null) return null
  if (!Array.isArray(list) || list.length > ENTRY_LIMIT) return invalid()
  const seen = new Set()
  return list.map((entry) => {
    const row = normalize(entry)
    if (seen.has(row.id)) return invalid()
    seen.add(row.id)
    return row
  })
}

function game(row) {
  if (!Number.isSafeInteger(row?.id) || row.id < 1 || row.id > 4294967295) return invalid()
  if (row.kind !== undefined && !['game', 'software', 'unknown'].includes(row.kind)) return invalid()
  return {
    id: row.id,
    title: title(row.title),
    minutes: minutes(row.minutes),
    recent: minutes(row.recent),
    ...(row.kind === undefined ? {} : { kind: row.kind }),
  }
}

function animation(row) {
  if (
    typeof row?.id !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(row.id) ||
    !Number.isInteger(row.type) ||
    row.type < 1 ||
    row.type > 5
  )
    return invalid()
  if (
    row.releaseYear !== null &&
    (typeof row.releaseYear !== 'string' || !/^\d{4}$/.test(row.releaseYear))
  )
    return invalid()
  return {
    id: row.id,
    title: title(row.title),
    type: row.type,
    rate: score(row.rate, true),
    score: score(row.score, false),
    releaseYear: row.releaseYear,
    collectionUpdatedAt: timestamp(row.collectionUpdatedAt),
  }
}

function accountKey(platform, account) {
  if (typeof account !== 'string') return null
  if (platform === 'steam' && /^[0-9]{17}$/.test(account)) return platform + ':' + account
  if (platform === 'bangumi' && /^[1-9][0-9]{0,15}$/.test(account)) return platform + ':' + account
  return null
}

export function historyAccount(state) {
  return !state || state.demo || state.data.imported ? null : accountKey(state.platform, state.data.id)
}

export function canCapture(state) {
  return (
    Boolean(historyAccount(state)) &&
    (state.platform === 'steam'
      ? Array.isArray(state.stats.scopedGames) || Array.isArray(state.stats.scopedRecent)
      : state.data.complete === true && state.data.items.length === state.data.total)
  )
}

function normalizeSnapshot(input) {
  if (
    input?.version !== VERSION ||
    typeof input.id !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.id)
  )
    return invalid()
  const key = accountKey(input.platform, input.account)
  const recordedAt = timestamp(input.recordedAt)
  const observedAt = timestamp(input.observedAt)
  if (!key || !recordedAt || typeof input.partial !== 'boolean') return invalid()
  const common = {
    id: input.id.toLowerCase(),
    version: VERSION,
    key,
    platform: input.platform,
    account: input.account,
    name: title(input.name, 256),
    recordedAt,
    ...(observedAt ? { observedAt } : {}),
    partial: input.partial,
  }
  if (input.platform === 'steam') {
    if (!['all', 'games', 'custom'].includes(input.scope)) return invalid()
    const games = cleanList(input.games, game)
    const recent = cleanList(input.recent, game)
    if (!games && !recent) return invalid()
    // 仅游戏模式不保存范围外的作品，只记下被隐藏的待分类数量。
    const unclassified = input.unclassified
    const incompleteRecent = input.incompleteRecentClassification
    if (incompleteRecent !== undefined &&
      (input.scope !== 'games' || !recent || typeof incompleteRecent !== 'boolean'))
      return invalid()
    if (
      unclassified !== undefined &&
      (input.scope !== 'games' ||
        !games ||
        !Number.isSafeInteger(unclassified) ||
        unclassified < 0 ||
        unclassified > ENTRY_LIMIT)
    )
      return invalid()
    const excluded = input.excluded
    if (
      excluded !== undefined &&
      (input.scope !== 'custom' ||
        !Array.isArray(excluded) ||
        excluded.length > ENTRY_LIMIT ||
        excluded.some((id) => !Number.isSafeInteger(id) || id < 1 || id > 4294967295) ||
        new Set(excluded).size !== excluded.length)
    )
      return invalid()
    return {
      ...common,
      scope: input.scope,
      games,
      recent,
      ...(unclassified === undefined ? {} : { unclassified }),
      ...(incompleteRecent === undefined ? {} : { incompleteRecentClassification: incompleteRecent }),
      ...(excluded === undefined ? {} : { excluded: [...excluded].sort((a, b) => a - b) }),
    }
  }
  if (
    !Array.isArray(input.items) ||
    !Number.isInteger(input.scope) ||
    input.scope < 0 ||
    input.scope > 5
  )
    return invalid()
  return { ...common, scope: input.scope, items: cleanList(input.items, animation) }
}

export function captureHistory(state, id = crypto.randomUUID(), date = new Date()) {
  if (!canCapture(state)) throw Error('请先生成带有账号的调查报告，再保存快照。')
  const common = {
    id,
    version: VERSION,
    platform: state.platform,
    account: state.data.id,
    name: state.data.name,
    recordedAt: date.toISOString(),
    observedAt: state.observedAt,
    partial: !state.data.complete,
  }
  if (state.platform === 'steam') {
    return normalizeSnapshot({
      ...common,
      scope: state.steamScope,
      games: state.stats.scopedGames?.map((app) => ({ ...app, kind: steamAppKind(app) })) ?? null,
      recent: state.stats.scopedRecent,
      unclassified:
        state.steamScope === 'games' && state.stats.scopedGames ? state.stats.unclassified : undefined,
      incompleteRecentClassification:
        state.steamScope === 'games' && state.stats.scopedRecent
          ? state.stats.incompleteRecentClassification
          : undefined,
      excluded: state.steamScope === 'custom' ? [...(state.excludedApps || [])] : undefined,
    })
  }
  return normalizeSnapshot({
    ...common,
    scope: state.scope,
    items: state.data.items.map((item) => ({
      ...item,
      id: String(item.id),
      releaseYear: /^\d{4}$/.test(item.year) ? item.year : null,
      collectionUpdatedAt: validDate(item.collectionUpdatedAt) ? item.collectionUpdatedAt : null,
    })),
  })
}

export function historyArchive(snapshots) {
  return JSON.stringify({ format: HISTORY_FORMAT, version: VERSION, snapshots })
}

export function historySize(snapshots) {
  return encoder.encode(historyArchive(snapshots)).byteLength
}

export function parseHistoryArchive(content) {
  if (encoder.encode(content).byteLength > HISTORY_BYTES) throw Error('快照文件超过 16 MiB。')
  let payload
  try {
    payload = JSON.parse(content.replace(/^\uFEFF/, ''))
  } catch {
    throw Error('无法读取历史快照 JSON。')
  }
  if (
    payload?.format !== HISTORY_FORMAT ||
    payload.version !== VERSION ||
    !Array.isArray(payload.snapshots) ||
    payload.snapshots.length > HISTORY_LIMIT
  )
    return invalid()
  const snapshots = payload.snapshots.map(normalizeSnapshot)
  if (new Set(snapshots.map((entry) => entry.id)).size !== snapshots.length)
    throw Error('文件包含重复的快照编号。')
  return snapshots
}
