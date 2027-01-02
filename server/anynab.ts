import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { brand, repository } from '../shared/brand'
import { driveNames } from '../shared/drives'
import { allows, type C, digest, type Env, open, type Protocol, protocols, seal } from './auth'
import { bookAdapter, bookRelease, isBookRelease, resolveBookDeliveries } from './books'
import { bookContext } from './books/context'
import { site, type Release as TrackerRelease } from './cardigann'
import { music } from './definitions'
import { localeOf } from './i18n'
import { instance, publishedAt } from './indexers'
import { withExit } from './network'
import { type Match, matches, reread, verifiedShare } from './search'
import { confirmed } from './share-check'
import { musicCategory } from './source-order'
import { channelPost, drives } from './telegram'
import { allProtocols, categories, enabled, type Kind, kindNames, type Query, routedKinds, serves } from './torznab'
import { torrentLink, trackLink } from './tracks'

export const apiVersion = '2026-12-20'
const linkLifetime = 900000
const searches: Record<Kind, string[]> = {
  movie: ['q', 'title', 'year'],
  tv: ['q', 'title', 'season', 'episode'],
  album: ['q', 'artist', 'album'],
  song: ['q', 'artist', 'track'],
  ebook: ['q', 'title', 'author', 'isbn'],
  audiobook: ['q', 'title', 'author'],
}
const described = ['title', 'year', 'season', 'episode', 'artist', 'album', 'track', 'author']
const identifiers = ['imdbId', 'tmdbId', 'tvdbId', 'musicbrainzReleaseGroupId', 'musicbrainzRecordingId', 'isbn']
const media = [2000, 5000, 3000, 7000]
const aliasLimit = 3
const shareKinds: Kind[] = ['movie', 'tv']

export const anynab = new Hono<Env>()
anynab.use('*', async (c, next) => {
  const version = c.req.header('API-Version')
  if (version !== undefined && version !== apiVersion) throw new HTTPException(400)
  await next()
})

// [spec: anynab/manifest]
anynab.get('/manifest', async (c) => {
  const allowed = c.get('protocols') ? allProtocols(c) : [...protocols]
  const { instances } = await enabled(c, { protocols: allowed })
  const kinds = routedKinds(instances.map((row) => ({ platform: row.platform, categories: categories(row.platform) })))
  const served = allowed.filter((protocol) => instances.some((row) => serves(row.platform, protocol)))
  const instanceId = (await digest(`anynab:${c.env.MASTER_KEY}`))
    .replace(/[^a-z0-9]/gi, '')
    .slice(0, 10)
    .toLowerCase()
  return c.json({
    id: `com.github.bonaysoft.nabmux.${instanceId}`,
    name: brand,
    version: '1.0.0',
    description: 'Music platforms, trackers and Telegram channels',
    homepage: repository,
    apiVersions: [apiVersion],
    auth: 'bearer',
    config: [],
    protocols: served,
    ...(served.includes('cloudshare') && {
      shares: { providers: [...drives].map((id) => ({ id, name: driveNames[localeOf(c)][id] })) },
    }),
    searches: Object.fromEntries(
      kinds.map((kind) => [
        kind,
        served.includes('cloudshare') && shareKinds.includes(kind) ? [...searches[kind], 'provider'] : searches[kind],
      ]),
    ),
    reach: 'aggregator',
    releaseLookup: true,
  })
})

const text = (c: C, key: string) => z.string().trim().max(160).optional().parse(c.req.query(key)) || undefined
const number = (c: C, key: string, digits: number) =>
  z
    .string()
    .regex(new RegExp(`^\\d{1,${digits}}$`))
    .transform(Number)
    .optional()
    .parse(c.req.query(key))
const words = (...parts: (string | number | undefined)[]) => parts.filter(Boolean).join(' ')

function search(c: C) {
  const kind = z.enum(kindNames).optional().parse(c.req.query('kind'))
  if (!kind && [...described, ...identifiers].some((key) => c.req.query(key) !== undefined))
    throw new HTTPException(400)
  const listed = new Set(kind ? searches[kind] : ['q'])
  const read = (key: string) => (listed.has(key) ? text(c, key) : undefined)
  const q = read('q')
  const [artist, author, isbn] = ['artist', 'author', 'isbn'].map(read)
  const names = (key: string) => {
    if (!listed.has(key)) return []
    const given = (c.req.queries(key) ?? []).map((value) => z.string().trim().max(160).parse(value)).filter(Boolean)
    return given
      .filter((name, i) => given.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === i)
      .slice(0, aliasLimit)
  }
  const [titles, albums, tracks] = ['title', 'album', 'track'].map(names)
  const year = listed.has('year') ? number(c, 'year', 4) : undefined
  const season = listed.has('season') ? number(c, 'season', 4) : undefined
  const ep = listed.has('episode') ? number(c, 'episode', 4) : undefined
  const list = (key: string) =>
    z
      .string()
      .regex(/^[a-z0-9]+(,[a-z0-9]+)*$/)
      .optional()
      .parse(c.req.query(key))
      ?.split(',')
  const requested = list('protocol')
  const providers = list('provider')
  const allowed = allProtocols(c).filter((protocol) => !requested || requested.includes(protocol))
  const base = { cat: [] as number[], wholeAlbums: false, protocols: allowed, providers }
  const [title = q, ...otherTitles] = titles
  const [album, ...otherAlbums] = albums
  const [track, ...otherTracks] = tracks
  const query: Query =
    kind === 'movie'
      ? { ...base, mode: 'movie', q: words(title), year, aliases: otherTitles.map((name) => ({ q: name })) }
      : kind === 'tv'
        ? { ...base, mode: 'tvsearch', q: words(title), season, ep, aliases: otherTitles.map((name) => ({ q: name })) }
        : kind === 'album'
          ? {
              ...base,
              mode: 'music',
              q: words(artist, album) || words(q),
              artist,
              album,
              wholeAlbums: true,
              aliases: otherAlbums.map((name) => ({ q: words(artist, name), album: name })),
            }
          : kind === 'song'
            ? {
                ...base,
                mode: 'music',
                q: words(artist, track) || words(q),
                artist,
                track,
                aliases: otherTracks.map((name) => ({ q: words(artist, name), track: name })),
              }
            : kind === 'ebook' || kind === 'audiobook'
              ? {
                  ...base,
                  mode: 'book',
                  q: words(title, author) || words(isbn),
                  cat: kind === 'audiobook' ? [3030] : [],
                  aliases: otherTitles.map((name) => ({ q: words(name, author) })),
                }
              : { ...base, mode: 'search', q: words(q), cat: media }
  return { kind, query }
}

function kindOf(codes: number[]): Kind | undefined {
  for (const code of codes) {
    if (code === 3030) return 'audiobook'
    if (musicCategory(code)) return 'album'
    const group = Math.floor(code / 1000)
    if (group === 2) return 'movie'
    if (group === 5) return 'tv'
    if (group === 7) return 'ebook'
  }
}

const qualities = ['lossless', 'exhigh', 'standard'] as const
// [spec: anynab/release-id]
const state = z.union([
  z.tuple([z.literal('torrent'), z.string(), z.enum(kindNames), z.string(), z.string()]),
  z.tuple([z.literal('telegram'), z.string(), z.enum(kindNames), z.number(), z.string()]),
  z.tuple([z.literal('http'), z.string(), z.enum(kindNames), z.string(), z.enum(qualities), z.string()]),
  z.tuple([z.literal('book'), z.string(), z.enum(kindNames), z.string(), z.enum(['torrent', 'http'])]),
])
type State = z.infer<typeof state>
const idLimit = 512
const nonceAndDot = 17
const tagBytes = 16
const encodedLength = (bytes: number) => Math.ceil((bytes * 4) / 3)
const fits = (value: State) =>
  nonceAndDot + encodedLength(new TextEncoder().encode(JSON.stringify(value)).length + tagBytes) <= idLimit
function bounded(make: (terms: string) => State, ...candidates: string[]) {
  for (const terms of candidates) if (fits(make(terms))) return make(terms)
  const chars = [...(candidates.at(-1) ?? '')]
  while (chars.length && !fits(make(chars.join('')))) chars.pop()
  const cut = chars.join('')
  return make(/\s/.test(cut) ? cut.replace(/\s+\S*$/, '') : cut)
}
const torrentKey = async (release: TrackerRelease) =>
  /[?&]xt=urn:btih:([a-z0-9]+)/i.exec(release.magnet ?? '')?.[1].toLowerCase() ?? (await digest(release.id))
const postNumber = (details?: string) => Number(/\/(\d{1,12})$/.exec(details ?? '')?.[1] ?? 0)
const trackSearches = new Set(['netease', 'qqmusic', 'kuwo'])
const songTerms = (track: { artists: string[]; title: string }) => words(track.artists.join(' '), track.title)
const formats = { lossless: 'FLAC', exhigh: 'MP3 320', standard: 'MP3' } as const
const levels = { lossless: 'lossless', exhigh: 'high', standard: 'standard' } as const
const releaseScope = 'anynab-release'
const infoHash = (uri?: string) => /[?&]xt=urn:btih:([a-f0-9]{40})(?:&|$)/i.exec(uri ?? '')?.[1]?.toLowerCase()
const workTitle = (title: string) =>
  title
    .replace(/[._]+/g, ' ')
    .replace(/^(?:\s*(?:\[[^\]]*\]|【[^】]*】))+/, '')
    .split(/[([【]|\b(?:19|20)\d{2}\b|\b\d{3,4}p\b|\bS\d{1,2}(?:E\d{1,3})?\b/i)[0]
    .replace(/[\s-]+$/, '')
    .trim()
const iso = (date?: string) => (date && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : undefined)

async function present(c: C, hit: Match, wanted: Kind | undefined) {
  const { source: sourceId, platform, generation, revision, track } = hit
  const source = { id: sourceId, ...publishedAt(platform, localeOf(c)) }
  const expiresAt = () => new Date(Date.now() + linkLifetime).toISOString()
  if (isBookRelease(track)) {
    const kind = wanted ?? 'ebook'
    const protocol = track.http ? 'http' : 'torrent'
    if (!track.http && !track.magnet) return []
    const id = await seal(c, releaseScope, ['book', sourceId, kind, track.book.id, protocol] as State, true)
    const common = {
      id,
      title: track.title,
      kind,
      size: track.size,
      publishedAt: iso(track.published),
      source,
      infoUrl: track.details,
      ...(track.book.isbn && { subject: { isbn: track.book.isbn } }),
    }
    if (protocol === 'http')
      return [
        {
          ...common,
          protocol: 'http',
          file: {
            url: track.http!.url,
            contentType: track.http!.contentType,
            fileName: track.http!.fileName,
          },
        },
      ]
    return [
      {
        ...common,
        protocol: 'torrent',
        torrent: {
          magnetUri: track.magnet,
          infoHash: infoHash(track.magnet),
          seeders: track.seeders,
          ...(track.selection && { selection: track.selection }),
        },
      },
    ]
  }
  if ('delivery' in track) {
    const kind = wanted ?? kindOf(track.category)
    if (!kind) return []
    const id = await seal(
      c,
      releaseScope,
      bounded(() => ['telegram', sourceId, kind, postNumber(track.details), track.id]),
      true,
    )
    const common = { id, title: track.title, kind, publishedAt: iso(track.published), source, infoUrl: track.details }
    if (track.delivery === 'magnet')
      return [
        {
          ...common,
          protocol: 'torrent',
          torrent: { magnetUri: track.url, infoHash: infoHash(track.url) },
        },
      ]
    const share = verifiedShare(track, hit.share)
    return [
      {
        ...common,
        protocol: 'cloudshare',
        title: share.title,
        size: share.size,
        expiresAt: share.expiresAt,
        share: {
          provider: share.provider,
          url: share.url,
          passcode: share.passcode,
          name: share.shareName,
          shareKind: share.shareKind,
          files: share.files,
          verifiedAt: share.verifiedAt,
        },
      },
    ]
  }
  if (!('artists' in track)) {
    const kind = wanted ?? kindOf(track.category)
    if (!kind) return []
    const key = await torrentKey(track)
    const id = bounded((terms) => ['torrent', sourceId, kind, key, terms], track.title, workTitle(track.title))
    return [
      {
        id: await seal(c, releaseScope, id, true),
        protocol: 'torrent',
        title: track.title,
        kind,
        size: track.size,
        publishedAt: iso(track.published),
        source,
        infoUrl: track.details,
        expiresAt: expiresAt(),
        requiresAction: site(platform).action,
        torrent: {
          magnetUri: track.magnet,
          torrentUrl: await torrentLink(c, sourceId, generation, revision, platform, track),
          infoHash: infoHash(track.magnet),
          seeders: track.seeders,
          leechers: track.leechers,
          grabs: track.grabs,
          downloadFactor: track.downloadVolumeFactor,
          uploadFactor: track.uploadVolumeFactor,
          minimumRatio: track.minimumRatio,
          minimumSeedSeconds: track.minimumSeedTime,
        },
      },
    ]
  }
  const offered = track.qualities ?? music(platform).qualities
  const artists = track.artists.join(', ')
  return Promise.all(
    qualities
      .filter((quality) => offered.includes(quality))
      .map(async (quality) => ({
        id: await seal(
          c,
          releaseScope,
          bounded((terms) => ['http', sourceId, 'song', track.id, quality, terms], songTerms(track), track.title),
          true,
        ),
        protocol: 'http',
        title: `${[artists, track.title].filter(Boolean).join(' - ')} [${track.verified?.extension.toUpperCase() ?? formats[quality]}]`,
        kind: 'song',
        size: track.verified?.contentLength ?? undefined,
        source,
        expiresAt: expiresAt(),
        file: {
          url: await trackLink(c, sourceId, generation, revision, track, quality),
          contentType: track.verified?.contentType ?? (quality === 'lossless' ? 'audio/flac' : 'audio/mpeg'),
          fileName: track.verified && `${track.title}.${track.verified.extension}`,
          quality: levels[quality],
          durationMs: track.durationMs,
        },
      })),
  )
}

// [spec: anynab/pages]
anynab.get('/releases', async (c) => {
  const { kind, query } = search(c)
  const fingerprint = await digest(JSON.stringify([kind, query]))
  const cursor = c.req.query('cursor')
  let batch = 0
  if (cursor) {
    const page = await open<{ batch: number; search: string; exp: number }>(c, 'anynab-cursor', cursor).catch(() => {
      throw new HTTPException(400)
    })
    if (page.search !== fingerprint || page.exp <= Date.now()) throw new HTTPException(400)
    batch = page.batch
  }
  const { hits, failedPlatforms, next } = await matches(c, { ...query, batch })
  const items = (await Promise.all(hits.map((hit) => present(c, hit, kind)))).flat()
  const pagination: { nextCursor?: string } = {}
  if (next !== undefined) {
    pagination.nextCursor = await seal(c, 'anynab-cursor', {
      batch: next,
      search: fingerprint,
      exp: Date.now() + linkLifetime,
    })
    const url = URL.parse(c.req.url)
    if (url) {
      url.searchParams.set('cursor', pagination.nextCursor)
      c.header('Link', `<${url.href}>; rel="next"`)
    }
  }
  const locale = localeOf(c)
  return c.json({
    items,
    pagination,
    failedSources: [...new Set(failedPlatforms.map((platform) => publishedAt(platform, locale).name))],
  })
})

// [spec: anynab/lookup]
anynab.get('/releases/:releaseId', async (c) => {
  const releaseId = c.req.param('releaseId')
  if (releaseId.length > idLimit) throw new HTTPException(404)
  const parsed = state.safeParse(await open(c, releaseScope, releaseId).catch(() => undefined))
  if (!parsed.success) throw new HTTPException(404)
  const found = parsed.data
  const [, sourceId, kind] = found
  const row = await instance(c, sourceId)
  if (found[0] === 'book') {
    const [, , , bookId, requested] = found
    if (row.status !== 'enabled' || !serves(row.platform, requested) || !allows(c, requested))
      throw new HTTPException(404)
    const adapter = bookAdapter(row.platform)
    if (!adapter) throw new HTTPException(404)
    const ctx = bookContext(adapter, bookId)
    const listed = adapter.lookup
      ? await withExit(c, row.exit_name, () => adapter.lookup!(ctx, bookId), row.revision)
      : undefined
    if (!listed) throw new HTTPException(404)
    const deliveries = await withExit(
      c,
      row.exit_name,
      () => resolveBookDeliveries(row.platform, adapter, ctx, [listed], true),
      row.revision,
    )
    const delivery = (deliveries[0] ?? []).find((item) => item.protocol === requested)
    if (!delivery) throw new HTTPException(404)
    const [release] = await present(
      c,
      {
        source: row.id,
        platform: row.platform,
        generation: row.generation,
        revision: row.revision,
        track: bookRelease(listed, delivery),
      },
      kind,
    )
    if (!release) throw new HTTPException(404)
    return c.json({ ...release, id: releaseId })
  }
  const protocol: Protocol =
    found[0] === 'http' ? 'http' : found[0] === 'torrent' || found[4].startsWith('magnet:') ? 'torrent' : 'cloudshare'
  if (row.status !== 'enabled' || !serves(row.platform, protocol) || !allows(c, protocol)) throw new HTTPException(404)
  const hit: Omit<Match, 'track'> = {
    source: row.id,
    platform: row.platform,
    generation: row.generation,
    revision: row.revision,
  }
  const search = (q: string) =>
    reread(c, row, { mode: 'search', q, cat: [], wholeAlbums: false, protocols: [protocol] })
  let track: Match['track'] | undefined
  if (found[0] === 'torrent') {
    const [, , , key, terms] = found
    for (const q of new Set([terms, words(...terms.split(/[^\p{L}\p{N}]+/u)), workTitle(terms)])) {
      if (!q || track) continue
      const listed: TrackerRelease[] = []
      for (const { track: item } of await search(q))
        if (!('artists' in item) && !('delivery' in item) && (await torrentKey(item)) === key) listed.push(item)
      track = listed.find((item) => item.title.startsWith(terms)) ?? listed[0]
    }
  }
  if (found[0] === 'telegram') {
    const [, , , post, ref] = found
    const posts = await withExit(c, row.exit_name, () => channelPost(row.platform, post), row.revision)
    const listed = posts.find((item) => item.id === ref)
    if (listed?.delivery === 'cloudshare') {
      const share = await withExit(c, row.exit_name, () => confirmed(listed, 12000), row.revision)
      if (!share) throw new HTTPException(404)
      hit.share = share
    }
    track = listed
  }
  if (found[0] === 'http') {
    const [, , , trackId, quality, terms] = found
    let listed: Match['track'] | undefined
    for (const q of [terms, trackSearches.has(row.platform) && `${row.platform}:track:${trackId}`]) {
      if (!q || listed) continue
      listed = (await search(q)).map((match) => match.track).find((t) => 'artists' in t && t.id === trackId)
    }
    const offered: string[] = (listed && 'artists' in listed && listed.qualities) || music(row.platform).qualities
    if (listed && 'artists' in listed) track = { ...listed, qualities: offered.includes(quality) ? [quality] : [] }
  }
  if (!track) throw new HTTPException(404)
  const [release] = await present(c, { ...hit, track }, kind)
  if (!release) throw new HTTPException(404)
  return c.json({ ...release, id: releaseId })
})
