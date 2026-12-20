import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { allows, type C, digest } from './auth'
import { accepts, directOnly, type Release, searchSite } from './cardigann'
import { TrackerLoginError } from './cardigann/transport'
import { music } from './definitions'
import { connection, type rows } from './indexers'
import { currentRevision, TunnelError, withExit } from './network'
import { MusicResourceUnavailableError, type SearchTrack } from './providers'
import { searchCache } from './search-cache'
import { confirmed } from './share-check'
import { withQuality } from './share-details'
import { batchSize, bookCategory, musicCategory, sourceBatches } from './source-order'
import { withRecovery } from './source-recovery'
import { searchChannel, type TelegramResult, telegram, wantedDrives } from './telegram'
import { categories, enabled, videoFilter } from './torznab'

type Match = {
  source: string
  platform: string
  generation: string
  revision: string
  track: SearchTrack | Release | TelegramResult
}
const cached = searchCache<Match[]>()
async function catalogue(
  c: C,
  row: Awaited<ReturnType<typeof rows>>[number],
  q: string,
  cat: number[],
  wanted?: Set<string>,
): Promise<Match[]> {
  const { id: source, platform, generation } = row
  if (telegram(platform)) {
    return (await searchChannel(platform, q, wanted)).map((track) => ({
      source,
      platform,
      generation,
      revision: currentRevision(),
      track,
    }))
  }
  if (platform.startsWith('bt:')) {
    if (directOnly(platform) && row.exit_name !== 'direct') throw new HTTPException(403)
    return (
      await searchSite(platform, q, cat, false, (await connection(c, row))?.account, {
        '.Query.Type': c.req.query('t') ?? 'search',
        '.Query.Season': c.req.query('season') ?? '',
        '.Query.Ep': c.req.query('ep') ?? '',
        '.Query.Artist': c.req.query('artist') ?? '',
        '.Query.Album': c.req.query('album') ?? '',
        '.Query.Title': c.req.query('track') ?? q,
      })
    ).map((track) => ({
      source,
      platform,
      generation,
      revision: currentRevision(),
      track,
    }))
  }
  const tracks = await music(platform).search((await connection(c, row))?.account ?? null, q)
  const unique = new Map(tracks.map((t) => [t.id, t]))
  return [...unique.values()]
    .slice(0, 30)
    .map((track) => ({ source, platform, generation, revision: currentRevision(), track }))
}

export async function matches(c: C) {
  const q = ['artist', 'album', 'q', 'track']
    .map((k) => c.req.query(k))
    .filter(Boolean)
    .join(' ')
    .trim()
  if (!q || q.length > 160) throw new HTTPException(400)
  const { instances, exact, platform, protocol } = await enabled(c)
  const video = videoFilter(c, q)
  const prefix = /^(netease|qqmusic|kuwo):(?:track:)?[\w-]+$/.exec(q)?.[1]
  if (prefix && platform && prefix !== platform) throw new HTTPException(400)
  const selected = platform ?? prefix ?? (!video.group && !exact && /^\d+$/.test(q) ? 'netease' : undefined)
  const requested =
    z
      .string()
      .regex(/^\d{4}(,\d{4}){0,30}$/)
      .optional()
      .parse(c.req.query('cat'))
      ?.split(',')
      .map(Number) ?? []
  const wanted = wantedDrives(c.req.query('provider'))
  const mode = c.req.query('t')
  const album = mode === 'music' && !!c.req.query('album') && !c.req.query('track')
  const group = video.group || (mode === 'book' ? 7000 : mode === 'music' ? 3000 : 0)
  const cat = group
    ? requested.length
      ? requested.filter((id) => Math.floor(id / 1000) * 1000 === group || (mode === 'book' && id === 3030))
      : [group]
    : requested
  const ebooks = cat.some((id) => id !== 3030)
  const batch = z.coerce.number().int().min(0).max(10000).optional().parse(c.req.query('batch'))
  const musicTracker = album || (mode === 'music' && batch !== undefined && !!c.req.query('track'))
  const eligible = instances.filter((r) => {
    if (group && !cat.length) return false
    if (telegram(r.platform)) return !platform && !prefix && (!cat.length || cat.includes(2000) || cat.includes(5000))
    if (!r.platform.startsWith('bt:')) return !album && accepts(cat, 3000) && (!selected || r.platform === selected)
    if (prefix || (mode === 'music' && !musicTracker)) return false
    return (
      !cat.length ||
      categories(r.platform).some(
        ({ code }) =>
          accepts(cat, code) && (!musicTracker || musicCategory(code)) && (mode !== 'book' || bookCategory(code)),
      )
    )
  })
  const batches = batch === undefined ? [eligible] : sourceBatches(eligible, cat)
  const active = batches[batch ?? 0] ?? []
  const more = batch !== undefined && batch + 1 < batches.length
  if (more) c.header('X-Next-Batch', String(batch + 1))
  const expired: string[] = []
  if (!active.length) return { hits: [], failed: [], tunnelFailures: [], expired }
  const slots = Array.from({ length: batch === undefined ? 6 : batchSize }, () => Promise.resolve())
  let nextSlot = 0
  const pages = await Promise.allSettled(
    active.map(async (row) => {
      const run = () =>
        withRecovery(c, row, () => withExit(c, row.exit_name, () => catalogue(c, row, q, cat, wanted), row.revision))
      const load = () => {
        if (!telegram(row.platform)) return run()
        const slot = nextSlot++ % slots.length
        const page = slots[slot].then(run)
        slots[slot] = page.then(
          () => {},
          () => {},
        )
        return page
      }
      if ((batch === undefined && !telegram(row.platform)) || row.search_failures) return load()
      const source = await digest(
        JSON.stringify([
          row.id,
          row.platform,
          row.generation,
          row.revision,
          row.exit_name,
          row.credentials_encrypted,
          c.req.header('Authorization'),
          c.req.query('apikey'),
        ]),
      )
      const query = JSON.stringify([
        mode,
        q,
        cat,
        wanted && [...wanted].sort(),
        ...['season', 'ep', 'artist', 'album', 'track'].map((k) => c.req.query(k)),
      ])
      return cached(source, query, load)
    }),
  )
  const failed: string[] = []
  const tunnelFailures: string[] = []
  const lists = pages.map((page, i) => {
    if (page.status === 'fulfilled')
      return page.value.filter(({ track }) => {
        if ('delivery' in track) {
          const delivery = track.delivery === 'magnet' ? 'torrent' : 'cloudshare'
          if ((protocol && delivery !== protocol) || !allows(c, delivery) || !accepts(cat, track.category[0]))
            return false
          if (wanted && 'provider' in track && !wanted.has(track.provider)) return false
          return video.matches(track.title)
        }
        if ('category' in track && musicTracker) return track.category.some(musicCategory)
        if ('category' in track && mode === 'book')
          return track.category.some((code) => (code === 3030 ? cat.includes(3030) : bookCategory(code) && ebooks))
        return video.matches(track.title)
      })
    if (!telegram(active[i].platform) && !active[i].platform.startsWith('bt:'))
      console.warn(
        JSON.stringify({
          event: 'music_search_failed',
          source: active[i].id,
          error: String(page.reason),
          ...(page.reason instanceof MusicResourceUnavailableError ? page.reason.availability : {}),
        }),
      )
    if (page.reason instanceof TunnelError) tunnelFailures.push(active[i].id)
    if (page.reason instanceof TrackerLoginError) expired.push(active[i].id)
    failed.push(active[i].id)
    return []
  })
  const reached = active.filter(
    (row, i) => telegram(row.platform) && !row.channel_checked_at && pages[i].status === 'fulfilled',
  )
  if (reached.length) {
    await c.env.DB.prepare(`UPDATE indexers SET channel_checked_at=?
      WHERE (id,revision,generation) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?))
      AND deleted_at IS NULL AND channel_checked_at IS NULL`)
      .bind(Date.now(), JSON.stringify(reached.map((row) => [row.id, row.revision, row.generation])))
      .run()
  }
  if (!more && !batch && failed.length === active.length) {
    if (tunnelFailures.length === active.length) throw new TunnelError()
    if (expired.length) throw new TrackerLoginError()
    throw new HTTPException(502)
  }
  const hits: Match[] = []
  for (let i = 0; i < Math.max(...lists.map((list) => list.length)); i++) {
    for (const list of lists) if (list[i]) hits.push(list[i])
  }
  const exits = new Map(active.map((row) => [row.id, row.exit_name]))
  const checked = new Map<string, ReturnType<typeof confirmed>>()
  const deadline = Date.now() + 12000
  const available = await Promise.all(
    hits.map(({ track, source }) => {
      if (!('delivery' in track) || track.delivery !== 'cloudshare') return true
      const exit = exits.get(source)!
      const identity = JSON.stringify([exit, track.id, track.passcode])
      const existing = checked.get(identity)
      if (existing) return existing
      const slot = nextSlot++ % slots.length
      const check: ReturnType<typeof confirmed> = slots[slot]
        .then(() => {
          const remaining = deadline - Date.now()
          return (
            remaining > 0 &&
            withExit(c, exit, () =>
              confirmed(track, track.provider === 'xunlei' ? remaining : Math.min(remaining, 6000)),
            )
          )
        })
        .catch(() => false as const)
      checked.set(identity, check)
      slots[slot] = check.then(() => {})
      return check
    }),
  )
  const seen = new Set<string>()
  return {
    hits: hits.flatMap<Match>((hit, index) => {
      const info = available[index]
      if (!info) return []
      const track = hit.track
      if (!('delivery' in track)) return [hit]
      if (seen.has(track.id)) return []
      seen.add(track.id)
      if (track.delivery === 'cloudshare' && typeof info === 'object') {
        const title = withQuality(track.title, info.fileName, info.shareName)
        return [{ ...hit, track: { ...track, ...info, title } }]
      }
      return [hit]
    }),
    failed,
    tunnelFailures,
    expired,
  }
}
