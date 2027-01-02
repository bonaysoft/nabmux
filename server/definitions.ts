import { HTTPException } from 'hono/http-exception'
import type { Locale } from '../shared/locale'
import { type MusicPlatform, musicCatalogues, type SearchTrack } from './providers'

type Definition = { id: string; name: string | Record<Locale, string> }
type MusicDefinition = Definition & {
  type: 'music'
  homepage: string
  fields: string[]
  importable: boolean
  required: boolean
  probe: string
  qualities: string[]
  platform: MusicPlatform
  search: (account: unknown, q: string) => Promise<SearchTrack[]>
  community?: boolean
  version?: string
}
type SiteDefinition = Definition & {
  type: 'site'
  search: (credentials: unknown, q: string) => Promise<{ title: string; url: string }[]>
}
export function registry(entries: (MusicDefinition | SiteDefinition)[]) {
  const definitions = new Map(entries.map((entry) => [entry.id, entry]))
  if (definitions.size !== entries.length) throw new Error('Duplicate indexer definition')
  return definitions
}
const definitions = registry(musicCatalogues)
export const nameIn = (name: Definition['name'], locale: Locale) => (typeof name === 'string' ? name : name[locale])
export const directory = (locale: Locale) =>
  [...definitions.values()].map((d) => ({
    id: d.id,
    name: nameIn(d.name, locale),
    type: d.type,
    ...(d.type === 'music'
      ? {
          importable: d.importable,
          fields: d.fields,
          required: d.required,
          qualities: d.qualities,
          ...(d.community && { community: true }),
          ...(d.version && { version: d.version }),
        }
      : {}),
    browserSync: d.type === 'music' && !!d.platform.browser,
    signIn: d.type === 'music' ? d.platform.browser?.signIn : undefined,
    directMedia: d.type === 'music' && d.platform.directMediaHost ? true : undefined,
  }))
export const musicIds = [...definitions.values()].filter((d) => d.type === 'music').map((d) => d.id)
export function music(id: string) {
  const definition = definitions.get(id)
  if (definition?.type !== 'music') throw new HTTPException(404)
  return definition
}
