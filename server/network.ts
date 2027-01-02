import { AsyncLocalStorage } from 'node:async_hooks'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { C } from './auth'
import { Problem } from './i18n'
import { catalogueHosts } from './providers/catalogues/hosts'
import { lxHosts } from './providers/lx/hosts'

const exitAlias = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/)

type Tunnel = { fetch(url: string, init?: RequestInit): Promise<Response> }
type Route = {
  revision: string
  tunnel?: Tunnel
  failure?: TunnelError
}
const active = new AsyncLocalStorage<Route>()
const direct: Route = { revision: 'direct' }
const prefix = 'EXIT_'
const trace = 'https://www.cloudflare.com/cdn-cgi/trace'
const allowed = [
  ...catalogueHosts,
  'music.163.com',
  'music.126.net',
  'kuwo.cn',
  'y.qq.com',
  'qqmusic.qq.com',
  'open.weixin.qq.com',
  'migu.cn',
  '91q.com',
  'dmhmusic.com',
  'kugou.com',
  ...lxHosts,
]
const plainHttpCatalogues = ['search.5sing.kugou.com', 'mobilecdn.kugou.com', ...lxHosts]

export class TunnelError extends Problem {
  constructor(status: 502 | 503 = 502) {
    super(status, 'tunnel')
  }
}

function binding(c: C, name: string) {
  if (name === 'direct') return
  const tunnel = (c.env as Record<string, unknown>)[prefix + exitAlias.parse(name).toUpperCase()] as Tunnel | undefined
  if (typeof tunnel?.fetch !== 'function') throw new TunnelError(503)
  return tunnel
}
export function tunnelExits(c: C) {
  return Object.entries(c.env as Record<string, unknown>)
    .filter(
      ([key, value]) =>
        /^EXIT_[A-Z][A-Z0-9_]{0,31}$/.test(key) &&
        key !== 'EXIT_DIRECT' &&
        typeof (value as Tunnel | undefined)?.fetch === 'function',
    )
    .map(([key]) => key.slice(prefix.length).toLowerCase())
    .sort()
}
export function exits(c: C) {
  return ['direct', ...tunnelExits(c)]
}
export async function assigned(c: C, id: string) {
  const route = await c.env.DB.prepare(
    'SELECT exit_name AS name, revision FROM indexers WHERE id=? AND deleted_at IS NULL',
  )
    .bind(id)
    .first<{ name: string; revision: string }>()
  if (!route) throw new HTTPException(410)
  return route
}
export const exitInput = z.object({ exit: exitAlias }).strict()
export async function withExit<T>(c: C, name: string, fn: () => Promise<T>, revision = name) {
  const route: Route = { revision, tunnel: binding(c, name) }
  try {
    return await active.run(route, fn)
  } catch (error) {
    throw route.failure ?? error
  }
}
export async function withSource<T>(c: C, id: string, fn: () => Promise<T>, revision?: string) {
  const route = await assigned(c, id)
  if (revision !== undefined && revision !== route.revision) throw new HTTPException(410)
  return withExit(c, route.name, fn, route.revision)
}
export function currentRevision() {
  return (active.getStore() ?? direct).revision
}
export function routedTrackerFetch(base: string, href: string, init: RequestInit) {
  const route = active.getStore()
  if (!route?.tunnel) throw new HTTPException(403)
  const url = new URL(href, base)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.origin !== new URL(base).origin
  )
    throw new HTTPException(403)
  return throughTunnel(route.tunnel, url.href, { ...init, redirect: 'manual', credentials: 'omit' })
}
export function privateTrackerFetch(base: string, href: string, init: RequestInit) {
  const url = new URL(href)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.origin !== new URL(base).origin)
    throw new HTTPException(403)
  const tunnel = active.getStore()?.tunnel
  const options = { ...init, redirect: 'manual' as const }
  return tunnel ? throughTunnel(tunnel, url.href, options) : fetch(url.href, options)
}
export function musicFetch(input: URL | string, init?: RequestInit) {
  const tunnel = active.getStore()?.tunnel
  if (!tunnel) return fetch(input, init)
  const url = new URL(input)
  if (
    !(url.protocol === 'https:' || (url.protocol === 'http:' && plainHttpCatalogues.includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.port ||
    !allowed.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))
  )
    throw new HTTPException(403)
  return throughTunnel(tunnel, url.href, { ...init, redirect: 'manual' })
}
export function mediaFetch(url: URL | string, init: RequestInit, directMediaHost?: string) {
  const { protocol, hostname } = new URL(url)
  if (directMediaHost && protocol === 'https:' && hostname.endsWith(`.${directMediaHost}`)) return fetch(url, init)
  return musicFetch(url, init)
}
function handshakeTimeout(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === 'HandshakeTimeoutError' || error.message.startsWith('HandshakeTimeoutError'))
  )
}
function reusable(options: RequestInit) {
  return !(options.body instanceof ReadableStream) && !options.signal?.aborted
}
async function connect(tunnel: Tunnel, url: string, options: RequestInit) {
  try {
    return await tunnel.fetch(url, options)
  } catch (error) {
    if (!handshakeTimeout(error) || !reusable(options)) throw error
    console.warn(JSON.stringify({ event: 'tunnel_retry', host: new URL(url).hostname }))
    return tunnel.fetch(url, options)
  }
}
async function throughTunnel(tunnel: Tunnel, url: string, options: RequestInit) {
  try {
    const response = await connect(tunnel, url, options)
    if (response.status < 500) return response
    await response.body?.cancel()
  } catch (cause) {
    throw tunnelFailure(cause)
  }
  throw tunnelFailure()
}
function tunnelFailure(cause?: unknown) {
  const error = new TunnelError()
  error.cause = cause
  const route = active.getStore()
  if (route) route.failure = error
  return error
}
export async function checkExit(c: C, name: string) {
  const tunnel = binding(c, name)
  const options = {
    redirect: 'manual' as const,
    signal: AbortSignal.timeout(10000),
    headers: { 'Cache-Control': 'no-cache' },
  }
  const response = await (tunnel ? throughTunnel(tunnel, trace, options) : fetch(trace, options))
  if (!response.ok) {
    await response.body?.cancel()
    throw new HTTPException(502)
  }
  const text = await response.text()
  const region = /^loc=([A-Z]{2})$/m.exec(text)?.[1]
  const colo = /^colo=([A-Z]{3})$/m.exec(text)?.[1]
  if (!region || !colo) throw new HTTPException(502)
  return { region, colo }
}
