import { type LxRule, type LxStepResponse, lxTierOf, renderTemplate, templateVariables } from '../../../shared/lx'
import { musicFetch } from '../../network'
import { readBoundedBody } from '../bounded-body'
import { webMusicUnavailable } from '../music-web-platform'
import type { ResolvedMusicResource } from '../ports'

const MIN_KBPS: Record<string, number> = { '128k': 80, '320k': 180, flac: 400, flac24bit: 600 }
const MAX_BODY = 512 * 1024
const PROBE_BYTES = 16 * 1024
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'

export type LxResolveInput = {
  id: string
  platform: string
  title?: string
  artists?: string[]
  album?: string
  durationMs?: number | null
}

function parseUrl(value: string, base?: string): URL | null {
  try {
    return base ? new URL(value, base) : new URL(value)
  } catch {
    return null
  }
}

function detectAudio(prefix: Uint8Array): [string, string] | null {
  const magic = new TextDecoder('latin1').decode(prefix.subarray(0, 12))
  if (magic.startsWith('OggS')) return ['ogg', 'audio/ogg']
  if (magic.startsWith('fLaC')) return ['flac', 'audio/flac']
  if (magic.startsWith('RIFF') && magic.slice(8, 12) === 'WAVE') return ['wav', 'audio/wav']
  if (magic.slice(4, 8) === 'ftyp') return ['m4a', 'audio/mp4']
  if (magic.startsWith('ID3') || (prefix[0] === 0xff && (prefix[1] & 0xe6) === 0xe2)) return ['mp3', 'audio/mpeg']
  return null
}

async function fetchFollowing(url: URL, init: RequestInit, maxHops = 4): Promise<{ response: Response; url: URL }> {
  let current = url
  for (let hop = 0; hop <= maxHops; hop++) {
    const response = await musicFetch(current, { ...init, redirect: 'manual' })
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => undefined)
      const next = parseUrl(location, current.href)
      if (!next) throw webMusicUnavailable('malformed_response', 'The source returned an invalid redirect.')
      current = next
      continue
    }
    return { response, url: current }
  }
  throw webMusicUnavailable('provider_error', 'The source redirected too many times.')
}

async function runSteps(rule: LxRule, vars: Record<string, string>): Promise<LxStepResponse[]> {
  const steps: LxStepResponse[] = []
  for (const step of rule.steps) {
    const urlText = renderTemplate(step.url, vars, steps)
    const url = parseUrl(urlText)
    if (!url || !['http:', 'https:'].includes(url.protocol))
      throw webMusicUnavailable('malformed_response', 'The source rule has an invalid request URL.')
    const headers = Object.fromEntries(
      Object.entries(step.headers ?? {}).map(([key, value]) => [key, renderTemplate(value, vars, steps)]),
    )
    const body = step.body === undefined ? undefined : renderTemplate(step.body, vars, steps)
    const { response } = await fetchFollowing(url, {
      method: step.method,
      headers,
      body,
      signal: AbortSignal.timeout(12_000),
    }).catch(() => {
      throw webMusicUnavailable('provider_error', 'The source did not answer.')
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw webMusicUnavailable('provider_error', 'The source did not answer.', response.status)
    }
    const bytes = await readBoundedBody(response, MAX_BODY).catch(() => {
      throw webMusicUnavailable('malformed_response', 'The source returned an unexpected answer.')
    })
    const text = new TextDecoder().decode(bytes)
    let parsed: unknown = text
    try {
      parsed = JSON.parse(text)
    } catch {}
    steps.push({
      body: parsed,
      text,
      status: response.status,
      location: response.headers.get('location') ?? '',
    })
  }
  return steps
}

async function probeAudio(url: URL, rule: LxRule, durationMs?: number | null) {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT, ...(rule.audioHeaders ?? {}) }
  const { response, url: finalUrl } = await fetchFollowing(url, {
    headers: { ...headers, Range: `bytes=0-${PROBE_BYTES - 1}` },
    signal: AbortSignal.timeout(12_000),
  }).catch(() => {
    throw webMusicUnavailable('provider_error', 'The audio server did not answer.')
  })
  const mime = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
  const length = Number(
    response.status === 206
      ? response.headers.get('content-range')?.match(/^bytes \d+-\d+\/(\d+)$/)?.[1]
      : response.headers.get('content-length'),
  )
  if (![200, 206].includes(response.status) || !/^(audio\/|application\/(ogg|octet-stream)$)/.test(mime ?? '')) {
    await response.body?.cancel().catch(() => undefined)
    throw webMusicUnavailable('malformed_response', 'The source did not provide audio.')
  }
  const bytes = await readBoundedBody(response, PROBE_BYTES).catch(() => new Uint8Array())
  const format = detectAudio(bytes)
  if (!format || !Number.isSafeInteger(length) || length <= 0) {
    throw webMusicUnavailable('malformed_response', 'The source did not provide audio.')
  }
  const seconds = durationMs && durationMs > 0 ? durationMs / 1000 : 0
  if (seconds > 0) {
    const kbps = (length * 8) / seconds / 1000
    const minimum = MIN_KBPS[rule.quality] ?? MIN_KBPS['128k']
    if (kbps < minimum || (seconds > 15 && length < 64 * 1024))
      throw webMusicUnavailable('trial_only', 'The source did not provide the complete song.')
  }
  return { finalUrl, extension: format[0], contentType: format[1], contentLength: length, headers }
}

export async function resolveLxRule(
  rule: LxRule,
  input: LxResolveInput,
  extraVars: Record<string, string> = {},
): Promise<ResolvedMusicResource> {
  const vars = templateVariables(
    {
      id: input.id,
      platform: input.platform,
      title: input.title,
      artists: input.artists,
      album: input.album,
      durationMs: input.durationMs,
    },
    extraVars,
  )
  const steps = await runSteps(rule, vars)
  const audioText = renderTemplate(rule.audio, vars, steps)
  const audioUrl = parseUrl(audioText)
  if (!audioUrl || !['http:', 'https:'].includes(audioUrl.protocol))
    throw webMusicUnavailable('malformed_response', 'The source rule has an invalid audio URL.')
  const audio = await probeAudio(audioUrl, rule, input.durationMs)
  return {
    url: audio.finalUrl.href,
    headers: audio.headers,
    quality: lxTierOf(rule.quality),
    extension: audio.extension,
    contentType: audio.contentType,
    contentLength: audio.contentLength,
  }
}
