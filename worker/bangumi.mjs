const upstream = 'https://api.bgm.tv/v0/'
const agent = 'JerryVon39/TasteScope (https://github.com/JerryVon39/TasteScope)'
const coverLimit = 1024 * 1024

export function bangumiPath(url) {
  const path = url.pathname.slice('/bangumi/'.length)
  if (!url.search && /^cover\/[a-f0-9]{2}\/[a-f0-9]{2}\/[1-9]\d{0,9}(?:_[A-Za-z0-9]{1,32})?\.jpg$/.test(path))
    return path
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

// Only the public, common-size rendition. Never forward client headers or upstream cookies.
async function coverResponse(res) {
  const type = res.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (
    res.status !== 200 ||
    !['image/jpeg', 'image/png', 'image/webp'].includes(type) ||
    Number(res.headers.get('Content-Length')) > coverLimit ||
    !res.body
  ) {
    await res.body?.cancel()
    return new Response(null, { status: res.status === 404 ? 404 : 502 })
  }
  const chunks = []
  let size = 0
  const reader = res.body.getReader()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > coverLimit) {
      await reader.cancel()
      return new Response(null, { status: 502 })
    }
    chunks.push(value)
  }
  if (!size) return new Response(null, { status: 502 })
  return new Response(new Blob(chunks, { type }), { headers: { 'Content-Type': type } })
}

export async function fetchBangumi(path, fetcher, signal) {
  try {
    const cover = path.startsWith('cover/')
    const target = cover ? 'https://lain.bgm.tv/pic/cover/c/' + path.slice(6) : upstream + path
    const res = await fetcher(target, {
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
      headers: {
        Accept: cover ? 'image/jpeg,image/png,image/webp' : 'application/json',
        'User-Agent': agent,
      },
    })
    if (cover && res.status !== 429) return await coverResponse(res)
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
