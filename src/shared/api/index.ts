import { queryOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { category } from '../../../shared/catalog'
import { messages } from './messages'

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
) {
  const response = await fetch(path, {
    method,
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
    body: method === 'POST' || method === 'PUT' ? JSON.stringify(body ?? {}) : undefined,
  })
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = z.object({ detail: z.string().max(220) }).safeParse(data)
    throw new RequestError(response.status, detail.success ? detail.data.detail : messages().failed)
  }
  const result = schema.safeParse(data)
  if (!result.success) throw new Error(messages().unreadable)
  return result.data
}

export const authMethodsQuery = queryOptions({
  queryKey: ['auth-methods'],
  queryFn: ({ signal }) =>
    request('/auth/methods', z.object({ password: z.boolean(), oidc: z.boolean() }), 'GET', undefined, signal),
})
export const login = (input: { username: string; password: string }) =>
  request('/auth/login', z.object({ ok: z.literal(true) }), 'POST', input)

const me = z.object({ name: z.string(), endpoint: z.string() })
export const accountQuery = queryOptions({
  queryKey: ['me'],
  queryFn: ({ signal }) => request('/admin/me', me, 'GET', undefined, signal),
})
export const quality = z.enum(['standard', 'exhigh', 'lossless', 'hires'])
export type Quality = z.infer<typeof quality>
const capabilities = {
  probe: z.string().optional(),
  allowedExits: z.array(z.string()).optional(),
  route: z.enum(['http', 'local', 'i2p']).optional(),
  action: z.enum(['thanks', 'comment', 'login']).optional(),
  auth: z.enum(['get', 'post', 'form', 'cookie']).optional(),
  importable: z.boolean(),
  fields: z.array(z.string()),
  required: z.boolean(),
  qualities: z.array(quality),
  directMedia: z.boolean().optional(),
}
const source = z.object({
  ...capabilities,
  id: z.string().min(1),
  name: z.string(),
  platform: z.string(),
  exit: z.string(),
  enabled: z.boolean(),
  connected: z.boolean(),
  channelHealth: z.enum(['unknown', 'reachable', 'unreachable']).optional(),
  probeOnConnect: z.boolean().optional(),
  account: z.string().nullish(),
  search: z.boolean(),
  browserSync: z.boolean(),
  signIn: z.string().url().optional(),
  sync: z.string().optional(),
})
export type Source = z.infer<typeof source>
const definition = z.object({
  ...capabilities,
  id: z.string(),
  name: z.string(),
  type: z.enum(['music', 'site']),
  access: z.enum(['private', 'public', 'semi-private']).optional(),
  home: z.string().url().optional(),
  categories: z.array(category).optional(),
  browserSync: z.boolean(),
  signIn: z.string().url().optional(),
  community: z.boolean().optional(),
  version: z.string().optional(),
})
export type Definition = z.infer<typeof definition>
const sources = z.object({
  routes: z.record(z.string(), z.array(z.string())).default({}),
  sources: z.array(source),
  directory: z.array(definition),
  exits: z.array(z.string()),
})
export const testIndexer = (input: { platform: string; exit: string; account?: unknown; probe?: string }) =>
  request('/admin/indexer-tests', z.object({ token: z.string() }), 'POST', input)
export const diagnoseIndexer = (id: string, probe?: string) =>
  request(
    '/admin/indexer-tests',
    z.object({ id: z.string(), exit: z.string(), region: z.string().optional(), colo: z.string().optional() }),
    'POST',
    { id, probe },
  )
export const addChannels = (channels: string[], exit: string) =>
  request('/admin/indexers', z.object({ added: z.array(source) }), 'POST', { channels, exit })
export const saveIndexer = (token: string) => request('/admin/indexers', source, 'POST', { token })
export const updateIndexer = (id: string, enabled: boolean) =>
  request(`/admin/indexers/${encodeURIComponent(id)}`, source, 'PUT', { enabled })
export const removeIndexer = (id: string) => request(`/admin/indexers/${encodeURIComponent(id)}`, z.unknown(), 'DELETE')
export const sourcesQuery = queryOptions({
  queryKey: ['sources'],
  queryFn: ({ signal }) => request('/admin/sources', sources, 'GET', undefined, signal),
})

const downloadUrl = z.string().refine((value) => {
  if (!URL.canParse(value, location.origin)) return false
  const url = new URL(value, location.origin)
  return url.origin === location.origin && url.protocol === location.protocol && url.pathname.startsWith('/dl/')
})
const result = z.object({
  id: z.string(),
  title: z.string(),
  artists: z.array(z.string()),
  album: z.string().nullish(),
  details: z.url({ protocol: /^https$/ }).optional(),
  resolution: z.string().optional(),
  category: z.array(z.number()).optional(),
  size: z.number().optional(),
  published: z.string().optional(),
  seeders: z.number().optional(),
  leechers: z.number().optional(),
  requiresAction: z.enum(['thanks', 'comment', 'login']).optional(),
  downloadVolumeFactor: z.number().optional(),
  uploadVolumeFactor: z.number().optional(),
  durationMs: z.number().nullish(),
  source: z.string(),
  platform: z.string(),
  qualities: z.array(quality),
})
const track = z.union([
  result.extend({
    delivery: z.enum(['torrent', 'magnet']).optional(),
    url: downloadUrl.optional(),
  }),
  result.extend({
    category: z.array(z.number()),
    delivery: z.literal('magnet'),
    url: z.string().regex(/^magnet:\?xt=urn:btih:/i),
  }),
  result.extend({
    category: z.array(z.number()),
    delivery: z.literal('cloudshare'),
    provider: z.string(),
    passcode: z.string().optional(),
    shareName: z.string().trim().optional(),
    fileName: z.string().trim().optional(),
    shareKind: z.enum(['file', 'folder', 'collection']).optional(),
    files: z.int().nonnegative().optional(),
    expiresAt: z.iso.datetime().optional(),
    verifiedAt: z.iso.datetime().optional(),
    url: z.url({ protocol: /^https$/ }),
  }),
])
export type Track = z.infer<typeof track>
export async function resolveTrack(item: Pick<Track, 'url'>, selected: Quality) {
  if (!item.url) throw new RequestError(409, messages().noDownload)
  const token = new URL(item.url, location.origin).pathname.slice('/dl/'.length)
  return request('/admin/tracks', z.object({ url: downloadUrl }), 'POST', { token, quality: selected })
}

const results = z.object({
  items: z.array(track),
  failed: z.array(z.string()),
  expired: z.array(z.string()).default([]),
  tunnelFailures: z.array(z.string()),
})
export const searchQuery = (q: string, source = '') =>
  queryOptions({
    queryKey: ['tracks', q, source],
    enabled: !!q,
    queryFn: ({ signal }) =>
      request(
        `/admin/search?${new URLSearchParams(source ? { q, indexer: source } : { q })}`,
        results,
        'GET',
        undefined,
        signal,
      ),
  })

export const protocol = z.enum(['torrent', 'http', 'cloudshare'])
export type Protocol = z.infer<typeof protocol>
const keys = z.object({
  keys: z.array(z.object({ id: z.string(), createdAt: z.string(), protocols: z.array(protocol) })),
})
export const keysQuery = queryOptions({
  queryKey: ['keys'],
  queryFn: ({ signal }) => request('/admin/keys', keys, 'GET', undefined, signal),
})
export const issueKey = (protocols: Protocol[]) =>
  request('/admin/keys', z.object({ key: z.string().min(1) }), 'POST', { protocols })
export const removeKey = (id: string) => request(`/admin/keys/${encodeURIComponent(id)}`, z.unknown(), 'DELETE')
const path = (id: string) => `/admin/sources/${encodeURIComponent(id)}`
export const disconnect = (id: string) => request(path(id), z.unknown(), 'DELETE')
export const importSource = (id: string, account: unknown, probe?: string) =>
  request(`${path(id)}/import`, z.unknown(), 'POST', { account, probe })
export const logout = () => request('/auth/logout', z.object({ ok: z.literal(true) }), 'POST')

const exit = z.string().min(1)
const sourceRoute = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  exit,
  allowedExits: z.array(z.string()).optional(),
  directOnly: z.boolean().optional(),
})
export type SourceRoute = z.infer<typeof sourceRoute>
const network = z.object({
  exits: z.array(exit).refine((ids) => ids.includes('direct')),
  sources: z.array(sourceRoute),
})
export const exitsQuery = queryOptions({
  queryKey: ['exits'],
  queryFn: ({ signal }) => request('/admin/exits', network, 'GET', undefined, signal),
})
export function setSourceExit(source: string, exit: string) {
  return request(`/admin/exits/${encodeURIComponent(source)}`, z.object({ ok: z.literal(true) }), 'POST', { exit })
}
export function checkExit(exit: string) {
  return request(
    '/admin/exits/check',
    z.object({ region: z.string().regex(/^[A-Z]{2}$/), colo: z.string().regex(/^[A-Z]{3}$/) }),
    'POST',
    { exit },
  )
}

const syncs = z.object({
  endpoint: z.string(),
  syncs: z.array(
    z.object({
      id: z.string(),
      exit,
      createdAt: z.string(),
      syncedAt: z.string().optional(),
      indexers: z.number(),
    }),
  ),
})
export type CookieSync = z.infer<typeof syncs>['syncs'][number]
export const syncsQuery = queryOptions({
  queryKey: ['cookie-syncs'],
  queryFn: ({ signal }) => request('/admin/cookie-syncs', syncs, 'GET', undefined, signal),
})
export const createSync = (exit: string) =>
  request(
    '/admin/cookie-syncs',
    z.object({ id: z.string(), password: z.string(), endpoint: z.string(), exit: z.string() }),
    'POST',
    { exit },
  )
export const removeSync = (id: string) =>
  request(`/admin/cookie-syncs/${encodeURIComponent(id)}`, z.unknown(), 'DELETE')
