import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { searchSite } from '../cardigann'
import '../native'
import { bookContext } from './context'
import { bookAdapter, resetBookCaches, selectionAttributes } from './index'
import { lastshelf } from './lastshelf'
import { manycopies } from './manycopies'

const md5 = '4da134766d7eac4ef9e53b4f5a710f32'
const hash = '3851fc8664bfa4fd1c368cc961a3f79fc7be68c0'

beforeEach(() => resetBookCaches())
afterEach(() => vi.restoreAllMocks())

const json = (value: unknown, status = 200) => Response.json(value, { status })

test('[spec: books/manycopies] search returns book records and resolves an http link and a file selection', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/find') {
      expect(url.searchParams.get('group')).toBe('books')
      return json({
        rows: [
          {
            kind: 'book',
            key: `epub:${md5}`,
            title: 'Mémoires de Casanova - tome 6',
            author: 'CASANOVA',
            lang: 'fr',
            format: 'epub',
            bytes: 782697,
          },
          {
            kind: 'book',
            key: 'libgenrs:nonfiction:392',
            title: 'Physical chemistry of surfaces',
            author: 'Adamson',
            lang: 'English',
            format: 'djvu',
            bytes: 10054582,
          },
          {
            kind: 'book',
            key: 'bundle:21733646',
            title: '三体全集',
            author: '刘慈欣',
            lang: 'zh',
            format: 'epub',
            bytes: 1428636,
          },
        ],
      })
    }
    if (url.pathname.endsWith('/e4d.json')) return json({ [md5]: [hash, 83367361227, 21520, 6942, '11006448', 782697] })
    if (url.pathname.endsWith('/0.json'))
      return json({ hash, files: { '392': [957, 'f5d731fc6ed5f095c530da0c28c040ad', 10054582] } })
    return new Response('missing', { status: 404 })
  })
  const ctx = bookContext(manycopies, 'three body')
  const hits = await manycopies.search(ctx)
  expect(hits.map((hit) => hit.id)).toEqual([`epub:${md5}`, 'libgenrs:nonfiction:392', 'bundle:21733646'])
  const [epub, libgen, bundle] = await manycopies.resolveMany!(ctx, hits)
  expect(epub).toEqual([
    {
      protocol: 'http',
      url: `https://swarm.manycopies.org/download/epub%3A${md5}`,
      fileName: 'Mémoires de Casanova - tome 6.epub',
      size: 782697,
    },
    {
      protocol: 'torrent',
      infoHash: hash,
      magnetUri: `magnet:?xt=urn:btih:${hash}&so=6942`,
      size: 782697,
      selection: { type: 'file', fileIndex: 6942, md5 },
    },
  ])
  expect(libgen[1]).toMatchObject({
    protocol: 'torrent',
    infoHash: hash,
    magnetUri: `magnet:?xt=urn:btih:${hash}&so=957`,
    selection: { type: 'file', fileIndex: 957, md5: 'f5d731fc6ed5f095c530da0c28c040ad' },
  })
  expect(bundle).toHaveLength(1)
  expect(bundle[0]).toMatchObject({ protocol: 'http', url: 'https://swarm.manycopies.org/download/bundle%3A21733646' })
  expect(upstream).toHaveBeenCalled()
  expect(new Headers(upstream.mock.calls[0][1]?.headers).get('user-agent')).toContain('NabMux/1.0')
})

test('[spec: books/lastshelf-file] a loose file is selected by its checksum', async () => {
  const loose = '5ae9536a048e0b7feab1813f14772dbc'
  const missing = '94cadb295b7a28fb5533f7a5623b6d2b'
  const looseHash = '841ed00023a7b4856fa26ad275041d2baafc34ba'
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/buscar') {
      expect(new Headers(init?.headers).get('user-agent')).toBe('LastShelf/1.5.2')
      return json({
        resultados: [
          {
            md5: loose,
            titulo: 'Three Body Problem',
            autor: 'Writer',
            idiomas: 'en',
            extension: 'lit',
            tamano: 157261,
          },
          { md5: missing, titulo: 'No torrent', autor: 'None', idiomas: 'en', extension: 'pdf', tamano: 100 },
        ],
      })
    }
    if (url.pathname === '/api/identify' && (init?.method ?? 'GET') === 'POST')
      return json({
        [loose]: { md5: loose, tipo: 'book_fiction' },
        [missing]: { md5: missing, tipo: 'book_unknown' },
      })
    if (url.pathname === `/api/libro/${loose}`)
      return json({
        md5: loose,
        titulo: 'Three Body Problem',
        tipo: 'book_fiction',
        solo_contenedor: false,
        en_torrent: true,
        tamano: 157261,
        torrents: [
          {
            btih: looseHash,
            magnet: `magnet:?xt=urn:btih:${looseHash}&dn=f_92000`,
            seeders: 4,
            tamano: 573159888,
            contenedor: false,
          },
        ],
      })
    if (url.pathname === `/api/libro/${missing}`)
      return json({ md5: missing, titulo: 'No torrent', tipo: 'book_unknown', en_torrent: false })
    return new Response('missing', { status: 404 })
  })
  const ctx = bookContext(lastshelf, 'three body')
  const hits = await lastshelf.search(ctx)
  expect(hits.map((hit) => hit.id)).toEqual([loose, missing])
  const [looseList, missingList] = await lastshelf.resolveMany!(ctx, hits)
  expect(looseList).toEqual([
    {
      protocol: 'torrent',
      infoHash: looseHash,
      magnetUri: `magnet:?xt=urn:btih:${looseHash}&dn=f_92000`,
      seeders: 4,
      size: 157261,
      selection: { type: 'file', md5: loose },
    },
  ])
  expect(missingList).toEqual([])
})

test('[spec: books/lastshelf-range] an archive member carries its byte range', async () => {
  const inside = '853d1bc260f50b98e862a87f151119c1'
  const unlocated = '491c97018505724a3187ffdd08800ce7'
  const insideHash = '5985650c146e0ed3e2ebd722fbeadf0c51f59568'
  let plans = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    if (url.pathname === '/api/buscar')
      return json({
        resultados: [
          {
            md5: inside,
            titulo: 'Nuclear reactions',
            autor: 'Editor',
            idiomas: 'en',
            extension: 'pdf',
            tamano: 36049808,
          },
          {
            md5: unlocated,
            titulo: 'Unlocated article',
            autor: 'Editor',
            idiomas: 'en',
            extension: 'pdf',
            tamano: 100,
          },
        ],
      })
    if (url.pathname === '/api/identify' && method === 'POST')
      return json({
        [inside]: { md5: inside, tipo: 'book_unknown' },
        [unlocated]: { md5: unlocated, tipo: 'book_unknown' },
      })
    if (url.pathname === `/api/libro/${inside}`)
      return json({
        md5: inside,
        titulo: 'Nuclear reactions',
        tipo: 'book_unknown',
        solo_contenedor: true,
        en_torrent: true,
        tamano: 36049808,
        torrents: [
          {
            btih: insideHash,
            magnet: `magnet:?xt=urn:btih:${insideHash}`,
            seeders: 11,
            tamano: 1703051479040,
            contenedor: true,
          },
        ],
      })
    if (url.pathname === `/api/libro/${unlocated}`)
      return json({
        md5: unlocated,
        titulo: 'Unlocated article',
        tipo: 'book_unknown',
        solo_contenedor: true,
        en_torrent: true,
        tamano: 100,
        torrents: [{ btih: insideHash, magnet: `magnet:?xt=urn:btih:${insideHash}`, seeders: 1, contenedor: true }],
      })
    if (url.pathname === '/api/plan' && method === 'POST') {
      plans++
      const body = JSON.parse(String(init?.body ?? '{}')) as { reglas?: { siempre?: { md5?: string[] }[] } }
      expect(body.reglas?.siempre?.[0]?.md5).toEqual([inside, unlocated])
      return json({ trabajo: 'job1' })
    }
    if (url.pathname === '/api/job/job1')
      return json({
        estado: 'listo',
        resultado: {
          torrents: [
            {
              btih: insideHash,
              magnet: `magnet:?xt=urn:btih:${insideHash}`,
              seeders: 11,
              libros: [
                {
                  md5: inside,
                  inicio: 311744969728,
                  fin: null,
                  cab: null,
                  tipo: 'tar',
                  global: false,
                  tam: 36049808,
                  nombre_original: 'nuclearreactions0000inte.pdf',
                },
              ],
            },
          ],
        },
      })
    return new Response('missing', { status: 404 })
  })
  const ctx = bookContext(lastshelf, 'three body')
  const hits = await lastshelf.search(ctx)
  const [insideList, unlocatedList] = await lastshelf.resolveMany!(ctx, hits)
  expect(insideList).toEqual([
    {
      protocol: 'torrent',
      infoHash: insideHash,
      magnetUri: `magnet:?xt=urn:btih:${insideHash}`,
      seeders: 11,
      size: 36049808,
      selection: {
        type: 'range',
        offset: 311744969728,
        length: 36049808,
        offsetBase: 'file',
        archive: 'tar',
        fileName: 'nuclearreactions0000inte.pdf',
        md5: inside,
      },
    },
  ])
  expect(unlocatedList).toEqual([])
  const again = await lastshelf.resolveMany!(ctx, hits)
  expect(again[0]).toEqual(insideList)
  expect(plans).toBe(1)
})

test('[spec: books/search] a book platform is searched as a tracker and returns its releases', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'swarm.manycopies.org' && url.pathname === '/find')
      return json({
        rows: [{ kind: 'book', key: `epub:${md5}`, title: 'Book', format: 'epub', bytes: 10 }],
      })
    if (url.hostname === 'swarm.manycopies.org' && url.pathname.endsWith('/e4d.json'))
      return json({ [md5]: [hash, 100, 10, 3, '1', 10] })
    return new Response('missing', { status: 404 })
  })
  expect(bookAdapter('bt:Book:1:manycopies')).toBe(manycopies)
  const probe = await searchSite('bt:Book:1:manycopies', 'book', [], true)
  expect(probe).toHaveLength(1)
  const releases = await searchSite('bt:Book:1:manycopies', 'book')
  expect(releases.map((release) => release.id)).toEqual([`epub:${md5}#http`, `epub:${md5}#torrent`])
  expect(releases[0]).toMatchObject({ http: { url: `https://swarm.manycopies.org/download/epub%3A${md5}` } })
  expect(releases[1]).toMatchObject({
    magnet: `magnet:?xt=urn:btih:${hash}&so=3`,
    selection: { type: 'file', fileIndex: 3, md5 },
  })
  expect(await searchSite('bt:Book:1:manycopies', 'book', [3030])).toEqual([])
})

test('[spec: books/selection] torznab attributes name every part of a selection', () => {
  expect(selectionAttributes({ type: 'file', fileIndex: 6942, md5 })).toEqual([
    ['selectiontype', 'file'],
    ['fileindex', '6942'],
    ['md5', md5],
  ])
  expect(
    selectionAttributes({
      type: 'range',
      offset: 311744969728,
      length: 36049808,
      offsetBase: 'file',
      archive: 'tar',
      headerLength: 512,
      fileName: 'book.pdf',
    }),
  ).toEqual([
    ['selectiontype', 'range'],
    ['filename', 'book.pdf'],
    ['offset', '311744969728'],
    ['length', '36049808'],
    ['archive', 'tar'],
    ['headerlength', '512'],
    ['offsetbase', 'file'],
  ])
})

test('[spec: books/lastshelf-failure] a plan the source refuses does not hide its other books', async () => {
  const loose = '5ae9536a048e0b7feab1813f14772dbc'
  const inside = '853d1bc260f50b98e862a87f151119c1'
  const looseHash = '841ed00023a7b4856fa26ad275041d2baafc34ba'
  const insideHash = '5985650c146e0ed3e2ebd722fbeadf0c51f59568'
  let planStatus = 429
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    if (url.pathname === '/api/buscar') {
      const q = url.searchParams.get('q') ?? ''
      const rows = [
        { md5: loose, titulo: 'Loose book', idiomas: 'en', extension: 'lit', tamano: 157261 },
        { md5: inside, titulo: 'Archive book', idiomas: 'en', extension: 'pdf', tamano: 36049808 },
      ]
      return json({ resultados: q.includes('only') ? rows.slice(1) : rows })
    }
    if (url.pathname === '/api/identify' && method === 'POST')
      return json({
        [loose]: { md5: loose, tipo: 'book_fiction' },
        [inside]: { md5: inside, tipo: 'book_unknown' },
      })
    if (url.pathname === `/api/libro/${loose}`)
      return json({
        md5: loose,
        titulo: 'Loose book',
        tipo: 'book_fiction',
        solo_contenedor: false,
        en_torrent: true,
        tamano: 157261,
        torrents: [{ btih: looseHash, magnet: `magnet:?xt=urn:btih:${looseHash}`.replace('btih', 'btih'), seeders: 4 }],
      })
    if (url.pathname === `/api/libro/${inside}`)
      return json({
        md5: inside,
        titulo: 'Archive book',
        tipo: 'book_unknown',
        solo_contenedor: true,
        en_torrent: true,
        tamano: 36049808,
        torrents: [{ btih: insideHash, magnet: `magnet:?xt=urn:btih:${insideHash}`, seeders: 11, contenedor: true }],
      })
    if (url.pathname === '/api/plan' && method === 'POST')
      return planStatus === 200 ? json({ trabajo: 'job1' }) : json({ error: 'too many requests' }, planStatus)
    if (url.pathname === '/api/job/job1')
      return json({
        estado: 'listo',
        resultado: {
          torrents: [
            {
              btih: insideHash,
              magnet: `magnet:?xt=urn:btih:${insideHash}`,
              seeders: 11,
              libros: [{ md5: inside, inicio: 311744969728, tam: 36049808, tipo: 'tar', global: false }],
            },
          ],
        },
      })
    return new Response('missing', { status: 404 })
  })
  const partial = await searchSite('bt:Book:1:lastshelf', 'three body')
  expect(partial.map((release) => release.selection?.type)).toEqual(['file'])
  await expect(searchSite('bt:Book:1:lastshelf', 'only archive')).rejects.toThrow('Book source answered 429')
  planStatus = 200
  const releases = await searchSite('bt:Book:1:lastshelf', 'only archive')
  expect(releases).toHaveLength(1)
  expect(releases[0].selection).toMatchObject({ type: 'range', offset: 311744969728, length: 36049808 })
  expect(upstream).toHaveBeenCalled()
}, 15000)

test('[spec: books/book-types] only books are offered from a source that also holds papers', async () => {
  const book = '5ae9536a048e0b7feab1813f14772dbc'
  const paper = '491c97018505724a3187ffdd08800ce7'
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/buscar')
      return json({
        resultados: [
          { md5: book, titulo: 'Three Body Problem', autor: 'Writer', extension: 'lit', tamano: 157261 },
          { md5: paper, titulo: 'Three body problem in journals', autor: 'Researcher', extension: 'pdf', tamano: 1000 },
        ],
      })
    if (url.pathname === '/api/identify' && (init?.method ?? 'GET') === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { claves?: string[] }
      expect(body.claves).toEqual([book, paper])
      return json({
        [book]: { md5: book, tipo: 'book_fiction' },
        [paper]: { md5: paper, tipo: 'journal_article' },
      })
    }
    if (url.pathname === `/api/libro/${paper}`)
      return json({ md5: paper, titulo: 'Three body problem in journals', tipo: 'journal_article', en_torrent: true })
    if (url.pathname === `/api/libro/${book}`)
      return json({ md5: book, titulo: 'Three Body Problem', tipo: 'book_fiction', en_torrent: true })
    return new Response('missing', { status: 404 })
  })
  const ctx = bookContext(lastshelf, 'three body')
  const hits = await lastshelf.search(ctx)
  expect(hits.map((hit) => hit.id)).toEqual([book])
  expect(await lastshelf.lookup!(ctx, paper)).toBeNull()
  expect((await lastshelf.lookup!(ctx, book))?.id).toBe(book)
})
