import type { Release } from '../cardigann'
import type { Context } from '../native/types'
import { cachedDeliveries, storeDeliveries } from './cache'
import { lastshelf } from './lastshelf'
import { manycopies } from './manycopies'
import { mapLimit } from './pool'
import type { BookAdapter, BookDelivery, BookHit, TorrentSelection } from './types'

export { resetBookCaches } from './cache'
export type { BookAdapter, BookDelivery, BookHit, TorrentSelection } from './types'

export const bookCategoryCode = 7020

export const bookAdapters: BookAdapter[] = [manycopies, lastshelf]
const byPlatform = new Map(bookAdapters.map((adapter) => ['bt:Book:1:' + adapter.id, adapter]))

export function bookAdapter(platform: string) {
  return byPlatform.get(platform)
}

export function isBookRelease(track: unknown): track is Release & { book: NonNullable<Release['book']> } {
  return !!track && typeof track === 'object' && 'book' in track && !!(track as Release).book
}

export function bookRelease(hit: BookHit, delivery?: BookDelivery): Release {
  const protocol = delivery?.protocol
  return {
    id: `${hit.id}#${protocol ?? 'probe'}`,
    title: hit.title,
    details: hit.details,
    download: undefined,
    magnet: delivery?.protocol === 'torrent' ? delivery.magnetUri : undefined,
    category: [bookCategoryCode],
    published: undefined,
    downloadVolumeFactor: undefined,
    uploadVolumeFactor: undefined,
    grabs: undefined,
    minimumRatio: undefined,
    minimumSeedTime: undefined,
    size: delivery?.size ?? hit.size,
    seeders: delivery?.protocol === 'torrent' ? delivery.seeders : undefined,
    leechers: undefined,
    book: {
      id: hit.id,
      authors: hit.authors,
      publisher: hit.publisher,
      year: hit.year,
      language: hit.language,
      format: hit.format,
      md5: hit.md5,
      isbn: hit.isbn,
    },
    ...(delivery?.protocol === 'torrent' && delivery.selection ? { selection: delivery.selection } : {}),
    ...(delivery?.protocol === 'http'
      ? {
          http: {
            url: delivery.url,
            fileName: delivery.fileName,
            contentType: delivery.contentType,
          },
        }
      : {}),
  }
}

export async function resolveBookDeliveries(
  platform: string,
  adapter: BookAdapter,
  ctx: Context,
  hits: BookHit[],
  fresh = false,
): Promise<BookDelivery[][]> {
  const results: (BookDelivery[] | undefined)[] = fresh
    ? hits.map(() => undefined)
    : await Promise.all(hits.map((hit) => cachedDeliveries(platform, hit.id)))
  const missing: number[] = []
  results.forEach((value, index) => {
    if (!value) missing.push(index)
  })
  if (missing.length) {
    const subset = missing.map((index) => hits[index])
    const lists = adapter.resolveMany
      ? await adapter.resolveMany(ctx, subset)
      : await mapLimit(subset, 4, (hit) => adapter.resolve(ctx, hit))
    for (let k = 0; k < missing.length; k++) {
      const index = missing[k]
      const value = lists[k] ?? []
      if (value.length) await storeDeliveries(platform, hits[index].id, value)
      results[index] = value
    }
  }
  return results.map((value) => value ?? [])
}

export function selectionAttributes(selection: TorrentSelection): [string, string][] {
  const entries: [string, string | number | undefined][] = [
    ['selectiontype', selection.type],
    ['fileindex', selection.fileIndex],
    ['md5', selection.md5],
    ['filename', selection.fileName],
  ]
  if (selection.type === 'range') {
    entries.push(
      ['offset', selection.offset],
      ['length', selection.length],
      ['archive', selection.archive],
      ['headerlength', selection.headerLength],
      ['offsetbase', selection.offsetBase],
      ['filepath', selection.filePath],
    )
  }
  return entries.filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])
}
