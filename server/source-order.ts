import { site } from './cardigann'
export function musicCategory(code: number) {
  return [3000, 3010, 3040, 3050, 3060].includes(code)
}

export function bookCategory(code: number) {
  return code === 7000 || code === 7020 || code === 3030
}

export const batchSize = 3

function family(code: number) {
  if (musicCategory(code)) return 'music'
  if (code === 3030) return 'audiobook'
  if (code === 7000 || code === 7020) return 'ebook'
  if ([2, 5].includes(Math.floor(code / 1000))) return 'video'
  return 'other'
}

function priority(platform: string, cat: number[]) {
  if (platform.startsWith('telegram:')) return 3
  if (!platform.startsWith('bt:')) return 0
  const rule = site(platform)
  if (!rule.login) return 3
  const target = family(cat[0])
  if (target === 'music' && ['dicmusic', 'orpheus', 'redacted', 'desigaane'].includes(rule.id)) return 1
  const families = new Set(rule.categories.map(({ code }) => family(code)))
  families.delete('other')
  return families.size === 1 && families.has(target) ? 1 : 2
}

export function sourceBatches<T extends { platform: string }>(sources: T[], cat: number[]) {
  const groups: T[][] = [[], [], [], []]
  for (const source of sources) groups[priority(source.platform, cat)].push(source)
  const batches: T[][] = []
  for (const group of groups)
    for (let i = 0; i < group.length; i += batchSize) batches.push(group.slice(i, i + batchSize))
  return batches
}
