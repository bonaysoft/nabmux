import { TunnelError } from '../../network'
import { webMusicUnavailable } from '../music-web-platform'
import type { MusicPlatform, SearchTrack } from '../ports'
import { verifyAudio } from './audio'
import { openMusic } from './open'
import type { Catalogue, Keys } from './request'

function credentials(c: Catalogue, account: unknown): Keys {
  if (c.optional && account === null) return {}
  const keys: Keys = {}
  for (const name of c.credentials ?? []) {
    const value = (account as Keys | null)?.[name]
    if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value))
      throw webMusicUnavailable('authentication_required', 'Missing credentials')
    keys[name] = value.trim()
  }
  return keys
}
function adapter(c: Catalogue) {
  const probe = 'love'
  async function search(account: unknown, q: string) {
    const keys = credentials(c, account)
    const results = await c.search(q, keys)
    const tracks = results.filter((t) => t.id && t.title).slice(0, 30)
    if (results.length && !tracks.length) throw webMusicUnavailable('malformed_response', 'Missing track identities')
    return tracks
  }
  const platform: MusicPlatform = {
    id: c.id,
    ...(c.signIn &&
      c.credentials?.join() === 'cookie' && {
        browser: {
          signIn: c.signIn,
          fromCookies(read) {
            const cookie = Object.entries(read(c.host))
              .map(([name, value]) => `${name}=${value}`)
              .join('; ')
            return cookie ? { cookie } : null
          },
        },
      }),
    open(account) {
      return {
        async account() {
          if (!c.credentials || !account || !(await search(account, probe)).length) return null
          return { externalAccountId: c.id, displayName: c.name, avatarUrl: null }
        },
        async resolve({ verified, quality }) {
          if (!verified || quality !== verified.quality)
            throw webMusicUnavailable('removed_or_unlicensed', 'No authorized file')
          return verified
        },
      }
    },
  }
  return {
    id: c.id,
    name: c.name,
    homepage: c.homepage,
    type: 'music' as const,
    platform,
    probe,
    importable: !!c.credentials,
    fields: c.credentials ?? [],
    required: !!c.credentials && !c.optional,
    qualities: c.media ? ['standard', 'lossless'] : [],
    async search(account: unknown, q: string): Promise<SearchTrack[]> {
      const tracks = await search(account, q)
      const keys = credentials(c, account)
      await Promise.all(
        tracks
          .filter((t) => t.file)
          .map(async (t) => {
            if (!t.file) return
            try {
              t.verified = await verifyAudio(c, t.file, keys)
            } catch (error) {
              if (error instanceof TunnelError) throw error
            }
          }),
      )
      return tracks.map(({ file, ...track }) => ({
        ...track,
        qualities: track.verified ? [track.verified.quality] : [],
      }))
    },
  }
}
export const catalogues = openMusic.map(adapter)
