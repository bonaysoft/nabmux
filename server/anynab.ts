import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { brand, repository } from '../shared/brand'
import { driveNames } from '../shared/drives'
import { allows, type C, digest, type Env, open, type Protocol, protocols, seal } from './auth'
import { site, type Release as TrackerRelease } from './cardigann'
import { music } from './definitions'
import { localeOf } from './i18n'
import { instance, publishedAt } from './indexers'
import { withExit } from './network'
import type { SearchTrack } from './providers'
import { type Match, matches, reread, verifiedShare } from './search'
import { confirmed } from './share-check'
import { musicCategory } from './source-order'
import { drives, type TelegramResult } from './telegram'
import { allProtocols, categories, enabled, type Kind, kindNames, type Query, routedKinds, serves } from './torznab'
import { torrentLink, trackLink } from './tracks'

export const apiVersion = '2026-12-20'
const linkLifetime = 900000
const searches: Record<Kind, string[]> = {
  movie: ['q', 'title', 'year'],
  tv: ['q', 'title', 'season', 'episode'],
  album: ['q', 'artist', 'album'],
  song: ['q', 'artist', 'track'],
  ebook: ['q', 'title', 'author'],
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
  const [artist, author] = ['artist', 'author'].map(read)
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
                  q: words(title, author),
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

type State =
  | [
      'torrent',
      string,
      Kind,
      Pick<TrackerRelease, 'id' | 'title' | 'details' | 'download' | 'magnet' | 'privateMagnet' | 'category' | 'size'>,
    ]
  | ['telegram', string, Kind, TelegramResult]
  | ['http', string, Kind, SearchTrack, Quality]
type Quality = 'lossless' | 'exhigh' | 'standard'
const qualities: Quality[] = ['lossless', 'exhigh', 'standard']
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
  if ('delivery' in track) {
    const kind = wanted ?? kindOf(track.category)
    if (!kind) return []
    const id = await seal(c, releaseScope, ['telegram', sourceId, kind, track] satisfies State, true)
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
    const { id: itemId, title, details, download, magnet, privateMagnet, category, size } = track
    const stable = { id: itemId, title, details, download, magnet, privateMagnet, category, size }
    return [
      {
        id: await seal(c, releaseScope, ['torrent', sourceId, kind, stable] satisfies State, true),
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
        id: await seal(c, releaseScope, ['http', sourceId, 'song', track, quality] satisfies State, true),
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
    const url = new URL(c.req.url)
    url.searchParams.set('cursor', pagination.nextCursor)
    c.header('Link', `<${url.href}>; rel="next"`)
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
  const state = await open<State>(c, releaseScope, c.req.param('releaseId')).catch(() => {
    throw new HTTPException(404)
  })
  const [type, sourceId, kind, track] = state
  const row = await instance(c, sourceId)
  const protocol: Protocol =
    type === 'http' ? 'http' : type === 'torrent' || track.delivery === 'magnet' ? 'torrent' : 'cloudshare'
  if (row.status !== 'enabled' || !serves(row.platform, protocol) || !allows(c, protocol)) throw new HTTPException(404)
  const hit: Match = {
    source: row.id,
    platform: row.platform,
    generation: row.generation,
    revision: row.revision,
    track: track as Match['track'],
  }
  if (type === 'torrent') {
    let current: Match | undefined
    for (const q of new Set([track.title, workTitle(track.title)])) {
      if (!q) continue
      const found = await reread(c, row, { mode: 'search', q, cat: [], wholeAlbums: false, protocols: ['torrent'] })
      current = found.find((hit) => 'id' in hit.track && hit.track.id === track.id)
      if (current) break
    }
    if (!current) throw new HTTPException(404)
    hit.track = current.track
  }
  if (type === 'telegram' && track.delivery === 'cloudshare') {
    const share = await withExit(c, row.exit_name, () => confirmed(track, 12000), row.revision)
    if (!share) throw new HTTPException(404)
    hit.share = share
  }
  const releases = await present(c, hit, kind)
  const release = type === 'http' ? releases.find((item) => item.id === c.req.param('releaseId')) : releases[0]
  if (!release) throw new HTTPException(404)
  return c.json(release)
})
