import type { Context } from '../native/types'
import { mapLimit } from './pool'
import type { BookAdapter, BookDelivery, BookHit, TorrentSelection } from './types'

const base = 'https://catalog.thelastshelf.org/'
const homepage = 'https://thelastshelf.org/'
const jobAttempts = 20
const jobInterval = 500

type Row = {
  md5?: string
  titulo?: string
  autor?: string
  editorial?: string
  anio?: string
  idiomas?: string
  extension?: string
  tamano?: number
}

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
  if (!job) return []
  for (let i = 0; i < jobAttempts; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, jobInterval))
    const state = parse<{ estado?: string; resultado?: { torrents?: PlanTorrent[] } }>(
      (await ctx.request(`api/job/${encodeURIComponent(job)}`)).text,
    )
    if (state?.estado === 'listo') return state.resultado?.torrents ?? []
    if (state?.estado === 'error') return []
  }
  return []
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
  const libros = await mapLimit(hits, 2, async (hit) => {
    const value = await libroFor(ctx, hit.id).catch(() => null)
    await new Promise((resolve) => setTimeout(resolve, 40))
    return value
  })
  const containers = hits
    .map((hit, i) => ({ hit, libro: libros[i] }))
    .filter(({ libro }) => libro?.solo_contenedor && libro.en_torrent)
    .map(({ hit }) => hit.md5 ?? hit.id)
  const planned = new Map<string, { torrent: PlanTorrent; book: PlanBook }>()
  for (const torrent of await planTorrents(ctx, [...new Set(containers)]).catch(() => [])) {
    for (const book of torrent.libros ?? []) {
      const md5 = String(book.md5 ?? '')
        .trim()
        .toLowerCase()
      if (md5) planned.set(md5, { torrent, book })
    }
  }
  return hits.map((hit, i) => {
    const libro = libros[i]
    if (!libro?.en_torrent) return []
    const md5 = hit.md5 ?? hit.id
    if (libro.solo_contenedor) {
      const entry = planned.get(md5)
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
    }
    const torrent = (libro.torrents ?? []).find((item) => !item.obsoleto) ?? libro.torrents?.[0]
    if (!torrent) return []
    const delivery = torrentDelivery(torrent.btih, torrent.magnet, torrent.seeders, libro.tamano ?? hit.size, {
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
    return (data?.resultados ?? []).map(toHit).filter((hit): hit is BookHit => !!hit)
  },
  async lookup(ctx, id) {
    const libro = await libroFor(ctx, id).catch(() => null)
    return libro ? toHit(libro) : null
  },
  resolveMany,
  async resolve(ctx, hit) {
    const [deliveries] = await resolveMany(ctx, [hit])
    return deliveries
  },
}
