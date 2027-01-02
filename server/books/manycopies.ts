import type { Context } from '../native/types'
import { cachedDocument } from './cache'
import { mapLimit } from './pool'
import type { BookAdapter, BookDelivery, BookHit } from './types'

const base = 'https://swarm.manycopies.org/'
const homepage = 'https://manycopies.org/'
const shardPath = 'release/web/sources-261230a/'

type Row = {
  kind?: string
  key?: string
  title?: string
  author?: string
  year?: string
  lang?: string
  format?: string
  bytes?: number
}

type LibgenShard = { hash?: string; files?: Record<string, [number, string, number]> }
type EpubShard = Record<string, [string, number, number, number, string, number]>
type Shard = LibgenShard & EpubShard

function parse<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

function toHit(row: Row): BookHit {
  return {
    id: String(row.key ?? ''),
    title: String(row.title ?? '').trim(),
    authors: row.author || undefined,
    year: row.year || undefined,
    language: row.lang || undefined,
    format: row.format || undefined,
    size: row.bytes,
  }
}

function safeName(title: string) {
  const cleaned = Array.from(title, (char) => (char.charCodeAt(0) < 32 ? ' ' : char)).join('')
  return cleaned
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

function magnetFor(hash: string, fileIndex: number) {
  return `magnet:?xt=urn:btih:${hash}&so=${fileIndex}`
}

async function shard(ctx: Context, name: string): Promise<Shard | null> {
  return cachedDocument(`manycopies:${name}`, async () => {
    try {
      const page = await ctx.request(shardPath + name + '.json')
      return parse<Shard>(page.text)
    } catch {
      return null
    }
  })
}

async function torrentFor(ctx: Context, hit: BookHit): Promise<BookDelivery | null> {
  const key = hit.id
  if (key.startsWith('epub:')) {
    const md5 = key.slice(5)
    if (!/^[a-f0-9]{32}$/.test(md5)) return null
    const data = await shard(ctx, 'e' + md5.slice(0, 2))
    const entry = data?.[md5]
    if (!Array.isArray(entry) || entry.length < 6) return null
    const [hash, , , fileIndex, , bytes] = entry
    if (!/^[a-f0-9]{40}$/.test(hash) || !Number.isInteger(fileIndex) || fileIndex < 0) return null
    return {
      protocol: 'torrent',
      infoHash: hash,
      magnetUri: magnetFor(hash, fileIndex),
      size: bytes ?? hit.size,
      selection: { type: 'file', fileIndex, md5 },
    }
  }
  const match = /^libgenrs:(?:nonfiction|fiction):(\d+)$/.exec(key)
  if (!match) return null
  const id = Number(match[1])
  const data = await shard(ctx, String(Math.floor(id / 1000)))
  const entry = data?.files?.[String(id)]
  const hash = data?.hash
  if (!Array.isArray(entry) || entry.length < 3 || typeof hash !== 'string') return null
  const [fileIndex, md5, bytes] = entry
  if (!/^[a-f0-9]{40}$/.test(hash) || !/^[a-f0-9]{32}$/.test(md5) || !Number.isInteger(fileIndex)) return null
  return {
    protocol: 'torrent',
    infoHash: hash,
    magnetUri: magnetFor(hash, fileIndex),
    size: bytes ?? hit.size,
    selection: { type: 'file', fileIndex, md5 },
  }
}

async function resolveMany(ctx: Context, hits: BookHit[]): Promise<BookDelivery[][]> {
  const torrents = await mapLimit(hits, 4, (hit) => torrentFor(ctx, hit).catch(() => null))
  return hits.map((hit, i) => {
    const deliveries: BookDelivery[] = []
    const extension = hit.format ? '.' + hit.format : ''
    deliveries.push({
      protocol: 'http',
      url: `${base}download/${encodeURIComponent(hit.id)}`,
      fileName: hit.title ? safeName(hit.title) + extension : undefined,
      size: hit.size,
    })
    const torrent = torrents[i]
    if (torrent) deliveries.push(torrent)
    return deliveries
  })
}

export const manycopies: BookAdapter = {
  id: 'manycopies',
  name: 'Many Copies',
  base,
  homepage,
  probe: 'alice',
  protocols: ['torrent', 'http'],
  headers: { 'User-Agent': 'NabMux/1.0 (+https://github.com/bonaysoft/nabmux)' },
  async search(ctx) {
    const page = await ctx.request(`find?group=books&q=${encodeURIComponent(ctx.q)}&offset=0`)
    const data = parse<{ rows?: Row[] }>(page.text)
    return (data?.rows ?? [])
      .filter((row) => row.kind === 'book')
      .map(toHit)
      .filter((hit) => hit.id && hit.title)
  },
  async lookup(ctx, id) {
    const page = await ctx.request(`find?group=books&q=${encodeURIComponent(id)}&offset=0`)
    const data = parse<{ rows?: Row[] }>(page.text)
    const row = (data?.rows ?? []).find((item) => item.kind === 'book' && item.key === id)
    return row ? toHit(row) : null
  },
  resolveMany,
  async resolve(ctx, hit) {
    const [deliveries] = await resolveMany(ctx, [hit])
    return deliveries
  },
}
