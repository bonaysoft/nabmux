import type { LxArtifact } from '../../../shared/lx'
import artifact from '../../../shared/lx-sources.json'

const sources = (artifact as LxArtifact).sources
export const lxHosts = [...new Set(sources.flatMap((source) => source.hosts))].sort((a, b) =>
  a < b ? -1 : a > b ? 1 : 0,
)
