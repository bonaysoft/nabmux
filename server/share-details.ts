export type ShareDetails = {
  shareName?: string
  fileName?: string
  size?: number
  files?: number
  shareKind?: 'file' | 'folder' | 'collection'
  expiresAt?: string
}

const VIDEO = /\.(?:mkv|mp4|m4v|m2ts|ts|avi|mov|wmv|iso|rmvb|flv|webm)$/i

export function videoName(value: unknown) {
  return typeof value === 'string' && VIDEO.test(value)
}
export function largestVideo(entries: { name?: unknown; size?: unknown; folder?: boolean }[]) {
  const video = entries
    .filter((entry) => entry.folder !== true && videoName(entry.name))
    .sort((a, b) => (count(b.size) ?? 0) - (count(a.size) ?? 0))[0]
  return video && name(video.name)
}

export function count(value: unknown) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined
}
export function name(value: unknown) {
  if (typeof value !== 'string') return
  return (
    value
      .replace(/[\p{Cc}\uFFFE\uFFFF]/gu, ' ')
      .trim()
      .slice(0, 1024) || undefined
  )
}
export function expires(value: unknown) {
  const n = count(value)
  const ms =
    n !== undefined
      ? n < 1e11
        ? n * 1000
        : n
      : typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)
        ? Date.parse(value)
        : NaN
  if (ms > 0 && ms <= 8640000000000000) return new Date(ms).toISOString()
}

export function summarize(
  entries: { name?: unknown; size?: unknown; folder?: boolean }[],
  total: unknown,
  details: ShareDetails = {},
): ShareDetails {
  const result = { ...details }
  result.fileName ??= largestVideo(entries)
  const n = count(total)
  if (n && n > 1) result.shareKind ??= 'collection'
  if (!n || n !== entries.length) return result
  if (n === 1) {
    result.shareName ??= name(entries[0].name)
    if (entries[0].folder !== undefined) result.shareKind ??= entries[0].folder ? 'folder' : 'file'
  }
  if (entries.every((entry) => entry.folder === false)) {
    result.files ??= n
    const bytes = entries.reduce((sum, item) => sum + (count(item.size) ?? NaN), 0)
    result.size ??= count(bytes)
  }
  return result
}

const QUALITY = [
  /(?<![a-z0-9])(?:2160p|4k|1080[pi]|720p|480p)(?![a-z0-9])/i,
  /(?<![a-z0-9])(?:remux|blu-?ray|bdrip|web-?dl|webrip|hdtv|dvdrip)(?![a-z0-9])/i,
  /(?<![a-z0-9])(?:hdr10\+|hdr10|hdr|dovi|dv|dolby[ .]vision)(?=$|[^a-z0-9+])/i,
  /(?<![a-z0-9])(?:x26[45]|h\.?26[45]|hevc|avc|av1)(?![a-z0-9])/i,
]
// [spec: telegram/quality]
export function withQuality(title: string, ...sources: (string | undefined)[]) {
  const added = QUALITY.flatMap((pattern) => {
    if (pattern.test(title)) return []
    for (const source of sources) {
      const found = source && pattern.exec(source.replace(/\.[a-z0-9]{2,4}$/i, ''))?.[0]
      if (found) return [found]
    }
    return []
  })
  return added.length ? `${title} ${added.join(' ')}` : title
}
