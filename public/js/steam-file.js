// Steam 文件仅保留分析所需的字段。不要展开原始对象或复制认证信息。
const FORMAT = 'tastescope-steam'
const MAX_BYTES = 20 * 1024 * 1024
const MAX_GAMES = 50000
const invalid = (message) => {
  throw new Error(message)
}
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
function minutes(value) {
  if (value == null) return null
  if (!Number.isSafeInteger(value) || value < 0 || value > 2147483647)
    invalid('游玩时间应为非负整数分钟或 null。')
  return value
}
function cleanGames(list, raw = false) {
  if (list === null) return null
  if (!Array.isArray(list) || list.length > MAX_GAMES) invalid('游戏列表格式错误或超过 50,000 条。')
  const seen = new Set()
  return list.map((game) => {
    if (!record(game)) invalid('游戏记录格式不正确。')
    const id = raw ? game.appid : game.id
    if (!Number.isSafeInteger(id) || id < 1 || id > 4294967295) invalid('游戏编号无效。')
    if (seen.has(id)) invalid('文件内包含重复游戏，无法可靠统计。')
    seen.add(id)
    const title = raw ? game.name : game.title
    if (title != null && (typeof title !== 'string' || title.length > 1024))
      invalid('游戏名称格式错误。')
    const entry = {
      id,
      title: title?.trim() || `App ${id}`,
      minutes: minutes(raw ? game.playtime_forever : game.minutes),
      recent: minutes(raw ? game.playtime_2weeks : game.recent),
    }
    if (!raw && game.genres != null) {
      if (
        !Array.isArray(game.genres) ||
        game.genres.length > 50 ||
        game.genres.some((v) => typeof v !== 'string' || v.length > 128)
      )
        invalid('游戏类型格式错误。')
      entry.genres = [...new Set(game.genres.map((v) => v.trim()).filter(Boolean))]
    }
    if (!raw && typeof game.appType === 'string' && /^[a-z_]{1,24}$/.test(game.appType))
      entry.appType = game.appType
    if (!raw && ['game', 'software'].includes(game.manualKind)) entry.manualKind = game.manualKind
    if (!raw && typeof game.cover === 'string' && game.cover.length <= 512) entry.cover = game.cover
    return entry
  })
}
function checkSize(size) {
  if (!size) invalid('文件为空，请重新选择。')
  if (size > MAX_BYTES) invalid('JSON 文件超过 20 MiB，请缩小文件。')
}
export function snapshotJSON(data, { demo = false } = {}) {
  const file = {
    format: FORMAT,
    version: 1,
    demo,
    exportedAt: new Date().toISOString(),
    ...(data.libraryScope ? { libraryScope: data.libraryScope } : {}),
    ...(data.incompleteClassification === true ? { incompleteClassification: true } : {}),
    ...(data.incompleteRecentClassification === true ? { incompleteRecentClassification: true } : {}),
    games: cleanGames(data.games),
    recent: cleanGames(data.recent),
  }
  const json = JSON.stringify(file)
  checkSize(new TextEncoder().encode(json).length)
  return json
}
export function parseSteamJSON(content) {
  let doc
  try {
    doc = JSON.parse(content.replace(/^\uFEFF/, ''))
  } catch {
    invalid('无法解析 JSON，请使用 UTF-8 编码的 Steam 数据文件。')
  }
  if (!record(doc)) invalid('请选择 TasteScope 或 Steam 游戏库 JSON。')
  const raw = doc.format === undefined && record(doc.response)
  let games,
    recent,
    name = '我的游戏库',
    id = '',
    demo = false
  if (raw) {
    const counts = ['game_count', 'total_count'].filter((key) => Object.hasOwn(doc.response, key))
    const empty = counts.length && counts.every((key) => doc.response[key] === 0)
    games = cleanGames(doc.response.games ?? (empty ? [] : undefined), true)
    if (!games || counts.some((key) => doc.response[key] !== games.length))
      invalid('游戏库记录数与总数不符。')
    recent = null
  } else {
    if (doc.format !== FORMAT || doc.version !== 1)
      invalid('文件格式不支持。请使用本地版导出的 Steam JSON，不能导入 HTML 报告。')
    games = cleanGames(doc.games)
    recent = cleanGames(doc.recent)
    if (games === null && recent === null) invalid('文件中没有可分析的游戏数据。')
    if (doc.name != null && (typeof doc.name !== 'string' || doc.name.length > 128))
      invalid('账号名称格式错误。')
    if (doc.id != null && (typeof doc.id !== 'string' || !/^[0-9]{17}$/.test(doc.id)))
      invalid('SteamID64 应为 17 位数字字符串。')
    name = doc.name?.trim() || name
    id = doc.id || ''
    demo = doc.demo === true
  }
  const warnings = []
  if (games === null) warnings.push('文件未包含游戏库。')
  else if (games.some((g) => g.minutes == null)) warnings.push('部分游戏没有时长，统计仅包含已知时长。')
  if (!recent) warnings.push('文件未包含独立的近两周记录，近期时长不可用。')
  else if (recent.some((g) => g.recent == null)) warnings.push('部分近期记录缺少时长。')
  return {
    id,
    name: demo ? '示例游戏库' : name,
    demo,
    games,
    recent,
    warnings,
    complete: warnings.length === 0,
    imported: true,
    libraryScope: raw || doc.libraryScope === 'all' ? 'all' : 'unknown',
    incompleteClassification: !raw && doc.incompleteClassification === true,
    incompleteRecentClassification: !raw && doc.incompleteRecentClassification === true,
    source: 'Steam JSON · 本地导入',
  }
}
export async function readSteamFile(files, signal) {
  if (files.length !== 1) invalid('每次请选择一个 JSON 文件。')
  const file = files[0]
  if (!/\.json$/i.test(file.name)) invalid('仅支持 .json 文件。')
  checkSize(file.size)
  const content = await file.text()
  signal.throwIfAborted()
  return parseSteamJSON(content)
}
