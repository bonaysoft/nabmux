import type { Context } from '../native/types'
import type { BookAdapter, BookDelivery, BookHit, TorrentSelection } from './types'

const base = 'https://catalog.thelastshelf.org/'
const homepage = 'https://thelastshelf.org/'
const jobAttempts = 8
const jobInterval = 2000
const firstPoll = 500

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
  const page = await ctx.request('api/identify', {
    method: 'POST',
    body: JSON.stringify({ claves: md5s }),
    headers: { 'Content-Type': 'application/json' },
  })
  const found = parse<Record<string, { tipo?: string }>>(page.text)
  for (const [md5, record] of Object.entries(found ?? {})) {
    const key = md5.trim().toLowerCase()
    if (record?.tipo) types.set(key, record.tipo)
  }
  return types
}

async function libroFor(ctx: Context, md5: string): Promise<Libro | null> {
  const page = await ctx.request(`api/libro/${encodeURIComponent(md5)}`)
  const data = parse<Libro>(page.text)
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

async function resolveMany(ctx: Context, hits: BookHit[]): Promise<BookDelivery[][]> {
  const md5s = [...new Set(hits.map((hit) => (hit.md5 ?? hit.id).toLowerCase()))]
  const ranges = new Map<string, { torrent: PlanTorrent; book: PlanBook }>()
  const loose = new Map<string, PlanTorrent>()
  for (const torrent of await planTorrents(ctx, md5s)) {
    for (const book of torrent.libros ?? []) {
      const md5 = String(book.md5 ?? '')
        .trim()
        .toLowerCase()
      if (md5) ranges.set(md5, { torrent, book })
    }
    for (const clave of torrent.claves ?? []) {
      const md5 = String(clave).trim().toLowerCase()
      if (md5) loose.set(md5, torrent)
    }
  }
  return hits.map((hit) => {
    const md5 = (hit.md5 ?? hit.id).toLowerCase()
    const ranged = ranges.get(md5)
    if (ranged) {
      const selection = rangeSelection(ranged.book, md5)
      if (!selection) return []
      const delivery = torrentDelivery(
        ranged.torrent.btih,
        ranged.torrent.magnet,
        ranged.torrent.seeders,
        selection.type === 'range' ? selection.length : undefined,
        selection,
      )
      return delivery ? [delivery] : []
    }
    const torrent = loose.get(md5)
    if (!torrent) return []
    const delivery = torrentDelivery(torrent.btih, torrent.magnet, torrent.seeders, torrent.bytes ?? hit.size, {
      type: 'file',
      md5,
    })
    return delivery ? [delivery] : []
  })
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
    const page = await ctx.request(`api/buscar?q=${encodeURIComponent(ctx.q)}&pagina=1`)
    const data = parse<{ resultados?: Row[] }>(page.text)
    const hits = (data?.resultados ?? []).map(toHit).filter((hit): hit is BookHit => !!hit)
    if (!hits.length) return []
    const types = await identify(
      ctx,
      hits.map((hit) => hit.id),
    )
    return hits.filter((hit) => bookTypes.has(types.get(hit.id) ?? ''))
  },
  async lookup(ctx, id) {
    const libro = await libroFor(ctx, id).catch(() => null)
    if (!libro || !bookTypes.has(String(libro.tipo ?? ''))) return null
    return toHit(libro)
  },
  resolveMany,
  async resolve(ctx, hit) {
    const [deliveries] = await resolveMany(ctx, [hit])
    return deliveries
  },
}
