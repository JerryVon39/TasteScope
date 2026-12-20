const upstream = 'https://api.bgm.tv/v0/'

export function bangumiPath(url) {
  const path = url.pathname.slice('/bangumi/'.length)
  if (/^(users\/[A-Za-z0-9_-]{1,64}|subjects\/[1-9][0-9]{0,9})$/.test(path) && !url.search) return path

  const offset = url.searchParams.get('offset')
  if (
    /^users\/[A-Za-z0-9_-]{1,64}\/collections$/.test(path) &&
    url.searchParams.size === 3 &&
    url.searchParams.get('subject_type') === '2' &&
    url.searchParams.get('limit') === '50' &&
    offset !== null &&
    /^\d{1,5}$/.test(offset) &&
    Number(offset) < 50000
  )
    return path + '?subject_type=2&limit=50&offset=' + Number(offset)
  return null
}

export async function fetchBangumi(path, fetcher, signal) {
  try {
    const res = await fetcher(upstream + path, {
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
      headers: {
        Accept: 'application/json',
        'User-Agent': 'JerryVon39/TasteScope (https://github.com/JerryVon39/TasteScope)',
      },
    })
    if (res.ok && res.headers.get('Content-Type')?.includes('application/json'))
      return new Response(res.body, { headers: { 'Content-Type': 'application/json' } })

    await res.body?.cancel()
    if ([401, 403, 404, 429].includes(res.status)) {
      const out = Response.json({ ok: false }, { status: res.status })
      const wait = res.headers.get('Retry-After')
      if (res.status === 429 && wait) out.headers.set('Retry-After', wait)
      return out
    }
  } catch {
    // Network failures and timeouts receive the same public response.
  }
  return Response.json({ ok: false }, { status: 502 })
}
