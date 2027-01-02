import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { allows, type C, type Protocol, protocols } from './auth'
import { bookAdapter } from './books'
import { groups, site } from './cardigann'
import { lookupSite } from './cardigann/registry'
import { musicIds } from './definitions'
import { rows } from './indexers'
import { batchSize, musicCategory } from './source-order'
import { telegram } from './telegram'

export const sourceId = z.enum(musicIds)
const selector = z.union([sourceId, z.uuidv7()]).optional()

export type Mode = 'search' | 'music' | 'movie' | 'tvsearch' | 'book'
export type Query = {
  mode: Mode
  q: string
  artist?: string
  album?: string
  track?: string
  season?: number
  ep?: number
  year?: number
  cat: number[]
  wholeAlbums: boolean
  protocols: Protocol[]
  providers?: string[]
  aliases?: Pick<Query, 'q' | 'album' | 'track'>[]
  source?: string
  indexer?: string
  batch?: number
}

export function serves(platform: string, protocol: Protocol) {
  const book = bookAdapter(platform)
  if (book) return book.protocols.includes(protocol as 'torrent' | 'http')
  if (telegram(platform)) return protocol !== 'http'
  if (platform.startsWith('bt:')) return protocol === 'torrent'
  return protocol === 'http'
}

export async function enabled(
  c: C,
  {
    source,
    indexer,
    protocols: wanted,
    caps = false,
  }: Pick<Query, 'source' | 'indexer' | 'protocols'> & { caps?: boolean },
) {
  const filter = selector.parse(source)
  const requested = selector.parse(indexer)
  const platform = sourceId.safeParse(filter).data
  if (requested && filter && !platform && requested !== filter) throw new HTTPException(400)
  const exact = requested ?? (platform ? undefined : filter)
  const instances = (await rows(c)).filter(
    (row) =>
      row.status === 'enabled' &&
      wanted.some((protocol) => serves(row.platform, protocol)) &&
      (!row.platform.startsWith('bt:') || !!lookupSite(row.platform)) &&
      (!exact || row.id === exact) &&
      (!platform || row.platform === platform) &&
      ((exact && !caps) || !row.platform.startsWith('bt:') || !site(row.platform).login || row.credentials_encrypted),
  )
  return { instances, exact, platform }
}

export function categories(platform: string) {
  if (telegram(platform))
    return [
      { code: 2000, cat: 'Movies' },
      { code: 5000, cat: 'TV' },
    ]
  return platform.startsWith('bt:') ? site(platform).categories : [{ code: 3000, cat: 'Audio' }]
}

export const kindNames = ['movie', 'tv', 'song', 'album', 'ebook', 'audiobook'] as const
export type Kind = (typeof kindNames)[number]
export function routedKinds(sources: { platform: string; categories: { code: number }[] }[]) {
  const codes = new Set(sources.flatMap((source) => source.categories.map(({ code }) => code)))
  const group = (id: number) => [...codes].some((code) => code >= id && code < id + 1000)
  const recordings = sources.some(({ platform }) => !telegram(platform) && !platform.startsWith('bt:'))
  const album = sources.some(
    ({ platform, categories }) => platform.startsWith('bt:') && categories.some(({ code }) => musicCategory(code)),
  )
  const on: Record<Kind, boolean> = {
    movie: group(2000),
    tv: group(5000),
    song: recordings || album,
    album,
    ebook: codes.has(7000) || codes.has(7020),
    audiobook: codes.has(3030),
  }
  return kindNames.filter((kind) => on[kind])
}

export const torrents = (c: C): Protocol[] => (allows(c, 'torrent') ? ['torrent'] : [])

export async function capabilities(c: C) {
  const { instances } = await enabled(c, {
    source: c.req.query('source'),
    indexer: c.req.query('indexer'),
    protocols: torrents(c),
    caps: true,
  })
  return describe(instances.map((row) => ({ platform: row.platform, categories: categories(row.platform) })))
}

// [spec: torznab/standard-capabilities]
export function describe(sources: { platform: string; categories: { code: number; cat: string }[] }[]) {
  const codes = new Map(sources.flatMap((source) => source.categories).map(({ code, cat }) => [code, cat]))
  const category = groups.flatMap((name, i) => {
    const id = (i + 1) * 1000
    const entries = [...codes].filter(([code]) => code >= id && code < id + 1000)
    if (!entries.length) return []
    return [
      {
        '@_id': id,
        '@_name': name,
        subcat: entries
          .filter(([code]) => code !== id)
          .sort(([a], [b]) => a - b)
          .map(([code, label]) => ({ '@_id': code, '@_name': label })),
      },
    ]
  })
  const kinds = routedKinds(sources)
  const has = (kind: Kind) => kinds.includes(kind)
  const mode = (available: boolean, extra = '') =>
    available
      ? { '@_available': 'yes', '@_supportedParams': 'q,source,indexer,cat,limit,offset' + extra }
      : { '@_available': 'no' }
  return {
    routing: { '@_version': '1', '@_batchSize': batchSize, '@_kinds': kinds.join(',') },
    limits: { '@_max': 300, '@_default': 100 },
    searching: {
      search: mode(!!sources.length),
      'book-search': mode(has('ebook') || has('audiobook')),
      'music-search': mode(has('song') || has('album'), ',artist,album,track'),
      'movie-search': mode(has('movie')),
      'tv-search': mode(has('tv'), ',season,ep'),
    },
    categories: { category },
  }
}

const number = z
  .string()
  .regex(/^\d{1,4}$/)
  .transform(Number)
  .optional()
const text = z.string().max(160).optional()
const modes = z.enum(['search', 'music', 'movie', 'tvsearch', 'book']).default('search')

export function torznabQuery(c: C, allowed: Protocol[]): Query {
  const mode = modes.parse(c.req.query('t'))
  const read = (key: string) => text.parse(c.req.query(key)) || undefined
  const [artist, album, track] = [read('artist'), read('album'), read('track')]
  const season = number.parse(c.req.query('season'))
  const ep = number.parse(c.req.query('ep'))
  if (mode !== 'tvsearch' && (season !== undefined || ep !== undefined)) throw new HTTPException(400)
  return {
    mode,
    q: [artist, album, read('q'), track].filter(Boolean).join(' ').trim(),
    artist,
    album,
    track,
    season,
    ep,
    cat:
      z
        .string()
        .regex(/^\d{4}(,\d{4}){0,30}$/)
        .optional()
        .parse(c.req.query('cat'))
        ?.split(',')
        .map(Number) ?? [],
    wholeAlbums: mode === 'music' && !!album && !track,
    protocols: allowed,
    source: c.req.query('source'),
    indexer: c.req.query('indexer'),
    batch: z.coerce.number().int().min(0).max(10000).optional().parse(c.req.query('batch')),
  }
}

export const allProtocols = (c: C) => protocols.filter((protocol) => allows(c, protocol))

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
export function videoFilter({ mode, q, aliases = [], season, ep, year }: Query) {
  const group = mode === 'movie' ? 2000 : mode === 'tvsearch' ? 5000 : 0
  const titles = [q, ...aliases.map((alias) => alias.q)].map(words)
  return {
    group,
    matches(name: string) {
      if (!group) return true
      const text = words(name)
      if (!titles.some((title) => text.includes(title))) return false
      const marker = /(?:^|[^a-z0-9])(?:s(\d{1,4})(?:[ ._-]*e(\d{1,4}))?|(\d{1,2})x(\d{1,4}))(?![a-z0-9])/i.exec(name)
      const years = name.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g)
      if (year && years && !years.includes(String(year))) return false
      if (group === 2000) return !marker
      if (!marker) return season === undefined && ep === undefined
      return (
        (season === undefined || Number(marker[1] ?? marker[3]) === season) &&
        (ep === undefined || Number(marker[2] ?? marker[4]) === ep)
      )
    },
  }
}
