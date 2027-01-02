import type { Context } from '../native/types'

export type TorrentSelection =
  | { type: 'file'; fileIndex?: number; md5?: string; fileName?: string }
  | {
      type: 'range'
      offset: number
      length: number
      offsetBase?: 'file' | 'torrent'
      archive?: string
      headerLength?: number
      fileIndex?: number
      filePath?: string
      fileName?: string
      md5?: string
    }

export type BookHit = {
  id: string
  title: string
  authors?: string
  publisher?: string
  year?: string
  language?: string
  format?: string
  size?: number
  md5?: string
  isbn?: string
  details?: string
}

export type BookMeta = {
  id: string
  authors?: string
  publisher?: string
  year?: string
  language?: string
  format?: string
  md5?: string
  isbn?: string
}

export type BookDelivery =
  | { protocol: 'http'; url: string; fileName?: string; contentType?: string; size?: number }
  | {
      protocol: 'torrent'
      infoHash: string
      magnetUri: string
      size?: number
      seeders?: number
      selection?: TorrentSelection
    }

export type BookAdapter = {
  id: string
  name: string
  base: string
  homepage: string
  probe: string
  protocols: ('torrent' | 'http')[]
  headers?: Record<string, string>
  search: (ctx: Context) => Promise<BookHit[]>
  lookup?: (ctx: Context, id: string) => Promise<BookHit | null>
  resolve: (ctx: Context, hit: BookHit) => Promise<BookDelivery[]>
  resolveMany?: (ctx: Context, hits: BookHit[]) => Promise<BookDelivery[][]>
}
