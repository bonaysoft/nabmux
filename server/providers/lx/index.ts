import { z } from 'zod'
import artifact from '../../../shared/lx-sources.json'
import {
  type LxArtifact,
  type LxPlatform,
  type LxRule,
  type LxSource,
  lxPlatforms,
  lxQualities,
  lxQualityForTier,
  lxTierOf,
  type LxTier,
} from '../../../shared/lx'
import { search as searchNetease } from '../netease'
import { webMusicUnavailable } from '../music-web-platform'
import type { MusicPlatform, SearchTrack } from '../ports'
import { searchQQ } from '../qqmusic/search'
import { searchKuwo } from '../kuwo/search'
import { searchMigu } from '../migu'
import { lxHosts } from './hosts'
import { searchKugou, kugouRuleVariables } from './kugou'
import { resolveLxRule } from './rules'

const step = z.object({
  method: z.string().min(1),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().optional(),
})
const ruleSchema = z.object({
  platform: z.enum(lxPlatforms),
  quality: z.enum(lxQualities),
  steps: z.array(step),
  audio: z.string().min(1),
  audioHeaders: z.record(z.string(), z.string()).optional(),
})
const sourceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string(),
  author: z.string(),
  homepage: z.string(),
  script: z.string(),
  sha256: z.string(),
  hosts: z.array(z.string()),
  rules: z.array(ruleSchema),
})
const artifactSchema = z.object({
  source: z.string(),
  revision: z.string(),
  sources: z.array(sourceSchema),
})
const parsed = artifactSchema.safeParse(artifact)
if (!parsed.success) throw new Error('The compiled LX source snapshot is invalid.')
export const lxArtifact = parsed.data as LxArtifact
export { lxHosts }

const tierOrder: LxTier[] = ['standard', 'exhigh', 'lossless', 'hires']

const searchers: Record<LxPlatform, (q: string) => Promise<SearchTrack[]>> = {
  wy: (q) => searchNetease(null, q),
  tx: (q) => searchQQ(null, q),
  kw: (q) => searchKuwo(null, q),
  kg: (q) => searchKugou(q),
  mg: (q) => searchMigu(null, q),
}

const prefix = /^(wy|tx|kw|kg|mg)-(.+)$/

function tiersFor(rules: LxRule[], platform: LxPlatform): LxTier[] {
  const tiers = new Set(rules.filter((rule) => rule.platform === platform).map((rule) => lxTierOf(rule.quality)))
  return tierOrder.filter((tier) => tiers.has(tier))
}

function allTiers(rules: LxRule[]): LxTier[] {
  const tiers = new Set(rules.map((rule) => lxTierOf(rule.quality)))
  return tierOrder.filter((tier) => tiers.has(tier))
}

function platformOf(trackId: string): { platform: LxPlatform; id: string } | null {
  const match = prefix.exec(trackId)
  if (!match) return null
  return { platform: match[1] as LxPlatform, id: match[2] }
}

function definition(source: LxSource) {
  const platforms = [...new Set(source.rules.map((rule) => rule.platform))]
  const platform: MusicPlatform = {
    id: `lx:${source.id}`,
    open() {
      return {
        account: async () => null,
        async resolve(input) {
          const parsedId = platformOf(input.trackId)
          if (!parsedId) throw webMusicUnavailable('provider_unavailable', 'The LX track identity is invalid.')
          const rule = source.rules.find(
            (candidate) =>
              candidate.platform === parsedId.platform &&
              candidate.quality === lxQualityForTier[input.quality as LxTier],
          )
          if (!rule)
            throw webMusicUnavailable('provider_unavailable', `${source.name} does not offer this download quality.`)
          const extra = parsedId.platform === 'kg' ? await kugouRuleVariables(parsedId.id) : {}
          return resolveLxRule(
            rule,
            {
              id: parsedId.id,
              platform: parsedId.platform,
              title: input.title,
              artists: input.artists,
              album: input.album,
              durationMs: input.durationMs,
            },
            extra,
          )
        },
      }
    },
  }
  async function search(_account: unknown, q: string): Promise<SearchTrack[]> {
    const term = q.trim()
    if (!term) return []
    if (term.length > 300) throw new Error('Music search query is too long.')
    const settled = await Promise.allSettled(platforms.map((code) => searchers[code](term)))
    const fulfilled = settled.filter(
      (result): result is PromiseFulfilledResult<SearchTrack[]> => result.status === 'fulfilled',
    )
    if (!fulfilled.length) {
      const failure = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected')
      throw failure?.reason ?? new Error('LX source search failed')
    }
    const tracks = new Map<string, SearchTrack>()
    for (const [index, result] of settled.entries()) {
      if (result.status !== 'fulfilled') continue
      const code = platforms[index]
      const qualities = tiersFor(source.rules, code)
      for (const track of result.value) {
        const id = `${code}-${track.id}`
        if (tracks.has(id)) continue
        tracks.set(id, {
          id,
          title: track.title,
          artists: track.artists,
          album: track.album,
          durationMs: track.durationMs,
          coverUrl: track.coverUrl,
          release: track.release,
          qualities,
        })
        if (tracks.size >= 30) break
      }
      if (tracks.size >= 30) break
    }
    return [...tracks.values()]
  }
  return {
    id: `lx:${source.id}`,
    type: 'music' as const,
    platform,
    name: source.name,
    homepage: source.homepage,
    version: source.version,
    community: true,
    search,
    qualities: allTiers(source.rules),
    fields: [],
    importable: false,
    required: false,
    probe: '晴天',
  }
}

export const lxMusicCatalogues = lxArtifact.sources.filter((source) => source.rules.length).map(definition)
