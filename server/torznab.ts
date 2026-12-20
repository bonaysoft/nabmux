import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { allows, type C, protocols } from './auth'
import { groups, site } from './cardigann'
import { lookupSite } from './cardigann/registry'
import { musicIds } from './definitions'
import { rows } from './indexers'
import { batchSize, musicCategory } from './source-order'
import { telegram } from './telegram'

export const sourceId = z.enum(musicIds)
const selector = z.union([sourceId, z.uuidv7()]).optional()
const protocolParam = z.enum(protocols).optional()
type Protocol = (typeof protocols)[number]
function serves(platform: string, protocol: Protocol) {
  if (telegram(platform)) return protocol !== 'http'
  if (platform.startsWith('bt:')) return protocol === 'torrent'
  return protocol === 'http'
}

export async function enabled(c: C) {
  const filter = selector.parse(c.req.query('source'))
  const requested = selector.parse(c.req.query('indexer'))
  const protocol = protocolParam.parse(c.req.query('protocol'))
  const platform = sourceId.safeParse(filter).data
  if (requested && filter && !platform && requested !== filter) throw new HTTPException(400)
  const exact = requested ?? (platform ? undefined : filter)
  const instances = (await rows(c)).filter(
    (row) =>
      row.status === 'enabled' &&
      (protocol
        ? serves(row.platform, protocol) && allows(c, protocol)
        : telegram(row.platform)
          ? allows(c, 'cloudshare') || allows(c, 'torrent')
          : allows(c, row.platform.startsWith('bt:') ? 'torrent' : 'http')) &&
      (!row.platform.startsWith('bt:') || !!lookupSite(row.platform)) &&
      (!exact || row.id === exact) &&
      (!platform || row.platform === platform) &&
      ((exact && c.req.query('t') !== 'caps') ||
        !row.platform.startsWith('bt:') ||
        !site(row.platform).login ||
        row.credentials_encrypted),
  )
  return { instances, exact, platform, protocol }
}

export function categories(platform: string) {
  if (telegram(platform))
    return [
      { code: 2000, cat: 'Movies' },
      { code: 5000, cat: 'TV' },
    ]
  return platform.startsWith('bt:') ? site(platform).categories : [{ code: 3000, cat: 'Audio' }]
}

export async function capabilities(c: C) {
  const { instances } = await enabled(c)
  const served = (['torrent', 'http', 'cloudshare'] as const).filter(
    (protocol) => allows(c, protocol) && instances.some((row) => serves(row.platform, protocol)),
  )
  return describe(
    instances.map((row) => ({ platform: row.platform, categories: categories(row.platform) })),
    served,
  )
}

// [spec: torznab/standard-capabilities]
export function describe(
  sources: { platform: string; categories: { code: number; cat: string }[] }[],
  served: Protocol[],
) {
  const audio = sources.some(({ platform }) => !telegram(platform) && !platform.startsWith('bt:'))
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
  const has = (id: number) => category.some((v) => v['@_id'] === id)
  const album = sources.some(
    ({ platform, categories }) => platform.startsWith('bt:') && categories.some(({ code }) => musicCategory(code)),
  )
  const ebook = codes.has(7000) || codes.has(7020)
  const audiobook = codes.has(3030)
  const kinds = [
    has(2000) && 'movie',
    has(5000) && 'tv',
    (audio || album) && 'song',
    album && 'album',
    ebook && 'ebook',
    audiobook && 'audiobook',
  ].filter(Boolean)
  const drive = served.includes('cloudshare') ? ',provider' : ''
  const quality = audio ? ',quality' : ''
  const mode = (available: boolean, extra = '') =>
    available
      ? { '@_available': 'yes', '@_supportedParams': 'q,source,indexer,cat,limit,offset' + extra }
      : { '@_available': 'no' }
  return {
    routing: {
      '@_version': '1',
      '@_batchSize': batchSize,
      '@_kinds': kinds.join(','),
      '@_direct': audio ? 'yes' : 'no',
      '@_protocols': served.join(','),
    },
    limits: { '@_max': 300, '@_default': 100 },
    searching: {
      search: mode(!!sources.length, quality + drive),
      'book-search': mode(ebook || audiobook),
      'music-search': mode(audio || album, ',artist,album,track' + quality),
      'movie-search': mode(has(2000), drive),
      'tv-search': mode(has(5000), ',season,ep' + drive),
    },
    categories: { category },
  }
}

const number = z
  .string()
  .regex(/^\d{1,4}$/)
  .transform(Number)
  .optional()
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
export function videoFilter(c: C, q: string) {
  const mode = c.req.query('t')
  const group = mode === 'movie' ? 2000 : mode === 'tvsearch' ? 5000 : 0
  const season = number.parse(c.req.query('season'))
  const ep = number.parse(c.req.query('ep'))
  if (group !== 5000 && (season !== undefined || ep !== undefined)) throw new HTTPException(400)
  const title = words(q)
  return {
    group,
    matches(name: string) {
      if (!group) return true
      if (!words(name).includes(title)) return false
      const marker = /(?:^|[^a-z0-9])(?:s(\d{1,4})(?:[ ._-]*e(\d{1,4}))?|(\d{1,2})x(\d{1,4}))(?![a-z0-9])/i.exec(name)
      if (group === 2000) return !marker
      if (!marker) return season === undefined && ep === undefined
      return (
        (season === undefined || Number(marker[1] ?? marker[3]) === season) &&
        (ep === undefined || Number(marker[2] ?? marker[4]) === ep)
      )
    },
  }
}
