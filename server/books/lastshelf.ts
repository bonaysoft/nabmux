import type { Context } from '../native/types'
import { cachedJson, cacheGet, cacheSet } from './cache'
import { mapLimit } from './pool'
import type { BookAdapter, BookDelivery, BookHit, TorrentSelection } from './types'

const base = 'https://catalog.thelastshelf.org/'
const homepage = 'https://thelastshelf.org/'
const jobAttempts = 8
const jobInterval = 2000
const firstPoll = 500
const searchTtl = 600
const libroTtl = 600
const offsetTtl = 7 * 24 * 3600
const missingOffsetTtl = 3600

type Row = {
  md5?: string
  titulo?: string
  autor?: string
  editorial?: string
  anio?: string
  idiomas?: string
  extension?: string
  tamano?: number
  tipo?: string
}

const bookTypes = new Set(['book_fiction', 'book_nonfiction', 'book_unknown', 'book_comic'])

type LibroTorrent = {
  ruta?: string
  btih?: string
  magnet?: string
  seeders?: number
  tamano?: number
  contenedor?: boolean
  obsoleto?: boolean
}

type Libro = Row & {
  solo_contenedor?: boolean
  en_torrent?: boolean
  torrents?: LibroTorrent[]
  isbn13?: string
}

type PlanBook = {
  md5?: string
  inicio?: number
  fin?: number | null
  cab?: number | null
  tipo?: string
  global?: boolean
  tam?: number
  nombre_original?: string
  archivo?: string
}

type PlanTorrent = {
  ruta?: string
  btih?: string
  magnet?: string
  seeders?: number
  bytes?: number
  claves?: string[]
  libros?: PlanBook[]
}

type Offset = { torrent: PlanTorrent; book: PlanBook }

function parse<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

function toHit(row: Row): BookHit | null {
  const md5 = String(row.md5 ?? '')
    .trim()
    .toLowerCase()
  if (!/^[a-f0-9]{32}$/.test(md5)) return null
  const title = String(row.titulo ?? '').trim()
  return {
    id: md5,
    title: title || md5,
    authors: row.autor || undefined,
    publisher: row.editorial || undefined,
    year: row.anio || undefined,
    language: row.idiomas || undefined,
    format: row.extension || undefined,
    size: row.tamano,
    md5,
  }
}

async function identify(ctx: Context, md5s: string[]): Promise<Map<string, string>> {
  const types = new Map<string, string>()
  if (!md5s.length) return types
  const text = await cachedJson(`lastshelf:identify:${[...md5s].sort().join(',')}`, searchTtl, async () => {
    const page = await ctx.request('api/identify', {
      method: 'POST',
      body: JSON.stringify({ claves: md5s }),
      headers: { 'Content-Type': 'application/json' },
    })
    return page.text
  })
  const found = parse<Record<string, { tipo?: string }>>(text)
  for (const [md5, record] of Object.entries(found ?? {})) {
    const key = md5.trim().toLowerCase()
    if (record?.tipo) types.set(key, record.tipo)
  }
  return types
}

async function libroFor(ctx: Context, md5: string): Promise<Libro | null> {
  const text = await cachedJson(`lastshelf:libro:${md5}`, libroTtl, async () => {
    try {
      return (await ctx.request(`api/libro/${encodeURIComponent(md5)}`)).text
    } catch (error) {
      if (String(error).includes('404')) return ''
      throw error
    }
  })
  const data = text ? parse<Libro>(text) : null
  return data?.md5 ? data : null
}

async function planTorrents(ctx: Context, md5s: string[]): Promise<PlanTorrent[]> {
  if (!md5s.length) return []
  const body = JSON.stringify({
    reglas: { siempre: [{ md5: md5s }], incluir: [], excluir: [] },
    piezas: true,
    contenedores: false,
  })
  const created = parse<{ trabajo?: string }>(
    (await ctx.request('api/plan', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })).text,
  )
  const job = created?.trabajo
  if (!job) throw new Error('Book source plan failed')
  for (let i = 0; i < jobAttempts; i++) {
    await new Promise((resolve) => setTimeout(resolve, i ? jobInterval : firstPoll))
    const state = parse<{ estado?: string; resultado?: { torrents?: PlanTorrent[] } }>(
      (await ctx.request(`api/job/${encodeURIComponent(job)}`)).text,
    )
    if (state?.estado === 'listo') return state.resultado?.torrents ?? []
    if (state?.estado === 'error') throw new Error('Book source plan failed')
  }
  throw new Error('Book source plan timed out')
}

function rangeSelection(book: PlanBook, md5: string): TorrentSelection | null {
  const offset = book.inicio
  const length = typeof book.tam === 'number' && book.tam > 0 ? book.tam : undefined
  if (typeof offset !== 'number' || offset < 0 || !length) return null
  return {
    type: 'range',
    offset,
    length,
    offsetBase: book.global === true ? 'torrent' : 'file',
    ...(book.tipo ? { archive: book.tipo } : {}),
    ...(typeof book.cab === 'number' ? { headerLength: book.cab } : {}),
    ...(book.archivo ? { filePath: book.archivo } : {}),
    ...(book.nombre_original ? { fileName: book.nombre_original } : {}),
    md5,
  }
}

function torrentDelivery(
  btih: string | undefined,
  magnet: string | undefined,
  seeders: number | undefined,
  size: number | undefined,
  selection: TorrentSelection,
): BookDelivery | null {
  const hash = String(btih ?? '')
    .trim()
    .toLowerCase()
  if (!/^[a-f0-9]{40}$/.test(hash) || !magnet?.startsWith('magnet:')) return null
  return { protocol: 'torrent', infoHash: hash, magnetUri: magnet, seeders, size, selection }
}

async function offsetsFor(
  ctx: Context,
  md5s: string[],
): Promise<{ offsets: Map<string, Offset | null>; failed: unknown }> {
  const offsets = new Map<string, Offset | null>()
  const missing: string[] = []
  for (const md5 of md5s) {
    const cached = await cacheGet<Offset | null>(`lastshelf:offset:${md5}`)
    if (cached === undefined) missing.push(md5)
    else offsets.set(md5, cached)
  }
  if (!missing.length) return { offsets, failed: undefined }
  try {
    const found = new Map<string, Offset>()
    for (const torrent of await planTorrents(ctx, missing)) {
      for (const book of torrent.libros ?? []) {
        const md5 = String(book.md5 ?? '')
          .trim()
          .toLowerCase()
        if (md5) found.set(md5, { torrent, book })
      }
    }
    for (const md5 of missing) {
      const value = found.get(md5) ?? null
      offsets.set(md5, value)
      await cacheSet(`lastshelf:offset:${md5}`, value ? offsetTtl : missingOffsetTtl, value)
    }
    return { offsets, failed: undefined }
  } catch (error) {
    return { offsets, failed: error }
  }
}

async function resolveMany(ctx: Context, hits: BookHit[]): Promise<BookDelivery[][]> {
  const libros = await mapLimit(hits, 4, (hit) => libroFor(ctx, hit.id))
  const containers = hits
    .map((hit, i) => ({ hit, libro: libros[i] }))
    .filter(({ libro }) => libro?.en_torrent && libro.solo_contenedor)
    .map(({ hit }) => (hit.md5 ?? hit.id).toLowerCase())
  const { offsets, failed } = containers.length
    ? await offsetsFor(ctx, [...new Set(containers)])
    : { offsets: new Map<string, Offset | null>(), failed: undefined }
  const deliveries = hits.map((hit, i) => {
    const libro = libros[i]
    if (!libro?.en_torrent) return []
    const md5 = (hit.md5 ?? hit.id).toLowerCase()
    if (!libro.solo_contenedor) {
      const torrent = (libro.torrents ?? []).find((item) => !item.obsoleto) ?? libro.torrents?.[0]
      if (!torrent) return []
      const delivery = torrentDelivery(torrent.btih, torrent.magnet, torrent.seeders, libro.tamano ?? hit.size, {
        type: 'file',
        md5,
      })
      return delivery ? [delivery] : []
    }
    const entry = offsets.get(md5)
    const selection = entry ? rangeSelection(entry.book, md5) : null
    if (!entry || !selection) return []
    const delivery = torrentDelivery(
      entry.torrent.btih,
      entry.torrent.magnet,
      entry.torrent.seeders,
      selection.type === 'range' ? selection.length : undefined,
      selection,
    )
    return delivery ? [delivery] : []
  })
  if (failed && deliveries.every((list) => !list.length)) throw failed
  if (failed) console.warn(JSON.stringify({ event: 'lastshelf_plan_failed', error: String(failed) }))
  return deliveries
}

export const lastshelf: BookAdapter = {
  id: 'lastshelf',
  name: 'The Last Shelf',
  base,
  homepage,
  probe: 'alice',
  protocols: ['torrent'],
  headers: { 'User-Agent': 'LastShelf/1.5.2' },
  async search(ctx) {
    const text = await cachedJson(`lastshelf:search:${ctx.q.toLowerCase()}`, searchTtl, async () => {
      const page = await ctx.request(`api/buscar?q=${encodeURIComponent(ctx.q)}&pagina=1`)
      return page.text
    })
    const data = parse<{ resultados?: Row[] }>(text)
    const hits = (data?.resultados ?? []).map(toHit).filter((hit): hit is BookHit => !!hit)
    if (!hits.length) return []
    const types = await identify(
      ctx,
      hits.map((hit) => hit.id),
    )
    return hits.filter((hit) => bookTypes.has(types.get(hit.id) ?? ''))
  },
  async lookup(ctx, id) {
    const libro = await libroFor(ctx, id)
    if (!libro || !bookTypes.has(String(libro.tipo ?? ''))) return null
    return toHit(libro)
  },
  resolveMany,
  async resolve(ctx, hit) {
    const [deliveries] = await resolveMany(ctx, [hit])
    return deliveries
  },
}
