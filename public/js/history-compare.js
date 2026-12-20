export const historyPeriods = { week: '周报', month: '月报', year: '年报' }
export const historyTime = (snapshot) => snapshot.observedAt ?? snapshot.recordedAt

export function localDay(date) {
  const parts = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
  return parts.map((part, i) => String(part).padStart(i ? 2 : 4, '0')).join('-')
}

export function historyPeriod(records, key, mode, anchor) {
  if (!Object.hasOwn(historyPeriods, mode) || !/^\d{4}-\d{2}-\d{2}$/.test(anchor)) return null
  const startDay = new Date(anchor + 'T00:00:00Z')
  if (!Number.isFinite(startDay.getTime()) || !startDay.toISOString().startsWith(anchor + 'T'))
    return null

  // Do calendar arithmetic before resolving each endpoint in the browser's time zone.
  // Some zones skip midnight, so moving an already resolved date can retain a shifted hour.
  if (mode === 'week') startDay.setUTCDate(startDay.getUTCDate() - ((startDay.getUTCDay() + 6) % 7))
  if (mode === 'month') startDay.setUTCDate(1)
  if (mode === 'year') startDay.setUTCMonth(0, 1)
  const endDay = new Date(startDay)
  if (mode === 'week') endDay.setUTCDate(startDay.getUTCDate() + 7)
  if (mode === 'month') endDay.setUTCMonth(startDay.getUTCMonth() + 1)
  if (mode === 'year') endDay.setUTCFullYear(startDay.getUTCFullYear() + 1)
  const start = new Date(startDay.toISOString().slice(0, -1))
  const end = new Date(endDay.toISOString().slice(0, -1))

  const snapshots = records
    .filter((record) => {
      const time = Date.parse(historyTime(record))
      return record.key === key && time >= start.getTime() && time < end.getTime()
    })
    .sort(
      (a, b) => historyTime(a).localeCompare(historyTime(b)) || a.recordedAt.localeCompare(b.recordedAt),
    )
  const first = snapshots[0]
  const last = snapshots.at(-1)
  return { start, end, count: snapshots.length, first, last }
}

function knownGames(record) {
  if (!record.games) return null
  if (record.scope === 'games') return record.games.length
  if (record.games.some((item) => item.kind === undefined)) return null
  return record.games.filter((item) => item.kind === 'game').length
}

function fullyClassified(record) {
  if (!record.games) return false
  if (record.scope === 'games' && record.unclassified !== 0) return false
  return record.games.every((item) => item.kind === 'game' || item.kind === 'software')
}

function compareSteam(before, after) {
  const checks = before.excluded
  const sameScope =
    before.scope === after.scope &&
    (before.scope !== 'custom' ||
      (Array.isArray(checks) &&
        Array.isArray(after.excluded) &&
        checks.length === after.excluded.length &&
        checks.every((id, index) => id === after.excluded[index])))

  const start = before.games
  const end = after.games
  const coverage = {
    sameScope,
    comparableGames: sameScope && fullyClassified(before) && fullyClassified(after),
    counts: [start?.length, end?.length],
    recognized: [knownGames(before), knownGames(after)],
  }
  if (!start || !end) return { ...coverage, played: null }

  const prior = new Map(start.map((item) => [item.id, item]))
  const gains = []
  let total = 0n
  let common = 0
  let missing = 0
  let decreased = 0
  for (const item of end) {
    const earlier = prior.get(item.id)
    if (!earlier) continue
    common++
    if (earlier.minutes === null || item.minutes === null) {
      missing++
      continue
    }
    const delta = item.minutes - earlier.minutes
    if (delta < 0) decreased++
    if (delta <= 0) continue
    total += BigInt(delta)
    gains.push({ title: item.title, minutes: delta })
  }
  gains.sort((a, b) => b.minutes - a.minutes)
  const eligible = common - missing - decreased
  const confirmedEmpty =
    !start.length &&
    !end.length &&
    sameScope &&
    (before.scope !== 'games' || coverage.comparableGames)
  return {
    ...coverage,
    played: {
      common,
      eligible,
      minutes: eligible || confirmedEmpty ? total : null,
      missing,
      decreased,
      gains,
    },
  }
}

function ratingSummary(items) {
  let watched = 0
  let rated = 0
  let total = 0
  let perfect = 0
  for (const { type, rate } of items) {
    if (type === 2) watched++
    if (rate > 0) rated++
    total += rate
    if (rate === 10) perfect++
  }
  return { watched, rated, mean: rated ? total / rated : null, perfect }
}

function compareBangumi(before, after) {
  const complete = !before.partial && !after.partial
  const start = before.items
  const end = after.items
  const prior = new Map(start.map((item) => [item.id, item]))
  const present = new Set()
  const watched = []
  const ratings = []
  let leftWatched = 0
  for (const item of end) {
    present.add(item.id)
    const earlier = prior.get(item.id)
    if (item.type === 2 && earlier?.type !== 2 && (earlier || complete)) watched.push(item.title)
    if (earlier?.type === 2 && item.type !== 2) leftWatched++
    if (earlier && earlier.rate !== item.rate)
      ratings.push({ title: item.title, before: earlier.rate, after: item.rate })
  }
  if (complete) leftWatched += start.filter((item) => item.type === 2 && !present.has(item.id)).length
  return {
    complete,
    summaries: [ratingSummary(start), ratingSummary(end)],
    watched,
    leftWatched,
    ratings,
  }
}

export function compareHistory(before, after) {
  if (!before || !after || before.key !== after.key || historyTime(before) >= historyTime(after))
    return null
  return {
    platform: after.platform,
    before,
    after,
    ...(after.platform === 'steam' ? compareSteam(before, after) : compareBangumi(before, after)),
  }
}
