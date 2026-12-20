import { XMLBuilder } from 'fast-xml-parser'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { identity } from '../shared/identity'
import { attachment } from './attachment'
import { type C, digest, open, seal } from './auth'
import { deliver, directOnly, type Release, site } from './cardigann'
import { type Approval, confirmation, readApproval } from './cardigann/actions'
import type { Rule } from './cardigann/rules'
import { music } from './definitions'
import { localeOf } from './i18n'
import { assertTrackerExit, connection, instance, platformName } from './indexers'
import { adapters } from './native'
import { mediaFetch, withSource } from './network'
import type { ResolvedMusicResource, SearchTrack } from './providers'
import { matches } from './search'
import { session } from './sources'
import { buildMusicFileTags, type MusicFileTags, prepareMusicFile, supportsMusicFileTagging } from './tags'
import { fetchNeteaseMusicCover } from './tags/cover-loader'
import { capabilities } from './torznab'
export const track = z.object({
  trackId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  quality: z.enum(['standard', 'exhigh', 'lossless', 'hires']).default('standard'),
  durationMs: z.number().positive().nullable().optional(),
})
type Track = z.infer<typeof track>
type Ticket = {
  id: string
  input: Track & { verified?: ResolvedMusicResource }
  generation: string
  revision: string
  exp: number
  title?: string
  resource?: ResolvedMusicResource
  tags?: MusicFileTags
}
async function link(c: C, data: Omit<Ticket, 'exp'>) {
  const token = await seal(c, 'track', { ...data, exp: Date.now() + 900000 })
  return new URL(`/dl/${token}`, c.req.url).href
}
async function authorized(c: C, token: string) {
  const ticket = await open<Ticket>(c, 'track', token)
  if (ticket.exp <= Date.now()) throw new HTTPException(410)
  const { provider, generation, directMediaHost } = await session(c, ticket.id)
  if (generation !== ticket.generation) throw new HTTPException(410)
  return { ticket, provider, directMediaHost }
}

const selection = z.object({ token: z.string().min(1).max(16000), quality: track.shape.quality }).strict()
export async function resolve(c: C) {
  const { token, quality } = selection.parse(await c.req.json())
  const { provider, ticket } = await authorized(c, token)
  const input = { ...ticket.input, quality }
  const resource = await withSource(c, ticket.id, () => provider.resolve(input), ticket.revision ?? 'direct')
  return c.json({ quality: resource.quality, url: await link(c, { ...ticket, input, resource }) })
}
type Grant = {
  id: string
  generation: string
  revision: string
  exp: number
  url: string
  action?: { id: string; fingerprint: string; title: string }
}
function fingerprint(rule: Rule) {
  return digest(JSON.stringify([rule.base, rule.action, rule.download?.before]))
}
async function actionGrant(rule: Rule, title: string) {
  if (!rule.action) return
  const time = Date.now().toString(16).padStart(12, '0')
  const id = `${time.slice(0, 8)}-${time.slice(8)}-7${crypto.randomUUID().slice(15)}`
  return { id, fingerprint: await fingerprint(rule), title }
}
function delivery(platform: string, release: Release) {
  return !release.download || adapters.get(platform)?.resolvesMagnet || site(platform).download?.infohash
    ? 'magnet'
    : 'torrent'
}
async function torrentLink(c: C, id: string, generation: string, revision: string, platform: string, release: Release) {
  const url = release.download ?? release.privateMagnet ?? release.magnet!
  const action = await actionGrant(site(platform), release.title)
  const token = await seal(c, 'torrent', { action, id, generation, revision, url, exp: Date.now() + 900000 })
  return new URL('/dl/bt.' + token, c.req.url).href
}
async function consume(c: C, row: Awaited<ReturnType<typeof instance>>, grant: Grant, id: string) {
  const now = Date.now()
  const consumed = await c.env.DB.prepare(
    `INSERT INTO indexer_approvals(id,indexer_id,created_at,updated_at)
     SELECT ?,id,?,? FROM indexers WHERE id=? AND status='enabled' AND deleted_at IS NULL
     AND generation=? AND revision=? AND platform=? AND exit_name=? AND ? < ?
     ON CONFLICT(id) DO NOTHING RETURNING id`,
  )
    .bind(id, now, now, row.id, grant.generation, grant.revision, row.platform, row.exit_name, now, grant.exp)
    .first()
  if (!consumed) throw new HTTPException(410)
}
export async function download(c: C) {
  const token = c.req.param('token') ?? ''
  if (token.startsWith('bt.')) {
    const grant = await open<Grant>(c, 'torrent', token.slice(3))
    const row = await instance(c, grant.id, 410)
    if (
      grant.exp <= Date.now() ||
      row.generation !== grant.generation ||
      row.revision !== grant.revision ||
      (directOnly(row.platform) && row.exit_name !== 'direct')
    )
      throw new HTTPException(410)
    assertTrackerExit(c, row.platform, row.exit_name)
    const rule = site(row.platform)
    const expected = rule.action ? await fingerprint(rule) : undefined
    if (grant.action?.fingerprint !== expected) throw new HTTPException(410)
    return withSource(
      c,
      row.id,
      async () => {
        let approval: Approval | undefined
        if (rule.action && grant.action) {
          if (c.req.method !== 'POST')
            return confirmation(c, rule, platformName(row.platform, localeOf(c)), grant.action.title)
          approval = await readApproval(c, rule)
          await consume(c, row, grant, grant.action.id)
        } else if (c.req.method === 'POST') throw new HTTPException(400)
        return deliver(row.platform, grant.url, (await connection(c, row))?.account, approval)
      },
      grant.revision,
    )
  }
  if (c.req.method === 'POST') throw new HTTPException(400)
  const { provider, ticket, directMediaHost } = await authorized(c, c.req.param('token') ?? '')
  return withSource(
    c,
    ticket.id,
    async () => {
      const r = ticket.resource ?? (await provider.resolve(ticket.input))
      const tags = ticket.tags && supportsMusicFileTagging(r.extension) ? ticket.tags : null
      const h = new Headers({
        'Content-Type': r.contentType || 'application/octet-stream',
        'Cache-Control': 'private, no-store',
      })
      h.set('Content-Disposition', attachment(`${ticket.title || ticket.input.trackId}.${r.extension}`))
      const fetchAudio = async (range?: string) => {
        const headers = new Headers(r.headers)
        if (range) headers.set('Range', range)
        const audio = await mediaFetch(r.url, { headers, method: c.req.method, redirect: 'manual' }, directMediaHost)
        const mime = audio.headers.get('content-type')?.split(';')[0]?.toLowerCase()
        const changed =
          ticket.input.verified &&
          (!mime ||
            !/^(audio\/|application\/(ogg|octet-stream)$)/.test(mime) ||
            (audio.status === 206
              ? !range || !audio.headers.get('content-range')?.endsWith(`/${r.contentLength}`)
              : audio.status !== 200 || Number(audio.headers.get('content-length')) !== r.contentLength))
        if (
          changed ||
          !audio.ok ||
          mime?.startsWith('text/') ||
          mime === 'application/json' ||
          mime === 'application/xml'
        ) {
          await audio.body?.cancel()
          throw new HTTPException(audio.status === 416 ? 416 : 502, {
            message: `${new URL(r.url).hostname} answered ${audio.status} ${mime ?? ''}`,
          })
        }
        return audio
      }
      if (tags && c.req.method !== 'HEAD') {
        const prepared = await tagged(await fetchAudio(), r.extension, tags, h, directMediaHost)
        if (prepared) return prepared
      }
      const audio = await fetchAudio(tags ? undefined : c.req.header('Range'))
      for (const key of tags ? [] : ['Content-Length', 'Content-Range', 'Accept-Ranges']) {
        const v = audio.headers.get(key)
        if (v) h.set(key, v)
      }
      return new Response(audio.body, { status: audio.status, headers: h })
    },
    ticket.revision ?? 'direct',
  )
}
async function tagged(
  audio: Response,
  extension: string,
  tags: MusicFileTags,
  headers: Headers,
  directMediaHost?: string,
) {
  if (!audio.body) return null
  const length = Number(audio.headers.get('Content-Length') ?? Number.NaN)
  const known = Number.isSafeInteger(length) && length >= 0 ? length : null
  const file = await prepareMusicFile(audio.body, extension, tags, known, (url) =>
    fetchNeteaseMusicCover(url, directMediaHost),
  )
  if (!file.body) return null
  if (file.contentLength === null) return new Response(file.body, { status: 200, headers })
  headers.set('Content-Length', String(file.contentLength))
  const { readable, writable } = new FixedLengthStream(file.contentLength)
  void file.body.pipeTo(writable)
  return new Response(readable, { status: 200, headers })
}
const QUALITIES = { lossless: 'FLAC', exhigh: 'MP3 320', standard: 'MP3' } as const
type Offered = keyof typeof QUALITIES
function trackLink(
  c: C,
  source: string,
  generation: string,
  revision: string,
  t: SearchTrack,
  quality: Track['quality'],
) {
  const tags = buildMusicFileTags({ ...t, release: t.release ?? null, coverUrl: t.coverUrl ?? null })
  if (!t.release && t.album) tags.album = t.album
  return link(c, {
    id: source,
    revision,
    generation,
    title: t.title,
    tags: t.verified ? undefined : tags,
    input: { trackId: t.id, quality, durationMs: t.durationMs, verified: t.verified },
  })
}
export async function find(c: C) {
  const { hits, failed, tunnelFailures, expired } = await matches(c)
  const quality = track.shape.quality.parse(c.req.query('quality'))
  const items = await Promise.all(
    hits.map(async ({ source, platform, generation, revision, track: t }) => {
      if ('delivery' in t) return { ...t, source, platform, artists: [], qualities: [] }
      if (!('artists' in t)) {
        const { download, magnet, privateMagnet, ...listed } = t
        return {
          ...listed,
          delivery: delivery(platform, t),
          requiresAction: site(platform).action,
          resolution: /\b(?:4320|2160|1080|720|576|480)[pi]\b/i.exec(t.title)?.[0],
          artists: [],
          qualities: [],
          source,
          platform,
          url: await torrentLink(c, source, generation, revision, platform, t),
        }
      }
      const { coverUrl, release, verified, ...listed } = t
      const qualities = t.qualities ?? music(platform).qualities
      return {
        ...listed,
        source,
        platform,
        qualities,
        url: qualities.length
          ? await trackLink(c, source, generation, revision, t, verified?.quality ?? quality)
          : undefined,
      }
    }),
  )
  return { items, failed, tunnelFailures, expired }
}
const xml = new XMLBuilder({ ignoreAttributes: false, suppressEmptyNode: true })
const attribute = (name: string, value: string) => ({ '@_name': name, '@_value': value })
export async function index(c: C) {
  const t = c.req.query('t')
  if (t === 'caps')
    return c.body(xml.build({ caps: await capabilities(c) }), 200, { 'Content-Type': 'application/xml' })
  if (t !== 'book' && t !== 'music' && t !== 'search' && t !== 'movie' && t !== 'tvsearch') throw new HTTPException(400)
  const asked = c.req.query('quality')
  const qualities: Offered[] = asked
    ? [z.enum(['lossless', 'exhigh', 'standard']).parse(asked)]
    : ['lossless', 'exhigh', 'standard']
  const limit = z.coerce.number().int().min(1).max(300).default(100).parse(c.req.query('limit'))
  const offset = z.coerce.number().int().nonnegative().default(0).parse(c.req.query('offset'))
  const { hits, failed } = await matches(c)
  if (failed.length) c.header('X-Failed-Sources', failed.join(','))
  const releases = hits.flatMap((hit) =>
    qualities
      .filter((q, i) =>
        'artists' in hit.track ? (hit.track.qualities ?? music(hit.platform).qualities).includes(q) : i === 0,
      )
      .map((quality) => ({ ...hit, quality })),
  )
  const items = await Promise.all(
    releases
      .slice(offset, offset + limit)
      .map(async ({ track: v, source, platform, generation, revision, quality }) => {
        if ('delivery' in v) {
          const share = v.delivery === 'cloudshare'
          return {
            title: v.title,
            guid: { '@_isPermaLink': 'false', '#text': v.id },
            link: v.url,
            comments: v.details,
            size: share ? v.size : undefined,
            category: v.category,
            pubDate: v.published,
            // [spec: torznab/standard-feed]
            enclosure: share ? undefined : { '@_url': v.url, '@_type': 'application/x-bittorrent' },
            'torznab:attr': [
              attribute('protocol', share ? 'cloudshare' : 'torrent'),
              attribute('delivery', v.delivery),
              attribute('source', 'telegram'),
              attribute('indexer', source),
              attribute('category', String(v.category[0])),
              ...(share
                ? Object.entries({
                    provider: v.provider,
                    passcode: v.passcode,
                    sharename: v.shareName,
                    filename: v.fileName,
                    size: v.size,
                    files: v.files,
                    sharekind: v.shareKind,
                    expiresat: v.expiresAt,
                    verifiedat: v.verifiedAt,
                  }).flatMap(([key, value]) => (value === undefined ? [] : [attribute(key, String(value))]))
                : [attribute('magneturl', v.url)]),
            ],
          }
        }
        if (!('artists' in v)) {
          const url = await torrentLink(c, source, generation, revision, platform, v)
          return {
            title: v.title,
            guid: { '@_isPermaLink': 'false', '#text': source + ':' + v.id },
            link: url,
            category: v.category,
            comments: v.details,
            pubDate: v.published && new Date(v.published).toUTCString(),
            size: v.size,
            enclosure: { '@_url': url, '@_type': 'application/x-bittorrent', '@_length': v.size },
            'torznab:attr': [
              attribute('protocol', 'torrent'),
              attribute('delivery', delivery(platform, v)),
              attribute('source', platform),
              attribute('indexer', source),
              ...v.category.map((cat) => attribute('category', String(cat))),
              ...Object.entries({
                requiresaction: site(platform).action,
                downloadvolumefactor: v.downloadVolumeFactor,
                uploadvolumefactor: v.uploadVolumeFactor,
                minimumratio: v.minimumRatio,
                minimumseedtime: v.minimumSeedTime,
                grabs: v.grabs,
                seeders: v.seeders,
                leechers: v.leechers,
                peers: v.seeders !== undefined && v.leechers !== undefined ? v.seeders + v.leechers : undefined,
                magneturl: v.magnet,
              }).flatMap(([k, n]) => (n === undefined ? [] : [attribute(k, String(n))])),
            ],
          }
        }
        const url = await trackLink(c, source, generation, revision, v, quality)
        return {
          link: url,
          category: 3000,
          title: `${[v.artists.join(', '), v.title].filter(Boolean).join(' - ')} [${v.verified?.extension.toUpperCase() ?? QUALITIES[quality]}]`,
          guid: { '@_isPermaLink': 'false', '#text': `${identity(source, v.id)}:${quality}` },
          enclosure: {
            '@_url': url,
            '@_type': v.verified?.contentType ?? (quality === 'lossless' ? 'audio/flac' : 'audio/mpeg'),
          },
          'torznab:attr': [
            attribute('category', '3000'),
            attribute('protocol', 'http'),
            attribute('source', platform),
            attribute('indexer', source),
            attribute('track', v.title),
            ...v.artists.map((artist) => attribute('artist', artist)),
            ...(v.durationMs ? [attribute('durationms', String(v.durationMs))] : []),
            attribute('album', v.album ?? ''),
            attribute('quality', quality),
          ],
        }
      }),
  )
  const channel = {
    title: 'Index',
    link: new URL('/', c.req.url).href,
    description: 'Search results',
    'torznab:response': { '@_offset': offset, '@_total': releases.length },
    item: items,
  }
  return c.body(
    xml.build({ rss: { '@_version': '2.0', '@_xmlns:torznab': 'http://torznab.com/schemas/2015/feed', channel } }),
    200,
    { 'Content-Type': 'application/rss+xml; charset=utf-8' },
  )
}
