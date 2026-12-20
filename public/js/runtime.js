import { steamFetch } from './steam-connection.js'
export function steamTarget() {
  return { health: '/api/health', probe: '/api/steam-probe', label: '同源服务', local: true }
}
// Python 本地及托管版本专用接口。
export const pages = false
export function setSteamRoute() {}
export function requestCover(key, signal) {
  return fetch('/api/v3/bangumi/cover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: key }),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal,
  })
}
export async function health() {
  const res = await fetch('/api/health', { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw Error()
  return res.json()
}
export async function request(path, payload, signal, record) {
  const options = {
    method: 'POST',
    credentials: path.startsWith('steam/guest-') ? 'omit' : 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  }
  if (path.startsWith('steam/')) {
    const stage = path === 'steam/summary' && payload.q ? 'local' : path.slice(6)
    return steamFetch('/api/v3/' + path, options, stage, record)
  }
  const resp = await fetch('/api/v3/' + path, options)
  const data = await resp.json()
  if (!resp.ok || !data.ok) {
    const err = Error(data.error || '请求失败，请重试。')
    err.status = resp.status
    err.wait = resp.status === 429 ? Number(resp.headers.get('Retry-After')) || 60 : 0
    throw err
  }
  return data
}
export async function authRequest(action) {
  const response = await fetch('/api/auth/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(15000),
  })
  const data = await response.json()
  if (!response.ok || !data.ok) throw Error(data.error || '暂时无法验证身份。')
  return data
}

export async function reportStyles() {
  const resp = await fetch(new URL('../css/report.css', import.meta.url))
  if (!resp.ok) throw Error('报告样式加载失败，请重试。')
  return resp.text()
}

export function loginURLAllowed(url) {
  return url.origin === 'https://steamcommunity.com' && url.pathname === '/openid/login'
}
