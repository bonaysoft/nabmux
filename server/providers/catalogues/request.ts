import { z } from 'zod'
import { brand, repository } from '../../../shared/brand'
import { musicFetch } from '../../network'
import { readBoundedBody } from '../bounded-body'
import { webMusicUnavailable } from '../music-web-platform'
import type { SearchTrack } from '../ports'

export const catalogueUserAgent = `${brand}/1.0 (${repository})`
export type Keys = Record<string, string>
type Candidate = SearchTrack & { file?: string }
export type Row = Record<string, unknown>
export type Catalogue = {
  id: string
  name: string
  host: string
  homepage: string
  credentials?: string[]
  signIn?: string
  optional?: boolean
  media?: string[]
  fileHeaders?: (keys: Keys) => Keys
  search: (q: string, keys: Keys) => Promise<Candidate[]>
}
export function endpoint(host: string, path: string, params: Keys = {}) {
  const url = new URL(path, `https://${host}`)
  url.search = new URLSearchParams(params).toString()
  return url.href
}
export async function page(url: string, headers: Keys = {}, body?: unknown) {
  const response = await musicFetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(12000),
    headers: { 'User-Agent': catalogueUserAgent, ...headers },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw webMusicUnavailable(
      response.status === 401 ? 'authentication_required' : response.status === 429 ? 'rate_limited' : 'provider_error',
      'Catalogue request failed',
      response.status,
    )
  }
  return new TextDecoder().decode(await readBoundedBody(response, 4 * 1024 * 1024))
}
export async function json(url: string, headers?: Keys, body?: unknown): Promise<unknown> {
  return JSON.parse(await page(url, headers, body))
}
export function field(value: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (obj, k) => (obj && typeof obj === 'object' && Object.hasOwn(obj, k) ? (obj as Row)[k] : undefined),
      value,
    )
}
export function rows(value: unknown, path?: string) {
  const data = path ? field(value, path) : value
  if (!Array.isArray(data)) throw webMusicUnavailable('malformed_response', 'Expected catalogue results')
  return data.map((v) => z.record(z.string(), z.unknown()).parse(v))
}
export function clean(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value)
    .replace(/<[^>]*>/g, '')
    .replaceAll('&amp;', '&')
    .replaceAll('&#039;', "'")
    .replaceAll('&quot;', '"')
    .trim()
}
export function song(
  id: unknown,
  title: unknown,
  artist: unknown,
  album?: unknown,
  seconds?: unknown,
  file?: string,
): Candidate {
  const names = Array.isArray(artist) ? artist.map((a) => clean(field(a, 'name') ?? a)) : [clean(artist)]
  const durationMs = Math.round(Number(seconds) * 1000)
  return {
    id: clean(id),
    title: clean(title),
    artists: names.filter(Boolean),
    album: clean(album) || undefined,
    durationMs: durationMs > 0 && Number.isSafeInteger(durationMs) ? durationMs : undefined,
    file,
  }
}
