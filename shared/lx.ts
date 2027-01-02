export const lxPlatforms = ['wy', 'tx', 'kw', 'kg', 'mg'] as const
export const lxQualities = ['128k', '320k', 'flac', 'flac24bit'] as const

export type LxPlatform = (typeof lxPlatforms)[number]
export type LxQuality = (typeof lxQualities)[number]
export type LxTier = 'standard' | 'exhigh' | 'lossless' | 'hires'

export type LxStep = {
  method: string
  url: string
  headers?: Record<string, string>
  body?: string
}

export type LxRule = {
  platform: LxPlatform
  quality: LxQuality
  steps: LxStep[]
  audio: string
  audioHeaders?: Record<string, string>
}

export type LxSource = {
  id: string
  name: string
  version: string
  author: string
  homepage: string
  script: string
  sha256: string
  hosts: string[]
  rules: LxRule[]
}

export type LxArtifact = {
  source: string
  revision: string
  sources: LxSource[]
}

export const lxTiers: Record<LxQuality, LxTier> = {
  '128k': 'standard',
  '320k': 'exhigh',
  flac: 'lossless',
  flac24bit: 'hires',
}

export const lxQualityForTier = Object.fromEntries(
  Object.entries(lxTiers).map(([quality, tier]) => [tier, quality]),
) as Record<LxTier, LxQuality>

export function lxTierOf(quality: LxQuality): LxTier {
  return lxTiers[quality]
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export function jsonPath(value: unknown, path: string): JsonValue | undefined {
  if (path === '' || path === '$') return asJson(value)
  let current: JsonValue | undefined = asJson(value)
  for (const key of path.split('.')) {
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      current = /^\d+$/.test(key) ? current[Number(key)] : undefined
    } else if (typeof current === 'object') {
      current = Object.hasOwn(current, key) ? current[key] : undefined
    } else {
      current = undefined
    }
  }
  return current
}

function asJson(value: unknown): JsonValue | undefined {
  if (value === null) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value))
    return value.flatMap((item) => {
      const parsed = asJson(item)
      return parsed === undefined ? [] : [parsed]
    })
  if (typeof value === 'object') {
    const result: { [key: string]: JsonValue } = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const parsed = asJson(item)
      if (parsed !== undefined) result[key] = parsed
    }
    return result
  }
  return undefined
}

const template = /\{\{\s*([^{}|]+?)\s*(?:\|\s*(url)\s*)?\}\}/g

function randomString(length: number, charset: string): string {
  const pools: Record<string, string> = {
    l: 'abcdefghijklmnopqrstuvwxyz0123456789',
    u: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    m: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    h: '0123456789abcdef',
    H: '0123456789ABCDEF',
  }
  const pool = pools[charset] ?? pools.l
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  let out = ''
  for (const byte of bytes) out += pool[byte % pool.length]
  return out
}

export type LxStepResponse = {
  body: unknown
  text: string
  status: number
  location: string
}

export function renderTemplate(input: string, vars: Record<string, string>, steps: LxStepResponse[] = []): string {
  return input.replace(template, (match, rawKey: string, encode?: string) => {
    const key = rawKey.trim()
    let value: string | undefined
    const random = /^random:(\d+)(?::([a-zA-Z]))?$/.exec(key)
    if (random) {
      value = randomString(Number(random[1]), random[2] ?? 'l')
    } else if (key === 'timestamp') {
      value = String(Date.now())
    } else if (key === 'timestamp:s') {
      value = String(Math.floor(Date.now() / 1000))
    } else {
      const stepRef = /^s(\d+):(.+)$/.exec(key)
      if (stepRef) {
        const response = steps[Number(stepRef[1])]
        const path = stepRef[2].trim()
        if (response) {
          if (path === 'location') value = response.location
          else if (path === 'text') value = response.text
          else if (path === 'status') value = String(response.status)
          else {
            const found = jsonPath(response.body, path)
            value = found === undefined || found === null ? undefined : String(found)
          }
        }
      } else if (Object.hasOwn(vars, key)) {
        value = vars[key]
      }
    }
    if (value === undefined) return match
    return encode === 'url' ? encodeURIComponent(value) : value
  })
}

export function templateVariables(
  input: {
    id: string
    platform?: string
    title?: string
    artists?: string[]
    album?: string
    durationMs?: number | null
  },
  extra: Record<string, string> = {},
) {
  const duration = input.durationMs && input.durationMs > 0 ? Math.round(input.durationMs / 1000) : undefined
  const interval = duration
    ? `${String(Math.floor(duration / 60)).padStart(2, '0')}:${String(duration % 60).padStart(2, '0')}`
    : ''
  return {
    source: input.platform ?? '',
    id: input.id,
    songmid: input.id,
    hash: input.id,
    strMediaMid: input.id,
    albumId: '',
    name: input.title ?? '',
    singer: (input.artists ?? []).join('、'),
    albumName: input.album ?? '',
    album: input.album ?? '',
    interval,
    _interval: duration === undefined ? '' : String(duration),
    ...extra,
  }
}
