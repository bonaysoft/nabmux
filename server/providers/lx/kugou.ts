import { z } from 'zod'
import { musicFetch } from '../../network'
import { readBoundedBody } from '../bounded-body'
import { webMusicUnavailable } from '../music-web-platform'
import type { SearchTrack } from '../ports'

const SEARCH = 'http://mobilecdn.kugou.com/api/v3/search/song'
const DETAIL = 'https://m.kugou.com/app/i/getSongInfo.php'

const item = z.object({
  hash: z.string().min(1),
  songname: z.string().nullish(),
  singername: z.string().nullish(),
  album_name: z.string().nullish(),
  duration: z.number().int().positive().nullish(),
})
const searchResult = z.object({
  data: z.object({ info: z.array(z.unknown()) }),
})

const detail = z.object({
  hash: z.string().nullish(),
  audio_id: z.union([z.string(), z.number()]).nullish(),
  albumid: z.union([z.string(), z.number()]).nullish(),
  req_albumid: z.union([z.string(), z.number()]).nullish(),
  extra: z.record(z.string(), z.unknown()).nullish(),
})

async function readJson(url: URL): Promise<unknown> {
  const response = await musicFetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  if (!response) throw webMusicUnavailable('provider_error', 'Kugou did not answer.')
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw webMusicUnavailable('provider_error', 'Kugou did not answer.', response.status)
  }
  const bytes = await readBoundedBody(response, 512 * 1024).catch(() => {
    throw webMusicUnavailable('malformed_response', 'Kugou returned an unexpected answer.')
  })
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw webMusicUnavailable('malformed_response', 'Kugou returned an unexpected answer.')
  }
}

function endpoint(base: string, params: Record<string, string>): URL {
  try {
    const url = new URL(base)
    url.search = new URLSearchParams(params).toString()
    return url
  } catch {
    throw webMusicUnavailable('provider_error', 'Kugou endpoint is invalid.')
  }
}

export async function searchKugou(q: string): Promise<SearchTrack[]> {
  const url = endpoint(SEARCH, {
    format: 'json',
    keyword: q,
    page: '1',
    pagesize: '30',
    showtype: '1',
  })
  const parsed = searchResult.safeParse(await readJson(url))
  if (!parsed.success) throw webMusicUnavailable('malformed_response', 'Kugou returned an unexpected search result.')
  const tracks: SearchTrack[] = []
  for (const raw of parsed.data.data.info) {
    const row = item.safeParse(raw)
    if (!row.success) continue
    const { hash, songname, singername, album_name, duration } = row.data
    const title = songname?.trim()
    if (!title) continue
    tracks.push({
      id: hash,
      title,
      artists: (singername ?? '')
        .split(/[、/&]/)
        .map((name) => name.trim())
        .filter(Boolean),
      album: album_name?.trim() || undefined,
      durationMs: duration ? duration * 1000 : undefined,
    })
  }
  return tracks
}

const lower = (value: unknown) => (typeof value === 'string' ? value.toLowerCase() : '')

export async function kugouRuleVariables(hash: string): Promise<Record<string, string>> {
  const url = endpoint(DETAIL, { cmd: 'playInfo', hash })
  const parsed = detail.safeParse(await readJson(url))
  if (!parsed.success) throw webMusicUnavailable('malformed_response', 'Kugou did not confirm the requested song.')
  const { audio_id, albumid, req_albumid, extra } = parsed.data
  const hashes = extra ?? {}
  return {
    hash: hash.toLowerCase(),
    songmid: String(audio_id ?? ''),
    id: String(audio_id ?? ''),
    albumId: String(req_albumid ?? albumid ?? ''),
    '_types.128k.hash': lower(hashes['128hash']) || hash.toLowerCase(),
    '_types.320k.hash': lower(hashes['320hash']),
    '_types.flac.hash': lower(hashes['sqhash']),
    '_types.flac24bit.hash': '',
  }
}
