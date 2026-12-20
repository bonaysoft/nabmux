import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import CryptoJS from 'crypto-js'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { beforeEach, expect, test, vi } from 'vitest'
import channels from '../shared/telegram-channels.json'
import type { Env } from './auth'
import { type C, digest, open, seal } from './auth'
import { musicFetch } from './network'
import { MusicResourceUnavailableError } from './providers'
import * as shareCheck from './share-check'
import { withQuality } from './share-details'
import app from './worker'

vi.mock('../artifacts/rules.json', async (original) => {
  const { default: rules } = await original<{ default: Record<string, unknown> }>()
  const books = rules['bt:Jackett:0:ebookbay'] as { search: { paths: unknown[] } }
  return {
    default: {
      ...rules,
      'bt:Torznab:0:sample': { id: 'sample', base: 'https://proxy.invalid/' },
      'bt:Jackett:0:ebookbay': { ...books, search: { ...books.search, paths: books.search.paths.slice(0, 1) } },
    },
  }
})

const provider = vi.hoisted(() => ({
  audius: vi.fn(async () => [{ id: '42', title: 'Audius Song', artists: ['D'] }]),
  account: vi.fn(
    async (): Promise<{ externalAccountId: string; displayName: string; avatarUrl: null } | null> => ({
      externalAccountId: '123',
      displayName: 'Music',
      avatarUrl: null,
    }),
  ),
  qq: vi.fn(async () => [{ id: '42', title: 'QQ Song', artists: ['X', 'Y'], album: 'Album', durationMs: 123000 }]),
  kuwo: vi.fn(async () => [{ id: '42', title: 'Kuwo Song', artists: ['Z'] }]),
  resolve: vi.fn(async () => ({
    url: 'https://example.org/recording',
    headers: {},
    extension: 'mp3',
    contentType: 'audio/mpeg',
  })),
}))
vi.mock('./providers', async (original) => {
  const real = await original<typeof import('./providers')>()
  const searches = new Map([
    ['netease', async () => [{ id: '42', title: 'Song & <test>', artists: ['Me'] }]],
    ['qqmusic', provider.qq],
    ['kuwo', provider.kuwo],
    ['audius', provider.audius],
  ])
  return {
    ...real,
    musicCatalogues: real.musicCatalogues.map((d) =>
      searches.has(d.id)
        ? {
            ...d,
            search: searches.get(d.id),
            platform: { ...d.platform, open: () => provider },
          }
        : d,
    ),
  }
})
let env: Env['Bindings']
const origin = 'https://example.org'
const call = (path: string, body?: unknown, key = 'client', cookie = '') =>
  app.request(
    origin + path,
    {
      headers: { Authorization: `Bearer ${key}`, Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    },
    env,
  )
async function owner() {
  return (await call('/auth/login', { username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD })).headers
    .get('set-cookie')!
    .split(';')[0]
}
type SyncKey = { id: string; password: string }
async function syncKey(cookie: string, exit = 'direct') {
  return (await (await call('/admin/cookie-syncs', { exit }, '', cookie)).json()) as SyncKey
}
let clock = Date.now() - 3_600_000
function upload(
  key: SyncKey,
  jar: Record<string, Record<string, string>>,
  { type = 'legacy', gzip = false, password = key.password } = {},
) {
  const cookie_data = Object.fromEntries(
    Object.entries(jar).map(([domain, values]) => [
      domain,
      Object.entries(values).map(([name, value]) => ({
        name,
        value,
        domain: `.${domain}`,
        path: '/',
        hostOnly: false,
      })),
    ]),
  )
  const passphrase = CryptoJS.MD5(`${key.id}-${password}`).toString().substring(0, 16)
  const snapshot = JSON.stringify({ cookie_data, update_time: new Date(++clock).toISOString() })
  const encrypted =
    type === 'legacy'
      ? CryptoJS.AES.encrypt(snapshot, passphrase).toString()
      : CryptoJS.AES.encrypt(snapshot, CryptoJS.enc.Utf8.parse(passphrase), {
          iv: CryptoJS.enc.Hex.parse('00000000000000000000000000000000'),
        }).toString()
  const body = JSON.stringify({ uuid: key.id, encrypted, crypto_type: type })
  return app.request(
    `${origin}/cookiecloud/update`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) },
      body: gzip ? gzipSync(body) : body,
    },
    env,
  )
}
const qq = (musicKey: string) => ({ 'qq.com': { uin: 'o0123', qqmusic_key: musicKey } })
const qqAccount = (musicKey: string) => ({ musicId: '123', musicKey, expiresAt: null })
const keys = new Map<string, SyncKey>()
let db: DatabaseSync
const upgrade = readFileSync('migrations/0003_indexers.sql', 'utf8')
beforeEach(async () => {
  vi.clearAllMocks()
  keys.clear()
  db = new DatabaseSync(':memory:')
  db.exec(readFileSync('migrations/0001_music.sql', 'utf8'))
  db.exec(readFileSync('migrations/0002_source_exits.sql', 'utf8'))
  db.exec('DROP VIEW new_installation')
  db.prepare('INSERT INTO client_keys(id,digest,created_at,updated_at) VALUES(?,?,?,?)').run(
    'test',
    await digest('client'),
    0,
    0,
  )
  db.exec(upgrade)
  db.exec(readFileSync('migrations/0004_cookie_syncs.sql', 'utf8'))
  db.exec(readFileSync('migrations/0005_download_only_music.sql', 'utf8'))
  db.exec(readFileSync('migrations/0006_drop_indexer_names.sql', 'utf8'))
  db.exec(readFileSync('migrations/0007_source_recovery.sql', 'utf8'))
  db.exec(readFileSync('migrations/0008_client_protocols.sql', 'utf8'))
  db.exec(readFileSync('migrations/0009_channel_health.sql', 'utf8'))
  env = {
    DB: {
      prepare: (sql: string) => ({
        bind: (...values: string[]) => ({
          first: () => db.prepare(sql).get(...values),
          all: () => ({ results: db.prepare(sql).all(...values) }),
          run: () => db.prepare(sql).run(...values),
        }),
        all: () => ({ results: db.prepare(sql).all() }),
      }),
      batch: async (statements: { run: () => { changes: number | bigint } }[]) =>
        statements.map((statement) => ({ meta: { changes: Number(statement.run().changes) } })),
    } as unknown as D1Database,
    MASTER_KEY: 'a'.repeat(64),
    ADMIN_USERNAME: 'owner',
    ADMIN_PASSWORD: 'test password',
    OIDC_CLIENT_ID: 'client',
    OIDC_ISSUER: origin,
  }
})
test('[spec: music/private] deny anonymous API and wrong owner', async () => {
  for (const path of ['/api?t=caps', '/admin/sources']) expect((await call(path, undefined, '')).status).toBe(401)
  expect((await call('/admin/me')).status).toBe(401)
})
test('[spec: music/connect] a synced account shows its state and never exposes the credential', async () => {
  const cookie = await owner()
  const key = await syncKey(cookie)
  expect((await upload(key, { 'music.163.com': { MUSIC_U: 'sensitive-cookie' } })).status).toBe(200)
  expect(provider.account).toHaveBeenCalledTimes(1)
  const sources = await (await call('/admin/sources', undefined, '', cookie)).text()
  expect(sources).toContain('Music')
  expect(sources).not.toContain('sensitive-cookie')
  expect(JSON.parse(sources).sources[0]).toMatchObject({ id: 'netease', sync: key.id, connected: true })
})
test('[spec: music/search] emit an escaped title and stable id', async () => {
  const feed = await (await call('/api?t=music&q=Song&source=netease')).text()
  expect(feed).toContain('Song &amp; &lt;test&gt;')
  expect(feed).toContain('netease:track:42')
  expect(feed).toContain('audio/mpeg')
})
test('[spec: music/search] offer each quality as an HTTP release named by its format', async () => {
  const feed = await (await call('/api?t=music&q=Song&source=netease')).text()
  const titles = [...feed.matchAll(/<title>([^<]+)<\/title>/g)].map((m) => m[1]).slice(1)
  expect(titles).toEqual([
    'Me - Song &amp; &lt;test&gt; [FLAC]',
    'Me - Song &amp; &lt;test&gt; [MP3 320]',
    'Me - Song &amp; &lt;test&gt; [MP3]',
  ])
  expect(feed).toContain('netease:track:42:lossless')
  expect(feed).toContain('audio/flac')
  expect(feed.match(/name="protocol" value="http"/g)).toHaveLength(3)
  const only = await (await call('/api?t=music&q=Song&source=netease&quality=exhigh')).text()
  expect(only.match(/<item>/g)).toHaveLength(1)
  expect((await call('/api?t=music&q=Song&source=netease&quality=hires')).status).toBe(400)
})
test('[spec: music/search-retrievable] offer a recording only at the qualities its search allowed', async () => {
  provider.qq.mockResolvedValueOnce([
    { id: '42', title: 'Granted', artists: ['X'], qualities: ['exhigh'] },
    { id: '43', title: 'Refused', artists: ['Y'], qualities: [] },
  ] as never)
  const feed = await (await call('/api?t=music&q=Song&source=qqmusic')).text()
  const titles = [...feed.matchAll(/<title>([^<]+)<\/title>/g)].map((m) => m[1]).slice(1)
  expect(titles).toEqual(['X - Granted [MP3 320]'])
})
test('[spec: music/retrieve] stream authorized audio and refuse tampering', async () => {
  const feed = await (await call('/api?t=music&q=Song&source=netease')).text()
  const url = new URL(feed.match(/enclosure url="([^"]+)"/)?.[1] ?? '')
  expect((await call(`${url.pathname}x`)).status).toBe(401)
  const recording = new Uint8Array(1024).fill(0x55)
  recording.set([0xff, 0xfb, 0x90, 0x64])
  const upstream = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => new Response(recording, { headers: { 'Content-Type': 'audio/mpeg' } }))
  try {
    const response = await call(url.pathname, undefined, '')
    expect(response.headers.get('Content-Disposition')).toBe(
      `attachment; filename="Song & <test>.mp3"; filename*=UTF-8''Song%20%26%20%3Ctest%3E.mp3`,
    )
    const file = new Uint8Array(await response.arrayBuffer())
    expect(new TextDecoder().decode(file.slice(0, 3))).toBe('ID3')
    expect(new TextDecoder().decode(file)).toContain('Song & <test>')
    expect(file.slice(-recording.length)).toEqual(recording)
    await upload(await syncKey(await owner()), { 'music.163.com': { MUSIC_U: 'secret' } })
    expect((await call(url.pathname)).status).toBe(410)
  } finally {
    upstream.mockRestore()
  }
})
test('[spec: music/retrieve] refuse a preview-only track but report a temporary platform block as retryable', async () => {
  const feed = await (await call('/api?t=music&q=Song&source=netease')).text()
  const url = new URL(feed.match(/enclosure url="([^"]+)"/)?.[1] ?? '')
  const refusal = (reason: 'trial_only' | 'risk_control' | 'rate_limited', status: 'unavailable' | 'unknown') =>
    new MusicResourceUnavailableError(reason, { status, reason, providerCode: null, providerDetails: {} })
  provider.resolve.mockRejectedValueOnce(refusal('trial_only', 'unavailable'))
  expect((await call(url.pathname, undefined, '')).status).toBe(409)
  for (const reason of ['risk_control', 'rate_limited'] as const) {
    provider.resolve.mockRejectedValueOnce(refusal(reason, 'unknown'))
    const response = await call(url.pathname, undefined, '')
    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('60')
    expect(await response.text()).toMatch(/later/)
  }
  // [spec: language/server-messages]
  provider.resolve.mockRejectedValueOnce(refusal('rate_limited', 'unknown'))
  expect(await (await call(url.pathname, undefined, '', 'locale=zh')).text()).toContain('请求过于频繁')
})
test('[spec: music/boundary] no private library or provider APIs for index clients', async () => {
  expect((await call('/v1/sources')).status).toBe(404)
  for (const op of ['auth', 'resolve', 'playlists', 'import', 'account', 'availability'])
    expect((await call(`/v1/netease/${op}`, {})).status).toBe(404)
  expect((await call('/api?t=caps', undefined, '')).headers.get('www-authenticate')).toBe('Bearer')
})
test('[spec: music/federated] independent provider ids, pagination and source selection', async () => {
  const feed = await (await call('/api?t=music&q=test&quality=standard')).text()
  expect([...feed.matchAll(/<guid[^>]+>([^<]+)/g)].map((m) => m[1])).toEqual([
    'netease:track:42:standard',
    'qqmusic:track:42:standard',
    'kuwo:track:42:standard',
  ])
  expect(feed).toContain('name="durationms" value="123000"')
  const filtered = await (await call('/api?t=search&q=test&source=kuwo')).text()
  expect(filtered).toContain('Kuwo Song')
  expect(filtered).not.toContain('QQ Song')
  expect(filtered).not.toContain('FLAC')
  const page = await (await call('/api?t=music&q=test&quality=standard&offset=1&limit=1')).text()
  expect(page).toContain('QQ Song')
  expect(page).toContain('offset="1" total="3"')
  expect(page.match(/<item>/g)).toHaveLength(1)
  expect((await call('/api?t=music&q=test&source=unknown')).status).toBe(400)
})
test('[spec: music/federated] report a partial outage and refuse an entirely failed search', async () => {
  provider.qq.mockRejectedValueOnce(new Error('secret'))
  const response = await call('/api?t=music&q=test')
  expect(response.headers.get('X-Failed-Sources')).toBe('qqmusic')
  const feed = await response.text()
  expect(feed).toContain('Kuwo Song')
  expect(feed).not.toContain('secret')
  provider.kuwo.mockRejectedValueOnce(new Error('outage'))
  expect((await call('/api?t=music&q=test&source=kuwo')).status).toBe(502)
})
test('[spec: music/admin] issue API access without granting account import', async () => {
  const cookie = await owner()
  const { key } = (await (await call('/admin/keys', {}, '', cookie)).json()) as { key: string }
  expect((await call('/api?t=caps', undefined, key)).status).toBe(200)
  expect((await call('/admin/cookie-syncs', { exit: 'direct' }, key)).status).toBe(401)
  expect((await call('/admin/search?q=music', undefined, '', cookie)).status).toBe(200)
  expect(await (await call('/admin/keys', undefined, '', cookie)).text()).toContain(key.slice(0, 10))
})

test('[spec: music/admin] start PKCE with Workers-compatible redirect handling', async () => {
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ issuer: origin, authorization_endpoint: `${origin}/authorize` }))
  try {
    const response = await call('/auth/login')
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toContain('code_challenge_method=S256')
    expect(fetcher).toHaveBeenCalledWith(`${origin}/.well-known/openid-configuration`, { redirect: 'manual' })
  } finally {
    fetcher.mockRestore()
  }
})

test('[spec: sign-in/other-account] another account is sent back to choose an account without a session', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' }
  let sub = 'stranger'
  let nonce = ''
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.endsWith('/.well-known/openid-configuration'))
      return Response.json({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        jwks_uri: `${origin}/jwks`,
      })
    if (url === `${origin}/jwks`) return Response.json({ keys: [jwk] })
    const id_token = await new SignJWT({ nonce, name: 'owner', preferred_username: 'owner' })
      .setProtectedHeader({ alg: 'RS256', kid: 'k' })
      .setIssuer(origin)
      .setAudience('client')
      .setSubject(sub)
      .setExpirationTime('5m')
      .sign(privateKey)
    return Response.json({ id_token })
  })
  const signIn = async () => {
    const login = await call('/auth/login?prompt=select_account')
    const location = new URL(login.headers.get('location')!)
    expect(location.searchParams.get('prompt')).toBe('select_account')
    nonce = location.searchParams.get('nonce')!
    const pending = login.headers.get('set-cookie')!.split(';')[0]
    return call(`/auth/callback?code=c&state=${location.searchParams.get('state')}`, undefined, '', pending)
  }
  try {
    const denied = await signIn()
    expect(denied.status).toBe(302)
    expect(denied.headers.get('location')).toBe('/?denied')
    expect(denied.headers.get('set-cookie') ?? '').not.toContain('__Host-index')
    sub = 'owner'
    const admitted = await signIn()
    expect(admitted.headers.get('location')).toBe('/')
    expect(admitted.headers.get('set-cookie')).toMatch(/__Host-index=[^;]+/)
    const cookie = admitted.headers
      .getSetCookie()
      .find((value) => value.startsWith('__Host-index='))!
      .split(';')[0]
    expect((await call('/admin/me', undefined, '', cookie)).status).toBe(200)
    env.OIDC_CLIENT_ID = 'different'
    expect((await call('/admin/me', undefined, '', cookie)).status).toBe(401)
  } finally {
    fetcher.mockRestore()
  }
})

test('[spec: music/selection] fresh grant selects lossless and keeps platform URL private', async () => {
  const cookie = await owner()
  const results = (await (await call('/admin/search?q=test&source=netease', undefined, '', cookie)).json()) as {
    items: { url: string }[]
  }
  const token = new URL(results.items[0].url).pathname.slice('/dl/'.length)
  const input = { token, quality: 'lossless' }
  expect((await call('/admin/tracks', { ...input, token: 'bad' }, '', cookie)).status).toBe(401)
  expect((await call('/admin/tracks', input)).status).toBe(401)
  const response = await call('/admin/tracks', input, '', cookie)
  expect(response.status).toBe(200)
  const data = (await response.json()) as { url: string }
  expect(provider.resolve).toHaveBeenCalledWith({ trackId: '42', quality: 'lossless' })
  expect(data.url).toMatch(/^https:\/\/example\.org\/dl\//)
  expect(data.url).not.toContain('recording')
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: 'Access denied' }))
  try {
    expect((await call(new URL(data.url).pathname)).status).toBe(502)
  } finally {
    fetcher.mockRestore()
  }
})

test('[spec: music/federated] each enclosure pins the provider, song and album for tagging', async () => {
  const feed = await (await call('/api?t=music&q=test&quality=standard')).text()
  const urls = [...feed.matchAll(/enclosure url="([^"]+)"/g)].map((m) => new URL(m[1]))
  expect(urls).toHaveLength(3)
  const tickets = await Promise.all(
    urls.map((url) =>
      open<{ id: string; input: { trackId: string }; tags: { album: string } }>(
        { env } as C,
        'track',
        url.pathname.slice(4),
      ),
    ),
  )
  expect(tickets.map((t) => [t.id, t.input.trackId])).toEqual([
    ['netease', '42'],
    ['qqmusic', '42'],
    ['kuwo', '42'],
  ])
  expect(tickets[1].tags.album).toBe('Album')
})

test('[spec: music/egress] only owners can select a bound tunnel and check its region', async () => {
  const cookie = await owner()
  const trace = vi.fn(async () => new Response('loc=CA\ncolo=YYZ\nip=192.0.2.1\n'))
  Object.assign(env, { EXIT_HOME: { fetch: trace } })
  expect((await call('/admin/exits')).status).toBe(401)
  expect((await call('/admin/exits/check', { exit: 'home' })).status).toBe(401)
  expect((await call('/admin/exits/qqmusic', { exit: 'home' })).status).toBe(401)
  expect(await (await call('/admin/exits/check', { exit: 'home' }, '', cookie)).json()).toEqual({
    region: 'CA',
    colo: 'YYZ',
  })
  expect(trace).toHaveBeenCalledOnce()
  expect((await call('/admin/exits/qqmusic', { exit: 'https://example.com' }, '', cookie)).status).toBe(400)
  expect((await call('/admin/exits/qqmusic', { exit: 'unknown' }, '', cookie)).status).toBe(400)
  expect((await call('/admin/exits/qqmusic', { exit: 'home' }, '', cookie)).status).toBe(200)
  expect((await upload(await syncKey(cookie), qq('credential'))).status).toBe(200)
  const result = await (await call('/admin/exits', undefined, '', cookie)).json()
  expect(result).toMatchObject({
    exits: ['direct', 'home'],
    sources: [
      { id: 'netease', exit: 'direct' },
      { id: 'qqmusic', exit: 'home' },
      { id: 'kuwo', exit: 'direct' },
    ],
  })
})
test('[spec: music/egress] tunnel loss cannot send audio directly, and reassignment invalidates tickets', async () => {
  const cookie = await owner()
  const tunnel = vi.fn(async () => {
    throw new Error('offline')
  })
  Object.assign(env, { EXIT_HOME: { fetch: tunnel } })
  const assign = (exit: string) => call('/admin/exits/qqmusic', { exit }, '', cookie)
  await assign('home')
  const feed = await (await call('/api?t=music&q=test&source=qqmusic&quality=standard')).text()
  const path = new URL(feed.match(/enclosure url="([^"]+)"/)?.[1] ?? '').pathname
  const direct = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected'))
  try {
    provider.resolve.mockResolvedValueOnce({
      url: 'https://stream.qqmusic.qq.com/audio',
      headers: {},
      extension: 'mp3',
      contentType: 'audio/mpeg',
    })
    expect((await call(path)).status).toBe(502)
    expect(tunnel).toHaveBeenCalledOnce()
    Reflect.deleteProperty(env, 'EXIT_HOME')
    expect((await call(path)).status).toBe(503)
    expect((await call('/api?t=music&q=test&source=qqmusic')).status).toBe(502)
    await assign('direct')
    expect((await call(path)).status).toBe(410)
    expect(direct).not.toHaveBeenCalled()
  } finally {
    direct.mockRestore()
  }
})

test('[spec: music/egress] NetEase recordings come straight from its CDN while everything else uses the exit', async () => {
  const cookie = await owner()
  const recording = new Uint8Array(64).fill(0x55)
  recording.set([0xff, 0xfb, 0x90, 0x64])
  const audio = () => new Response(recording, { headers: { 'Content-Type': 'audio/mpeg' } })
  const tunnel = vi.fn(async (_url: string) => audio())
  Object.assign(env, { EXIT_HOME: { fetch: tunnel } })
  expect((await call('/admin/exits/netease', { exit: 'home' }, '', cookie)).status).toBe(200)
  const feed = await (await call('/api?t=music&q=Song&source=netease&quality=standard')).text()
  const path = new URL(feed.match(/enclosure url="([^"]+)"/)?.[1] ?? '').pathname
  const direct = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => audio())
  try {
    for (const url of ['https://m701.music.126.net/a/b.mp3', 'https://music.163.com/song/media/outer/url']) {
      provider.resolve.mockResolvedValueOnce({ url, headers: {}, extension: 'mp3', contentType: 'audio/mpeg' })
      expect((await call(path)).status).toBe(200)
    }
    expect(direct.mock.calls.map(([url]) => String(url))).toEqual(['https://m701.music.126.net/a/b.mp3'])
    expect(tunnel.mock.calls.map(([url]) => String(url))).toEqual(['https://music.163.com/song/media/outer/url'])
  } finally {
    direct.mockRestore()
  }
})

async function fresh() {
  db.exec(
    'DROP TABLE indexers; DROP TABLE cookie_syncs; DROP VIEW new_installation; DROP TABLE sources; DROP TABLE source_exits; DROP TABLE client_keys',
  )
  for (const file of [
    '0001_music',
    '0002_source_exits',
    '0003_indexers',
    '0004_cookie_syncs',
    '0005_download_only_music',
  ])
    db.exec(readFileSync(`migrations/${file}.sql`, 'utf8'))
  db.exec(upgrade)
  db.exec(readFileSync('migrations/0006_drop_indexer_names.sql', 'utf8'))
  db.exec(readFileSync('migrations/0007_source_recovery.sql', 'utf8'))
  db.exec(readFileSync('migrations/0008_client_protocols.sql', 'utf8'))
  db.exec(readFileSync('migrations/0009_channel_health.sql', 'utf8'))
  const cookie = await owner()
  const { key } = (await (await call('/admin/keys', {}, '', cookie)).json()) as { key: string }
  return { cookie, key }
}
async function add(cookie: string, exit = 'direct', credential = 'secret-cookie') {
  const key = await syncKey(cookie, exit)
  expect((await upload(key, qq(credential))).status).toBe(200)
  const { sources } = (await (await call('/admin/sources', undefined, '', cookie)).json()) as {
    sources: { id: string; sync?: string }[]
  }
  const id = sources.find((source) => source.sync === key.id)?.id ?? ''
  expect((await call(`/admin/exits/${id}`, { exit }, '', cookie)).status).toBe(200)
  const enabled = await app.request(
    `${origin}/admin/indexers/${id}`,
    {
      method: 'PUT',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    },
    env,
  )
  expect(enabled.status).toBe(200)
  keys.set(id, key)
  return id
}
function change(cookie: string, id: string, enabled?: boolean) {
  return app.request(
    `${origin}/admin/indexers/${id}`,
    {
      method: enabled === undefined ? 'DELETE' : 'PUT',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: enabled === undefined ? undefined : JSON.stringify({ enabled }),
    },
    env,
  )
}
test('[spec: indexers/add] tests and cancellation create nothing, only a successful proof saves', async () => {
  const { cookie, key } = await fresh()
  const list = async () => (await call('/admin/sources', undefined, '', cookie)).json()
  const initial = (await list()) as { sources: unknown[]; directory: { type: string; id: string }[] }
  expect(initial.sources).toEqual([])
  expect(initial.directory.filter((v) => v.type === 'music')).toMatchObject(
    [
      'netease',
      'qqmusic',
      'kuwo',
      'migu',
      'qianqian',
      '5sing',
      'audius',
      'jamendo',
      'ccmixter',
      'fma',
      'wikimediacommons',
      'opengameart',
      'soundcloud',
    ].map((id) => ({ id })),
  )
  expect(await (await call('/api?t=music&q=test', undefined, key)).text()).not.toContain('<item>')
  expect(provider.qq).not.toHaveBeenCalled()
  expect(provider.kuwo).not.toHaveBeenCalled()
  const input = { platform: 'audius', exit: 'direct' }
  expect((await call('/admin/indexer-tests', { ...input, platform: 'qqmusic' }, '', cookie)).status).toBe(400)
  expect((await call('/admin/indexers', input, '', cookie)).status).toBe(400)
  provider.audius.mockRejectedValueOnce(new Error('secret'))
  expect((await call('/admin/indexer-tests', input, '', cookie)).status).toBe(502)
  const proof = await (await call('/admin/indexer-tests', input, '', cookie)).json()
  expect(await list()).toMatchObject({ sources: [] })
  const saved = await call('/admin/indexers', proof, '', cookie)
  expect(saved.status).toBe(201)
  expect((await call('/admin/indexers', proof, '', cookie)).status).toBe(409)
  const { id } = (await saved.json()) as { id: string }
  expect(await list()).toMatchObject({ sources: [{ id, name: 'Audius', exit: 'direct', browserSync: false }] })
})
test('[spec: indexers/search] selected instance in console and RSS delivers its audio', async () => {
  const { cookie, key } = await fresh()
  const id = await add(cookie)
  await add(cookie)
  provider.qq.mockClear()
  const results = await (await call(`/admin/search?q=test&indexer=${id}`, undefined, '', cookie)).json()
  expect(results).toMatchObject({ items: [{ source: id, platform: 'qqmusic' }] })
  const feed = await (await call(`/api?t=music&q=test&quality=standard&source=${id}`, undefined, key)).text()
  expect(feed).toContain(`${id}:track:42:standard`)
  expect(provider.qq).toHaveBeenCalledTimes(2)
  expect(provider.kuwo).not.toHaveBeenCalled()
  const audio = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response('full recording', { headers: { 'Content-Type': 'audio/mpeg' } }))
  try {
    const path = new URL(feed.match(/enclosure url="([^"]+)"/)?.[1] ?? '').pathname
    expect(await (await call(path)).text()).toContain('full recording')
  } finally {
    audio.mockRestore()
  }
})
test('[spec: indexers/manage] status transitions and removal invalidate only the affected grants', async () => {
  const { cookie, key } = await fresh()
  const id = await add(cookie)
  const other = await add(cookie)
  const feed = async (id: string) => (await call(`/api?t=music&q=test&indexer=${id}`, undefined, key)).text()
  const path = async (id: string) => new URL((await feed(id)).match(/enclosure url="([^"]+)"/)?.[1] ?? '').pathname
  const old = await path(id)
  const kept = await path(other)
  expect(await (await change(cookie, id, true)).json()).toMatchObject({ id, name: 'QQ Music' })
  // [spec: language/server-messages]
  expect(await (await change(`${cookie}; locale=zh`, id, true)).json()).toMatchObject({ id, name: 'QQ 音乐' })
  // [spec: indexers/named-by-platform]
  const rename = { method: 'PUT', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' } }
  const body = JSON.stringify({ enabled: true, name: 'Renamed' })
  expect((await app.request(`${origin}/admin/indexers/${id}`, { ...rename, body }, env)).status).toBe(400)
  expect(
    (await call('/admin/indexer-tests', { platform: 'audius', exit: 'direct', name: 'x' }, '', cookie)).status,
  ).toBe(400)
  expect((await change(cookie, id, false)).status).toBe(200)
  expect(await feed(id)).not.toContain('<item>')
  expect((await call(old)).status).toBe(410)
  await change(cookie, id, true)
  expect((await call(old)).status).toBe(410)
  const next = await path(id)
  expect((await change(cookie, id)).status).toBe(204)
  expect(await feed(id)).not.toContain('<item>')
  expect((await call(next)).status).toBe(410)
  expect((await call('/admin/tracks', { token: kept.slice(4) }, '', cookie)).status).toBe(200)
})
test('[spec: indexers/upgrade] repeated migration preserves legacy credentials, filters, routes and tombstones', async () => {
  const cookie = await owner()
  db.exec('DROP TABLE indexers')
  const encrypted = await seal({ env } as C, 'source:qqmusic', {
    account: ['private-legacy-credential'],
    profile: { displayName: 'Original' },
  })
  db.prepare("INSERT INTO sources VALUES('qqmusic',?,'original',1,1,NULL)").run(encrypted)
  db.exec("INSERT INTO source_exits VALUES('qqmusic','home','r',1,1,NULL)")
  Object.assign(env, { EXIT_HOME: { fetch: vi.fn() } })
  db.exec(upgrade)
  db.exec(upgrade)
  const list = await (await call('/admin/sources', undefined, '', cookie)).text()
  expect(list).not.toContain('private-legacy-credential')
  expect(list).not.toContain(encrypted)
  expect(JSON.parse(list).sources).toMatchObject([
    { id: 'netease' },
    { id: 'qqmusic', account: 'Original', exit: 'home' },
    { id: 'kuwo' },
  ])
  expect(await (await call('/api?t=music&q=42')).text()).toContain('netease:track:42')
  expect(provider.qq).not.toHaveBeenCalled()
  expect(await (await call('/api?t=music&q=qqmusic:track:42')).text()).toContain('qqmusic:track:42')
  expect(provider.qq).toHaveBeenCalledWith(['private-legacy-credential'], 'qqmusic:track:42')
  await change(cookie, 'qqmusic')
  db.exec(upgrade)
  expect(await (await call('/api?t=music&q=test&source=qqmusic')).text()).not.toContain('<item>')
})

const linux = 'bt:Jackett:0:linuxtracker'
const archive = 'bt:Prowlarr:11:internetarchive'
const hash = '1234567890abcdef1234567890abcdef12345678'
const html =
  '<table class="torrent-table"><tbody><tr><td><a class="torrent-name" href="/torrents/' +
  hash +
  '/">Ubuntu</a></td><td><span class="category-badge">Ubuntu</span></td><td>Oct 30, 2026</td><td>2 MiB</td><td class="seeds">3</td><td class="leeches">0</td></tr></tbody></table>'
const docs = {
  response: {
    docs: [
      {
        identifier: 'bunny',
        title: 'Big Buck Bunny',
        mediatype: 'movies',
        item_size: 100,
        publicdate: '2021-10-18T08:30:29Z',
      },
    ],
  },
}
const torrent = 'd4:infod6:lengthi1e4:name1:x12:piece lengthi1e6:pieces20:12345678901234567890ee'
async function trackers(installation = fresh()) {
  const { cookie, key } = await installation
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'linuxtracker.org') return new Response(html)
    if (url.pathname === '/advancedsearch.php') return Response.json(docs)
    return new Response(torrent)
  })
  async function save(platform: string) {
    const test = await call('/admin/indexer-tests', { platform, exit: 'direct' }, '', cookie)
    expect(test.status).toBe(200)
    const result = await call('/admin/indexers', await test.json(), '', cookie)
    expect(result.status).toBe(201)
    return ((await result.json()) as { id: string }).id
  }
  return { cookie, key, upstream, save }
}
test('[spec: public-trackers/add] each pinned origin can produce an independent tested instance', async () => {
  const { cookie, save, upstream } = await trackers()
  try {
    const id = await save(linux)
    expect(await save(archive)).not.toBe(id)
    expect(await (await call('/admin/sources', undefined, '', cookie)).json()).toMatchObject({
      sources: expect.arrayContaining([
        expect.objectContaining({ platform: linux, search: true }),
        expect.objectContaining({ platform: archive, search: true }),
      ]),
    })
    for (const extra of [{ account: ['private'] }, { exit: 'lan' }, { login: 'token' }])
      expect(
        (await call('/admin/indexer-tests', { platform: linux, exit: 'direct', ...extra }, '', cookie)).status,
      ).toBe(400)
    expect(upstream).toHaveBeenCalledTimes(2)
  } finally {
    upstream.mockRestore()
  }
})
test('[spec: public-trackers/results] return actual fields, signed delivery, omit constant counts, revoke on disable', async () => {
  const { cookie, key, save, upstream } = await trackers()
  try {
    const id = await save(linux)
    await save(archive)
    const feed = await (await call('/api?t=search&q=Ubuntu&cat=4000', undefined, key)).text()
    for (const value of [
      'Ubuntu',
      'Fri, 30 Oct 2026 07:00:00 GMT',
      '2097152',
      '4020',
      'name="seeders" value="3"',
      'name="leechers" value="0"',
      'https://linuxtracker.org/torrents/' + hash,
    ])
      expect(feed).toContain(value)
    const path = new URL(/enclosure url="([^"]+)"/.exec(feed)![1]).pathname
    expect((await call(path)).headers.get('location')).toBe('magnet:?xt=urn:btih:' + hash)
    await change(cookie, id, false)
    expect((await call(path)).status).toBe(410)
    const page = await (await call('/api?t=search&q=Big%20Buck%20Bunny&cat=2000', undefined, key)).text()
    expect(page).not.toContain('seeders')
    expect(page).not.toContain('leechers')
    expect(page).toContain('Big Buck Bunny')
    const href = new URL(/enclosure url="([^"]+)"/.exec(page)![1]).pathname
    expect(await (await call(href)).text()).toBe(torrent)
    upstream.mockResolvedValueOnce(new Response('<html>Error</html>'))
    expect((await call(href)).status).toBe(502)
  } finally {
    upstream.mockRestore()
  }
})
test('[spec: public-trackers/boundary] isolate failures without sending client headers or following a private redirect', async () => {
  const { key, save, upstream } = await trackers()
  try {
    const id = await save(linux)
    await save(archive)
    upstream.mockImplementation(async (input, init) => {
      expect(init?.redirect).toBe('manual')
      expect([...new Headers(init?.headers).keys()]).toEqual([])
      if (String(input).startsWith('https://linuxtracker.org/')) return Response.redirect('https://127.0.0.1/')
      return Response.json(docs)
    })
    const result = await call('/api?t=search&q=bunny', undefined, key)
    expect(result.headers.get('X-Failed-Sources')).toBe(id)
    expect(await result.text()).toContain('Big Buck Bunny')
    expect(upstream).toHaveBeenCalledTimes(4)
  } finally {
    upstream.mockRestore()
  }
})
test('[spec: music-1/authorization] only a verified original enters the feed and signed file path', async () => {
  const { cookie, key } = await fresh()
  const audio = new Uint8Array(8192)
  audio.set(new TextEncoder().encode('fLaC'))
  const server = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname === '/v3.0/tracks/')
      return Response.json({
        results: [
          { id: 1, name: 'Preview', audio: 'https://api.jamendo.com/preview', audiodownload_allowed: false },
          { id: 2, name: 'Original', audiodownload: 'https://api.jamendo.com/original', audiodownload_allowed: true },
        ],
      })
    expect(url.pathname).toBe('/original')
    const range = new Headers(init?.headers).get('Range')
    return new Response(range ? audio.slice(0, 4096) : audio, {
      status: range ? 206 : 200,
      headers: {
        'Content-Type': 'audio/flac',
        'Content-Length': range ? '4096' : '8192',
        ...(range ? { 'Content-Range': 'bytes 0-4095/8192' } : {}),
      },
    })
  })
  try {
    const input = { platform: 'jamendo', exit: 'direct', account: { clientId: 'secret-client-id' } }
    const proof = await (await call('/admin/indexer-tests', input, '', cookie)).json()
    const { id } = (await (await call('/admin/indexers', proof, '', cookie)).json()) as { id: string }
    const list = (await (await call('/admin/search?q=test&source=jamendo', undefined, '', cookie)).json()) as {
      items: { url?: string }[]
    }
    expect(list.items[0]).not.toHaveProperty('url')
    expect(list.items[1].url).toBeTruthy()
    expect(JSON.stringify(list)).not.toMatch(/api\.jamendo|secret-client-id|verified/)
    const path = '/api?t=music&q=test&source=jamendo'
    const feed = await (await call(path, undefined, key)).text()
    expect(feed).toContain(`${id}:track:2:lossless`)
    expect(feed).not.toMatch(/Preview|api\.jamendo|secret-client-id/)
    expect(await (await call(`${path}&quality=standard`, undefined, key)).text()).not.toContain('<item>')
    const url = new URL(list.items[1].url!)
    expect(new Uint8Array(await (await call(url.pathname)).arrayBuffer())).toEqual(audio)
    server.mockResolvedValueOnce(new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } }))
    expect((await call(url.pathname)).status).toBe(502)
  } finally {
    server.mockRestore()
  }
})
test('[spec: instance-isolation/revocation] a late sync cannot overwrite a newer one', async () => {
  const { cookie, key } = await fresh()
  const id = await add(cookie)
  let begin!: () => void
  let finish!: () => void
  const started = new Promise<void>((resolve) => {
    begin = resolve
  })
  const resume = new Promise<void>((resolve) => {
    finish = resolve
  })
  provider.account.mockImplementationOnce(async () => {
    begin()
    await resume
    return { externalAccountId: 'old', displayName: 'Old', avatarUrl: null }
  })
  const late = upload(keys.get(id)!, qq('old'))
  await started
  expect((await upload(keys.get(id)!, qq('replacement'))).status).toBe(200)
  finish()
  expect((await late).status).toBe(200)
  provider.qq.mockClear()
  await call(`/api?t=music&q=song&indexer=${id}`, undefined, key)
  expect(provider.qq).toHaveBeenCalledExactlyOnceWith(qqAccount('replacement'), 'song')
  expect(await (await call(`/admin/indexers/${id}`, undefined, '', cookie)).json()).toMatchObject({ account: 'Music' })
})

test('[spec: instance-isolation/selection] same recording retains both ids and the selected credential', async () => {
  const { cookie, key } = await fresh()
  Object.assign(env, { EXIT_HOME: { fetch: vi.fn() } })
  const a = await add(cookie, 'direct', 'a')
  const b = await add(cookie, 'home', 'b')
  const feed = async (filter = '') =>
    (await call(`/api?t=music&q=song&quality=standard${filter}`, undefined, key)).text()
  provider.qq.mockClear()
  expect(await feed(`&indexer=${b}`)).toContain(`${b}:track:42:standard`)
  expect(provider.qq).toHaveBeenCalledExactlyOnceWith(qqAccount('b'), 'song')
  for (const filter of ['', '&source=qqmusic']) {
    const xml = await feed(filter)
    expect(xml.match(/<item>/g)).toHaveLength(2)
    for (const id of [a, b]) expect(xml).toContain(`${id}:track:42:standard`)
  }
  expect(provider.qq).toHaveBeenCalledWith(qqAccount('a'), 'song')
})

test('[spec: instance-isolation/routing] test saved account, sync again and fetch audio through its tunnel', async () => {
  const { cookie, key } = await fresh()
  const direct = await add(cookie)
  const tunnel = vi.fn(async (url: string) =>
    url.includes('cdn-cgi')
      ? new Response('loc=CA\ncolo=YYZ\nip=192.0.2.1')
      : new Response('full recording', { headers: { 'Content-Type': 'audio/mpeg' } }),
  )
  Object.assign(env, { EXIT_HOME: { fetch: tunnel } })
  const id = await add(cookie, 'home', 'home-cookie')
  const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected direct request'))
  try {
    const testSaved = () => call('/admin/indexer-tests', { id }, '', cookie)
    expect(await (await testSaved()).json()).toEqual({ id, exit: 'home', region: 'CA', colo: 'YYZ' })
    expect(provider.qq).toHaveBeenLastCalledWith(qqAccount('home-cookie'), '晴天')
    provider.account.mockResolvedValueOnce({ externalAccountId: 'wrong', displayName: 'Other', avatarUrl: null })
    expect((await testSaved()).status).toBe(409)
    const remote = (step: string) => musicFetch(`https://u.y.qq.com/${step}`)
    provider.account.mockImplementationOnce(async () => {
      await remote('reconnect')
      return { externalAccountId: '2', displayName: 'Again', avatarUrl: null }
    })
    expect((await upload(keys.get(id)!, qq('again'))).status).toBe(200)
    provider.qq.mockImplementationOnce(async () => {
      await remote('search')
      return [{ id: '42', title: 'QQ Song', artists: ['X'], album: 'Album', durationMs: 123000 }]
    })
    const feed = await (await call(`/api?t=music&q=song&indexer=${id}`, undefined, key)).text()
    expect(provider.qq).toHaveBeenLastCalledWith(qqAccount('again'), 'song')
    provider.resolve.mockImplementationOnce(async () => {
      await remote('resolve')
      return { url: 'https://stream.qqmusic.qq.com/audio', headers: {}, extension: 'mp3', contentType: 'audio/mpeg' }
    })
    expect(await (await call(new URL(feed.match(/enclosure url="([^"]+)"/)?.[1] ?? '').pathname)).text()).toContain(
      'recording',
    )
    expect(tunnel.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/cdn-cgi/trace',
      '/cdn-cgi/trace',
      '/reconnect',
      '/search',
      '/resolve',
      '/audio',
    ])
    tunnel.mockRejectedValue(new Error('private'))
    expect(await (await testSaved()).json()).toMatchObject({ status: 502, detail: expect.stringContaining('tunnel') })
    Reflect.deleteProperty(env, 'EXIT_HOME')
    const partial = await (await call('/admin/search?q=song', undefined, '', cookie)).json()
    expect(partial).toMatchObject({ items: [{ source: direct }], tunnelFailures: [id] })
    expect(await (await call(`/api?t=music&q=song&indexer=${id}`, undefined, key)).json()).toMatchObject({
      status: 502,
      detail: expect.stringContaining('tunnel'),
    })
    expect(spy).not.toHaveBeenCalled()
  } finally {
    spy.mockRestore()
  }
})

test('[spec: instance-isolation/revocation] both original and resolved links expire only on the changed instance', async () => {
  const { cookie, key } = await fresh()
  const a = await add(cookie)
  const b = await add(cookie)
  Object.assign(env, { EXIT_HOME: { fetch: vi.fn() } })
  const grant = async (id: string) => {
    const feed = await (await call(`/api?t=music&q=song&indexer=${id}`, undefined, key)).text()
    return new URL(feed.match(/enclosure url="([^"]+)"/)?.[1] ?? '').pathname
  }
  const resolve = (path: string) => call('/admin/tracks', { token: path.slice(4) }, '', cookie)
  const kept = await grant(b)
  for (const modify of [
    () => {
      provider.account.mockResolvedValueOnce({ externalAccountId: 'other', displayName: 'Other', avatarUrl: null })
      return upload(keys.get(a)!, qq('replacement'))
    },
    () => call(`/admin/exits/${a}`, { exit: 'home' }, '', cookie),
    () =>
      app.request(
        `${origin}/admin/sources/${a}`,
        { method: 'DELETE', headers: { Cookie: cookie, Origin: origin } },
        env,
      ),
    () => change(cookie, a),
  ]) {
    const old = await grant(a)
    const resolved = (await (await resolve(old)).json()) as { url: string }
    expect((await modify()).ok).toBe(true)
    expect((await resolve(old)).status).toBe(410)
    expect((await call(new URL(resolved.url).pathname)).status).toBe(410)
    expect((await resolve(kept)).status).toBe(200)
  }
})

const privatePlatform = 'bt:Jackett:0:proaudiotorrents'
const formPlatform = 'bt:Jackett:0:aussierules'
const sessionValue = (exit: string) => 'sid=controlled-' + exit
function controlled(exit: string) {
  const state = { expired: false, redirect: false, downloads: 0, foreign: 0 }
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    const headers = new Headers(init?.headers)
    if (
      init?.redirect !== 'manual' ||
      headers.has('authorization') ||
      !['https://aussierul.es', 'https://proaudiotorrents.org'].includes(url.origin)
    ) {
      state.foreign++
      return new Response(null, { status: 403 })
    }
    if (url.pathname === '/login.php')
      return new Response(
        '<form action="/submit"><input type=hidden name=csrf value=proof><input name=password></form>',
        { headers: { 'Set-Cookie': 'initial=first; Secure' } },
      )
    const pair = headers.get('cookie')
    if (
      url.pathname === '/submit' &&
      pair === 'initial=first' &&
      String(init?.body) === 'csrf=proof&username=reader&password=p%26ss'
    ) {
      return new Response(null, {
        status: 303,
        headers: { Location: '/browse.php', 'Set-Cookie': sessionValue(exit) + '; Secure; HttpOnly' },
      })
    }
    if (!pair?.split('; ').includes(sessionValue(exit))) return new Response('unauthorized', { status: 401 })
    if (state.expired) return new Response('<form>controlled-' + exit + '</form>')
    if (url.pathname === '/my.php' || (url.pathname === '/browse.php' && !url.search))
      return new Response('<a href="/logout.php">Sign out</a>')
    if (url.pathname === '/browse.php') {
      const link = '?id=42&passkey=private-' + exit
      if (url.searchParams.get('keywords') === 'Ubuntu')
        return new Response(
          '<table id="sortabletable"><tr><td>Title</td></tr><tr><td></td><td><div><a href="details.php' +
            link +
            '"><strong>Ubuntu</strong></a></div><a href="download.php' +
            link +
            '">Get</a></td></tr></table>',
        )
      if (url.searchParams.get('search') === 'Ubuntu')
        return new Response(
          '<table><tr class="ttable"><td><a href="browse.php?cat=1">OS</a></td><td><a href="details.php' +
            link +
            '" title="Ubuntu">OS</a><a href="download.php/file' +
            link +
            '">Get</a></td></tr></table>',
        )
    }
    if (url.pathname.startsWith('/download.php') && url.searchParams.get('passkey') === 'private-' + exit) {
      state.downloads++
      if (state.redirect) return Response.redirect('https://foreign.invalid/?passkey=private-' + exit, 307)
      return new Response(torrent)
    }
    return new Response(null, { status: 403 })
  })
  return { fetch, state }
}
async function privateSetup() {
  const { cookie, key } = await fresh()
  const home = controlled('home'),
    work = controlled('work')
  Object.assign(env, { EXIT_HOME: home, EXIT_WORK: work })
  const listed = async () =>
    ((await (await call('/admin/sources', undefined, '', cookie)).json()) as { sources: Record<string, unknown>[] })
      .sources
  async function save(exit: string, platform = privatePlatform) {
    const host = platform === formPlatform ? 'aussierul.es' : 'proaudiotorrents.org'
    const key = await syncKey(cookie, exit)
    expect((await upload(key, { [host]: { sid: 'controlled-' + exit } })).status).toBe(200)
    const value = (await listed()).find((source) => source.sync === key.id && source.platform === platform)
    expect(value).toMatchObject({ connected: true, required: true, exit })
    return String(value?.id)
  }
  const search = (id: string) => call('/api?t=search&q=Ubuntu&indexer=' + id, undefined, key)
  const link = async (id: string) => {
    const feed = await (await search(id)).text()
    expect(feed).toContain('Ubuntu')
    expect(feed).not.toMatch(/controlled-|private-|passkey|download.php|details.php|magneturl/)
    return new URL(/enclosure url="([^"]+)"/.exec(feed)![1]).pathname
  }
  return { cookie, key, home, work, listed, save, search, link }
}
test('[spec: private-trackers/login] only a synced session that passes the site check becomes an encrypted indexer', async () => {
  const { home, cookie, listed, save, search, link } = await privateSetup()
  const draft = { exit: 'home', platform: privatePlatform, probe: 'Ubuntu' }
  expect(
    (await call('/admin/indexer-tests', { ...draft, account: { cookie: sessionValue('home') } }, '', cookie)).status,
  ).toBe(400)
  expect(home.fetch).not.toHaveBeenCalled()
  expect((await upload(await syncKey(cookie, 'home'), { 'proaudiotorrents.org': { sid: 'wrong' } })).status).toBe(200)
  expect(home.fetch).toHaveBeenCalled()
  expect(await listed()).toEqual([])
  const id = await save('home', formPlatform)
  expect(await (await call(await link(id))).text()).toBe(torrent)
  await save('work')
  const rows = db.prepare('SELECT id,credentials_encrypted FROM indexers').all()
  expect(rows).toHaveLength(2)
  for (const row of rows) {
    const encrypted = String(row.credentials_encrypted)
    expect(encrypted).not.toMatch(/controlled-|p&ss/)
    const saved = await open({ env } as C, 'source:' + row.id, encrypted)
    expect(JSON.stringify(saved)).toContain('controlled-')
    expect(JSON.stringify(saved)).not.toContain('p&ss')
  }
  home.state.expired = true
  const response = await search(id)
  expect(response.status).toBe(409)
  expect(await response.text()).toContain('Sign in again')
})
test('[spec: private-trackers/collect] isolate two concurrent sessions and reject swapped credentials or expired grants', async () => {
  const { save, home, work, link } = await privateSetup()
  expect((await home.fetch('https://proaudiotorrents.org/my.php', { redirect: 'manual' })).status).toBe(401)
  const a = await save('home'),
    b = await save('work')
  const [first, second] = await Promise.all([link(a), link(b)])
  expect(await (await call(first)).text()).toBe(torrent)
  expect(home.state.downloads).toBe(1)
  expect(work.state.downloads).toBe(0)
  expect(await (await call(second)).text()).toBe(torrent)
  expect(work.state.downloads).toBe(1)
  db.prepare(
    'UPDATE indexers SET credentials_encrypted=(SELECT credentials_encrypted FROM indexers WHERE id=?) WHERE id=?',
  ).run(b, a)
  expect((await call(first)).status).toBe(401)
  expect(home.state.downloads).toBe(1)
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 900001)
  try {
    expect((await call(second)).status).toBe(410)
  } finally {
    clock.mockRestore()
  }
})
test('[spec: private-trackers/privacy] omit secrets from output and reject foreign redirects and revoked grants', async () => {
  const { cookie, save, home, link, search } = await privateSetup()
  const log = vi.spyOn(console, 'error')
  try {
    const id = await save('home')
    const path = await link(id)
    for (const route of ['/admin/sources', '/admin/search?q=Ubuntu', '/admin/indexers/' + id]) {
      const response = await call(route, undefined, '', cookie)
      expect(response.status).toBe(200)
      expect(await response.text()).not.toMatch(/controlled-|private-home|passkey(?:=|%3D|":)|download.php|details.php/)
    }
    home.state.redirect = true
    const rejected = await call(path)
    expect(rejected.status).toBe(502)
    expect(await rejected.text()).not.toMatch(/controlled-|private-home|passkey/)
    expect(home.state.foreign).toBe(0)
    const next = await link(id)
    await app.request(
      origin + '/admin/sources/' + id,
      { method: 'DELETE', headers: { Cookie: cookie, Origin: origin } },
      env,
    )
    expect((await call(next)).status).toBe(410)
    expect((await search(id)).status).toBe(409)
    expect(log).not.toHaveBeenCalled()
  } finally {
    log.mockRestore()
  }
})

test('[spec: torznab/capabilities] preserve exact selection of original music instance IDs', async () => {
  const caps = await (await call('/api?t=caps&indexer=netease')).text()
  expect(caps).toContain('<music-search available="yes"')
  const feed = await (await call('/api?t=music&q=Song&indexer=netease')).text()
  expect(feed).toContain('netease:track:42')
  expect(provider.qq).not.toHaveBeenCalled()
})

test('[spec: torznab/capabilities] advertise enabled categories per instance', async () => {
  const { cookie, key, save, upstream } = await trackers()
  const caps = async (query = '') => (await call('/api?t=caps' + query, undefined, key)).text()
  try {
    expect(await caps()).toContain('<search available="no"')
    const id = await save(linux)
    const other = await save(archive)
    await add(cookie)
    const all = await caps()
    expect(all).toContain('<music-search available="yes"')
    expect(all).toContain('<movie-search available="yes"')
    expect(all).toContain('season,ep')
    const only = await caps('&indexer=' + id)
    expect(only).toContain('id="4020"')
    expect(only).not.toMatch(/season|quality|Movies/)
    await change(cookie, other, false)
    expect(await caps()).toContain('<tv-search available="no"')
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/filter] filter before pagination and skip incompatible instances', async () => {
  const { cookie, key, save, upstream } = await trackers()
  try {
    await save(linux)
    const id = await save(archive)
    await add(cookie)
    upstream.mockClear().mockImplementation(async () =>
      Response.json({
        response: {
          docs: ['Show S01E03', 'Show S02E03 720p', 'Show 2x03 1080p', 'Other S02E03', 'Show 2025', 'Show S02E04'].map(
            (title, i) => ({ ...docs.response.docs[0], identifier: 'item' + i, title }),
          ),
        },
      }),
    )
    const get = async (query: string) => (await call('/api?t=' + query, undefined, key)).text()
    provider.qq.mockClear()
    const page = 'tvsearch&q=Show&season=2&ep=03&limit=1&cat=2000,5000'
    expect(await get(page)).toContain('720p')
    expect(upstream).toHaveBeenCalledTimes(1)
    expect(provider.qq).not.toHaveBeenCalled()
    const next = await get(page + '&offset=1&indexer=' + id)
    expect(next).toContain('1080p')
    expect(next).toContain('offset="1" total="2"')
    expect(await get('movie&q=Show')).toContain('Show 2025')
    expect(await get('movie&q=Show')).not.toContain('S02E03')
    expect(await get('movie&q=Show&cat=5000')).not.toContain('<item>')
    expect((await call('/api?t=tvsearch&q=Show&season=-1', undefined, key)).status).toBe(400)
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/delivery] one query delivers a public magnet and a private torrent separately from music', async () => {
  const { cookie, key, save } = await privateSetup()
  await save('home')
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(html))
  try {
    const proof = await call('/admin/indexer-tests', { platform: linux, exit: 'direct' }, '', cookie)
    expect((await call('/admin/indexers', await proof.json(), '', cookie)).status).toBe(201)
    await add(cookie)
    const feed = await (await call('/api?t=search&q=Ubuntu', undefined, key)).text()
    expect(feed).not.toMatch(/controlled-|passkey/)
    for (const kind of ['magnet', 'torrent']) {
      const item = feed.split('<item>').find((v) => v.includes('name="delivery" value="' + kind + '"'))!
      const path = new URL(/<link>([^<]+)/.exec(item)![1]).pathname
      const result = await call(path)
      if (kind === 'magnet') expect(result.headers.get('location')).toContain(hash)
      else expect(await result.text()).toBe(torrent)
    }
    const audio = await (await call('/api?t=music&q=Song', undefined, key)).text()
    expect(audio).toContain('audio/mpeg')
    expect(audio).not.toContain('bittorrent')
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/diagnostics] isolate timeouts and reject a revoked key', async () => {
  const { cookie, key, save, upstream } = await trackers()
  try {
    const id = await save(linux)
    const other = await save(archive)
    const timeout = new DOMException('Timed out', 'TimeoutError')
    upstream.mockImplementation(async (input) => {
      if (String(input).includes('linuxtracker.org'))
        return new Response(html.replace('>Ubuntu</a>', '>Ubuntu 1080p</a>'))
      throw timeout
    })
    const result = await call('/admin/search?q=Ubuntu', undefined, '', cookie)
    expect(await result.json()).toMatchObject({
      failed: [other],
      items: [{ source: id, resolution: '1080p', size: 2097152, seeders: 3, delivery: 'magnet' }],
    })
    upstream.mockRejectedValue(timeout)
    expect((await call('/api?t=search&q=Ubuntu', undefined, key)).status).toBe(502)
    const deleted = await app.request(
      origin + '/admin/keys/' + key.slice(0, 10),
      { method: 'DELETE', headers: { Origin: origin, Cookie: cookie } },
      env,
    )
    expect(deleted.status).toBe(200)
    expect((await call('/api?t=caps', undefined, key)).status).toBe(401)
  } finally {
    upstream.mockRestore()
  }
})

for (const mode of ['fresh', 'upgrade']) {
  test(`[spec: delivery/install] collect both file types on ${mode}`, async () => {
    const installation = mode === 'fresh' ? fresh() : owner().then((cookie) => ({ cookie, key: 'client' }))
    const { cookie, key, save, upstream } = await trackers(installation)
    const home = vi.fn(async () => new Response('full recording', { headers: { 'Content-Type': 'audio/mpeg' } }))
    Object.assign(env, { EXIT_HOME: { fetch: home } })
    try {
      const list = async () =>
        ((await (await call('/admin/sources', undefined, '', cookie)).json()) as { sources: { id: string }[] }).sources
      const ids = mode === 'fresh' ? [] : ['netease', 'qqmusic', 'kuwo']
      expect((await list()).map((s) => s.id)).toEqual(ids)
      const music = await add(cookie, 'home')
      const tracker = await save(archive)
      expect(await (await change(cookie, music, true)).json()).toMatchObject({
        name: 'QQ Music',
        account: 'Music',
        exit: 'home',
      })
      const feed = await (await call('/api?t=search&q=Big%20Buck%20Bunny&quality=standard', undefined, key)).text()
      const path = (marker: string) => {
        const item = feed.split('<item>').find((item) => item.includes(marker))
        return new URL(item?.match(/enclosure url="([^"]+)"/)?.[1] ?? '').pathname
      }
      const audio = path(music + ':track:')
      const file = path('Big Buck Bunny')
      provider.resolve.mockResolvedValueOnce({
        url: 'https://stream.qqmusic.qq.com/audio',
        headers: {},
        extension: 'mp3',
        contentType: 'audio/mpeg',
      })
      expect(await (await call(audio, undefined, '')).text()).toContain('full recording')
      expect(home).toHaveBeenCalled()
      expect(await (await call(file, undefined, '')).text()).toBe(torrent)
      for (const id of [music, tracker]) expect((await change(cookie, id)).status).toBe(204)
      for (const link of [audio, file]) expect((await call(link)).status).toBe(410)
      expect((await list()).map((s) => s.id)).toEqual(ids.filter((id) => id !== music))
    } finally {
      upstream.mockRestore()
    }
  })
}

test('[spec: delivery/access] retire the client without ending the admin session', async () => {
  const { cookie, key } = await fresh()
  const caps = () => call('/api?t=caps', undefined, key)
  expect((await caps()).status).toBe(200)
  const revoked = await app.request(
    origin + '/admin/keys/' + key.slice(0, 10),
    { method: 'DELETE', headers: { Origin: origin, Cookie: cookie } },
    env,
  )
  expect(revoked.status).toBe(200)
  expect((await caps()).status).toBe(401)
  expect((await call('/admin/sources', undefined, '', cookie)).status).toBe(200)
})

test('[spec: cardigann/ratios] pinned NexusPHP and UNIT3D credentials, search, Torznab factors and delivery', async () => {
  const { cookie, key } = await fresh()
  const token = 'controlled-access-credential'
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const u = new URL(input),
      h = new Headers(init?.headers)
    if (u.hostname === 'ourbits.club' && h.get('cookie') === 'sid=' + token) {
      if (u.pathname === '/index.php') return new Response('<a href="logout.php?token=abc">Logout</a>')
      if (u.pathname === '/torrents.php' && u.searchParams.get('search') === 'Ubuntu')
        return new Response(
          '<table class="torrents"><tbody><tr><td><a href="?cat=401">Movies</a><table class="torrentname"><tr><td><a title="Ubuntu" href="details.php?id=2">Ubuntu</a><img class="pro_free2up"><a href="download.php?id=2&passkey=' +
            token +
            '">Get</a></td></tr></table></td></tr></tbody></table>',
        )
      if (u.pathname === '/download.php' && u.searchParams.get('passkey') === token) return new Response(torrent)
    }
    if (u.hostname === '0dayfiles.net' && h.get('authorization') === 'Bearer ' + token) {
      if (u.pathname === '/api/torrents') return Response.json({ data: [] })
      if (u.pathname === '/api/torrents/filter' && u.searchParams.get('name') === 'Ubuntu')
        return Response.json({
          data: ['Ubuntu', token].map((name) => ({
            attributes: {
              name,
              category_id: 9,
              download_link: '/download/' + token,
              details_link: '/details/2',
              freeleech: '50%',
              double_upload: true,
              featured: false,
            },
          })),
        })
      if (u.pathname === '/download/' + token) return new Response(torrent)
    }
    return new Response(null, { status: 403 })
  })
  Object.assign(env, { EXIT_HOME: { fetch } })
  const synced = await syncKey(cookie, 'home')
  expect((await upload(synced, { 'ourbits.club': { sid: token } })).status).toBe(200)
  const { sources } = (await (await call('/admin/sources', undefined, '', cookie)).json()) as {
    sources: { id: string; platform: string }[]
  }
  const ourbits = sources.find((source) => source.platform === 'bt:Jackett:0:ourbits')?.id
  for (const [name, ratio] of [
    ['ourbits', 0],
    ['0dayfiles-api', 0.5],
  ] as const) {
    let id = ourbits
    if (name === '0dayfiles-api') {
      const proof = await call(
        '/admin/indexer-tests',
        { exit: 'home', account: { apikey: token }, platform: 'bt:Jackett:0:' + name, probe: 'Ubuntu' },
        '',
        cookie,
      )
      expect(proof.status, name).toBe(200)
      const created = await call('/admin/indexers', await proof.json(), '', cookie)
      expect(created.status).toBe(201)
      id = ((await created.json()) as { id: string }).id
    }
    const feed = await (await call('/api?t=search&q=Ubuntu&cat=2000&indexer=' + id, undefined, key)).text()
    expect(feed).not.toContain(token)
    expect(feed).not.toMatch(/download.php|details.php|passkey|magneturl/)
    expect(feed).toContain('name="downloadvolumefactor" value="' + ratio + '"')
    expect(feed).toContain('name="uploadvolumefactor" value="2"')
    const path = new URL(/enclosure url="([^"]+)"/.exec(feed)![1]).pathname
    expect(await (await call(path)).text()).toBe(torrent)
  }
})

test('[spec: cardigann/routes] local anonymous indexers require an allowed exit at probe, save and query time', async () => {
  const { cookie, key } = await fresh()
  const platform = 'bt:Jackett:0:bitmagnet'
  const hash = 'a'.repeat(40)
  const fetch = vi.fn(async (href: string) => {
    expect(href).toMatch(/^http:\/\/bitmagnet:3333\/torznab\/api\?/)
    return new Response('<rss><channel><item><title>Ubuntu</title><guid>' + hash + '</guid></item></channel></rss>')
  })
  Object.assign(env, { EXIT_HOME: { fetch } })
  const probe = (exit: string) => call('/admin/indexer-tests', { platform, exit, probe: 'Ubuntu' }, '', cookie)
  const directory = await (await call('/admin/sources', undefined, '', cookie)).json()
  expect(directory).toMatchObject({ routes: { [platform]: ['home'] } })
  expect((await probe('direct')).status).toBe(400)
  expect((await probe('missing')).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
  const tested = await probe('home')
  expect(tested.status).toBe(200)
  const proof = await tested.json()
  Reflect.deleteProperty(env, 'EXIT_HOME')
  expect((await call('/admin/indexers', proof, '', cookie)).status).toBe(400)
  Object.assign(env, { EXIT_HOME: { fetch } })
  const created = await call('/admin/indexers', proof, '', cookie)
  expect(created.status).toBe(201)
  const { id } = (await created.json()) as { id: string }
  expect((await call('/admin/exits/' + id, { exit: 'direct' }, '', cookie)).status).toBe(400)
  const query = () => call('/api?t=search&q=Ubuntu&indexer=' + id, undefined, key)
  expect(await (await query()).text()).toContain(hash)
  Reflect.deleteProperty(env, 'EXIT_HOME')
  expect((await query()).status).toBeGreaterThanOrEqual(400)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('[spec: cardigann/standalone] external indexers are never registered or contacted', async () => {
  const { cookie } = await fresh()
  const request = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Unexpected request'))
  try {
    const body = {
      platform: 'bt:Torznab:0:sample',
      exit: 'direct',
      probe: 'Ubuntu',
      account: { apikey: 'example' },
    }
    const { lookupSite } = await import('./cardigann/registry')
    expect(lookupSite(body.platform)).toBeUndefined()
    const response = await call('/admin/indexer-tests', body, '', cookie)
    expect(response.status).toBe(400)
    expect(request).not.toHaveBeenCalled()
    expect(await listed(cookie)).toEqual([])
  } finally {
    request.mockRestore()
  }
})
type Listed = {
  id: string
  platform: string
  name: string
  exit: string
  enabled: boolean
  connected: boolean
  sync?: string
}
async function listed(cookie: string) {
  return ((await (await call('/admin/sources', undefined, '', cookie)).json()) as { sources: Listed[] }).sources
}
test('[spec: cookiecloud/server] serve uploads and downloads of the extension protocol', async () => {
  const cookie = await owner()
  Object.assign(env, { EXIT_HOME: { fetch: vi.fn() } })
  const key = await syncKey(cookie, 'home')
  const jar = { 'music.163.com': { MUSIC_U: 'browser-session' } }
  expect((await upload({ ...key, id: 'unknown' }, jar)).status).toBe(404)
  expect((await upload(key, jar, { password: 'wrong' })).status).toBe(403)
  expect(await (await call('/admin/cookie-syncs', undefined, '', cookie)).json()).toMatchObject({
    endpoint: `${origin}/cookiecloud`,
    syncs: [{ id: key.id, exit: 'home', indexers: 0 }],
  })
  expect(provider.account).not.toHaveBeenCalled()
  expect((await app.request(`${origin}/cookiecloud/get/${key.id}`, {}, env)).status).toBe(404)
  for (const options of [{ gzip: true }, { type: 'aes-128-cbc-fixed' }]) {
    const response = await upload(key, jar, options)
    expect(await response.json()).toEqual({ action: 'done' })
  }
  const stored = (await (await app.request(`${origin}/cookiecloud/get/${key.id}`, {}, env)).json()) as {
    encrypted: string
    crypto_type: string
  }
  expect(stored.crypto_type).toBe('aes-128-cbc-fixed')
  expect(stored.encrypted).not.toContain('browser-session')
  const download = (password: string) =>
    app.request(
      `${origin}/cookiecloud/get/${key.id}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) },
      env,
    )
  expect((await download('wrong')).status).toBe(403)
  expect(await (await download(key.password)).json()).toMatchObject({
    cookie_data: { 'music.163.com': [{ name: 'MUSIC_U', value: 'browser-session' }] },
  })
})
test('[spec: cookiecloud/auto-enable] verified sessions become enabled indexers on the key exit', async () => {
  const { cookie } = await fresh()
  Object.assign(env, { EXIT_HOME: { fetch: vi.fn() } })
  provider.account.mockResolvedValueOnce({ externalAccountId: '123', displayName: 'Music', avatarUrl: null })
  provider.account.mockResolvedValueOnce(null)
  const key = await syncKey(cookie, 'home')
  const response = await upload(key, {
    'music.163.com': { MUSIC_U: 'signed-in' },
    'qq.com': { uin: 'o0123', qqmusic_key: 'expired' },
    'unrelated.example': { sid: 'ignored' },
  })
  expect(response.status).toBe(200)
  expect(provider.account).toHaveBeenCalledTimes(2)
  expect(await listed(cookie)).toMatchObject([
    { platform: 'netease', name: 'NetEase Cloud Music', exit: 'home', enabled: true, connected: true, sync: key.id },
  ])
})
test('[spec: indexers/toggle] a synced indexer switched off stays off while its session refreshes', async () => {
  const { cookie, key: client } = await fresh()
  Object.assign(env, { EXIT_HOME: { fetch: vi.fn() } })
  const key = await syncKey(cookie, 'home')
  await upload(key, { 'music.163.com': { MUSIC_U: 'first' } })
  const [synced] = await listed(cookie)
  expect(synced).toMatchObject({ platform: 'netease', enabled: true, sync: key.id })
  expect((await change(cookie, synced.id, false)).status).toBe(200)
  await upload(key, { 'music.163.com': { MUSIC_U: 'refreshed' } })
  expect(await listed(cookie)).toMatchObject([{ id: synced.id, enabled: false, connected: true, sync: key.id }])
  expect(await (await call(`/api?t=music&q=song&indexer=${synced.id}`, undefined, client)).text()).not.toContain(
    '<item>',
  )
  expect((await change(cookie, synced.id, true)).status).toBe(200)
  expect(await (await call(`/api?t=music&q=song&indexer=${synced.id}`, undefined, client)).text()).toContain('<item>')
})
test('[spec: cookiecloud/refresh] refresh, replace, sign out and adopt existing instances', async () => {
  const cookie = await owner()
  Object.assign(env, { EXIT_HOME: { fetch: vi.fn() } })
  await call('/admin/exits/qqmusic', { exit: 'home' }, '', cookie)
  await app.request(
    `${origin}/admin/indexers/qqmusic`,
    {
      method: 'PUT',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    },
    env,
  )
  const key = await syncKey(cookie)
  await upload(key, qq('first'))
  expect((await listed(cookie)).find((s) => s.platform === 'qqmusic')).toMatchObject({
    id: 'qqmusic',
    name: 'QQ Music',
    exit: 'home',
    enabled: false,
    connected: true,
    sync: key.id,
  })
  await change(cookie, 'qqmusic', true)
  const grant = async () => {
    const feed = await (await call('/api?t=music&q=song&quality=standard&indexer=qqmusic')).text()
    return new URL(feed.match(/enclosure url="([^"]+)"/)?.[1] ?? '').pathname
  }
  const resolve = (path: string) => call('/admin/tracks', { token: path.slice(4) }, '', cookie)
  const first = await grant()
  await upload(key, qq('refreshed'))
  expect((await resolve(first)).status).toBe(200)
  provider.qq.mockClear()
  const second = await grant()
  expect(provider.qq).toHaveBeenCalledWith(qqAccount('refreshed'), 'song')
  provider.account.mockResolvedValueOnce({ externalAccountId: 'other', displayName: 'Other', avatarUrl: null })
  await upload(key, qq('other'))
  expect((await resolve(second)).status).toBe(410)
  const third = await grant()
  await upload(key, {})
  expect((await listed(cookie)).find((s) => s.id === 'qqmusic')).toMatchObject({ connected: false, sync: key.id })
  expect((await resolve(third)).status).toBe(410)
})
test('[spec: cookiecloud/manual-only] browser sync sites cannot be added or connected by hand', async () => {
  const cookie = await owner()
  const { directory } = (await (await call('/admin/sources', undefined, '', cookie)).json()) as {
    directory: { id: string; browserSync: boolean; fields: string[]; signIn?: string }[]
  }
  expect(directory.filter((d) => d.browserSync && !d.id.startsWith('bt:')).map((d) => d.id)).toEqual([
    'netease',
    'qqmusic',
    'kuwo',
    'fma',
  ])
  expect((await call('/admin/sources/netease/import', { account: ['manual'] }, '', cookie)).status).toBe(409)
  const native = directory.filter((d) => d.id.startsWith('bt:') && d.fields.includes('cookie'))
  expect(native.length).toBeGreaterThan(0)
  for (const d of native) expect(d).toMatchObject({ browserSync: true, signIn: expect.stringMatching(/^https:/) })
  for (const platform of ['qqmusic', 'bt:Jackett:0:ourbits', ...native.map((d) => d.id)])
    expect((await call('/admin/indexer-tests', { platform, exit: 'direct', account: {} }, '', cookie)).status).toBe(400)
  expect(provider.account).not.toHaveBeenCalled()
  expect((await call('/admin/indexer-tests', { platform: 'audius', exit: 'direct' }, '', cookie)).status).toBe(200)
})
test('[spec: cookiecloud/privacy] reveal no password or session and sign out on removal', async () => {
  const cookie = await owner()
  const created = await call('/admin/cookie-syncs', { exit: 'direct' }, '', cookie)
  expect(created.status).toBe(201)
  const key = (await created.json()) as SyncKey
  await upload(key, { 'music.163.com': { MUSIC_U: 'browser-session' } })
  for (const path of ['/admin/cookie-syncs', '/admin/sources', '/admin/indexers/netease']) {
    const text = await (await call(path, undefined, '', cookie)).text()
    expect(text).not.toContain(key.password)
    expect(text).not.toContain('browser-session')
  }
  for (const row of db.prepare('SELECT * FROM cookie_syncs').all())
    expect(JSON.stringify(row)).not.toMatch(new RegExp(`browser-session|${key.password}`))
  const removed = await app.request(
    `${origin}/admin/cookie-syncs/${key.id}`,
    { method: 'DELETE', headers: { Origin: origin, Cookie: cookie } },
    env,
  )
  expect(removed.status).toBe(204)
  expect((await upload(key, { 'music.163.com': { MUSIC_U: 'browser-session' } })).status).toBe(404)
  expect((await listed(cookie)).find((s) => s.id === 'netease')).toMatchObject({ connected: false })
  expect((await listed(cookie)).find((s) => s.id === 'netease')?.sync).toBeUndefined()
})
test('[spec: cookiecloud/auto-enable] a tracker session that passes its login test becomes an enabled indexer', async () => {
  const { cookie, home, listed } = await privateSetup()
  const key = await syncKey(cookie, 'home')
  await upload(key, { 'proaudiotorrents.org': { sid: 'controlled-home' }, 'other.example': { sid: 'controlled-home' } })
  expect(await listed()).toMatchObject([
    { platform: privatePlatform, exit: 'home', enabled: true, connected: true, sync: key.id },
  ])
  for (const [input] of home.fetch.mock.calls) expect(new URL(String(input)).hostname).toBe('proaudiotorrents.org')
})
test('[spec: cookiecloud/refresh] an upload not newer than the last sync changes nothing', async () => {
  const cookie = await owner()
  const key = await syncKey(cookie)
  const jar = { 'music.163.com': { MUSIC_U: 'first' } }
  const stale = (await upload(key, jar)) && clock
  expect((await upload(key, { 'music.163.com': { MUSIC_U: 'second' } })).status).toBe(200)
  provider.account.mockClear()
  clock = stale - 1
  expect(await (await upload(key, {})).json()).toEqual({ action: 'done' })
  expect(provider.account).not.toHaveBeenCalled()
  expect((await listed(cookie)).find((s) => s.id === 'netease')).toMatchObject({ connected: true, sync: key.id })
})
test('[spec: cookiecloud/refresh] an unusable tracker cookie set keeps the indexer signed in', async () => {
  const { cookie, listed } = await privateSetup()
  const key = await syncKey(cookie, 'home')
  await upload(key, { 'proaudiotorrents.org': { sid: 'controlled-home' } })
  await upload(key, { 'proaudiotorrents.org': { sid: 'x'.repeat(9000) } })
  expect(await listed()).toMatchObject([{ platform: privatePlatform, connected: true, sync: key.id }])
})
test('[spec: cookiecloud/sign-in-link] link browser sync sites to their own sign-in page', async () => {
  const { cookie, listed } = await privateSetup()
  const { directory } = (await (await call('/admin/sources', undefined, '', cookie)).json()) as {
    directory: { id: string; browserSync: boolean; signIn?: string }[]
  }
  const byId = Object.fromEntries(directory.map((d) => [d.id, d]))
  expect(byId.netease).toMatchObject({ browserSync: true, signIn: 'https://music.163.com/' })
  expect(byId.qqmusic).toMatchObject({ browserSync: true, signIn: 'https://y.qq.com/' })
  expect(byId.fma).toMatchObject({ browserSync: true, signIn: 'https://freemusicarchive.org/login' })
  expect(byId.jamendo).toMatchObject({ browserSync: false })
  expect(byId.jamendo.signIn).toBeUndefined()
  const key = await syncKey(cookie, 'home')
  await upload(key, { 'proaudiotorrents.org': { sid: 'controlled-home' } })
  await upload(key, {})
  expect(await listed()).toMatchObject([
    { platform: privatePlatform, connected: false, signIn: 'https://proaudiotorrents.org/' },
  ])
})
test('[spec: music-1/download-only] offer only sources that deliver recordings and remove saved ones that cannot', async () => {
  const cookie = await owner()
  const insert = db.prepare(
    "INSERT INTO indexers(id,platform,status,generation,exit_name,revision,created_at,updated_at) VALUES(?,?,'enabled','g','direct','r',0,0)",
  )
  insert.run('old-deezer', 'deezer')
  insert.run('old-kugou', 'kugou')
  db.exec(readFileSync('migrations/0005_download_only_music.sql', 'utf8'))
  const { sources, directory } = (await (await call('/admin/sources', undefined, '', cookie)).json()) as {
    sources: { id: string }[]
    directory: { id: string; type: string }[]
  }
  expect(directory.filter((d) => d.type === 'music').map((d) => d.id)).toEqual([
    'netease',
    'qqmusic',
    'kuwo',
    'migu',
    'qianqian',
    '5sing',
    'audius',
    'jamendo',
    'ccmixter',
    'fma',
    'wikimediacommons',
    'opengameart',
    'soundcloud',
  ])
  expect(sources.map((s) => s.id)).not.toContain('old-deezer')
  expect(sources.map((s) => s.id)).not.toContain('old-kugou')
  expect(
    db
      .prepare("SELECT count(*) AS n FROM indexers WHERE platform IN ('deezer','kugou') AND deleted_at IS NOT NULL")
      .get(),
  ).toEqual({ n: 2 })
})

test('[spec: sign-in/password] both credentials must match and rotation revokes a bounded session', async () => {
  const input = { username: 'owner', password: 'test password' }
  env = { DB: env.DB, MASTER_KEY: env.MASTER_KEY, ADMIN_USERNAME: input.username, ADMIN_PASSWORD: input.password }
  expect(await (await call('/auth/methods')).json()).toEqual({ password: true, oidc: false })
  expect((await call('/auth/login', { ...input, password: 'wrong' })).status).toBe(401)
  expect((await call('/auth/login', { ...input, username: 'wrong' })).status).toBe(401)
  expect((await app.request(origin + '/auth/login', { method: 'POST', body: JSON.stringify(input) }, env)).status).toBe(
    403,
  )
  const response = await call('/auth/login', input)
  const header = response.headers.get('set-cookie') ?? ''
  expect(header).toContain('Max-Age=43200')
  expect(header).toContain('HttpOnly')
  expect(header).toContain('Secure')
  const cookie = header.split(';')[0]
  const me = () => call('/admin/me', undefined, '', cookie)
  expect((await me()).status).toBe(200)
  expect((await call('/api?t=caps', undefined, '', cookie)).status).toBe(401)
  expect((await call('/auth/logout', {}, '', cookie)).headers.get('set-cookie')).toContain('Max-Age=0')
  env.ADMIN_USERNAME = 'different'
  expect((await me()).status).toBe(401)
  env.ADMIN_USERNAME = 'owner'
  env.ADMIN_PASSWORD = 'changed'
  expect((await me()).status).toBe(401)
  expect((await call('/api?t=caps')).status).toBe(200)
})

test('[spec: sign-in/locked] a username and one complete method are required', async () => {
  const base = { DB: env.DB, MASTER_KEY: env.MASTER_KEY }
  for (const config of [
    {},
    { ADMIN_PASSWORD: 'test' },
    { OIDC_ISSUER: origin, OIDC_CLIENT_ID: 'id' },
    { ADMIN_USERNAME: 'owner' },
    { ADMIN_USERNAME: 'owner', OIDC_ISSUER: origin },
    { ADMIN_USERNAME: 'owner', ADMIN_PASSWORD: 'test', MASTER_KEY: '' },
  ]) {
    env = { ...base, ...config }
    expect(await (await call('/auth/methods')).json()).toEqual({ password: false, oidc: false })
    expect((await call('/auth/login', { username: 'owner', password: 'test' })).status).toBe(403)
    expect((await call('/auth/callback')).status).toBe(403)
    expect((await call('/admin/me')).status).toBe(401)
  }
})

test('[spec: sign-in/methods] password and OIDC can coexist or operate independently', async () => {
  expect(await (await call('/auth/methods')).json()).toEqual({ password: true, oidc: true })
  const cookie = await owner()
  expect((await call('/admin/me', undefined, '', cookie)).status).toBe(200)
  delete env.ADMIN_PASSWORD
  expect(await (await call('/auth/methods')).json()).toEqual({ password: false, oidc: true })
  expect((await call('/admin/me', undefined, '', cookie)).status).toBe(401)
  expect((await call('/auth/login', { username: 'owner', password: 'test password' })).status).toBe(403)
})

test('[spec: native/delivery] aggregate direct trackers, seal private links and revoke downloads', async () => {
  const { cookie, key } = await fresh()
  const directory = (await (await call('/admin/sources', undefined, '', cookie)).json()) as {
    directory: { id: string }[]
  }
  expect(directory.directory.filter((d) => d.id.startsWith('bt:NabMux:1:'))).toHaveLength(65)
  const passkey = 'private-scene-key'
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'subsplease.org')
      return Response.json({
        release: {
          show: 'Ubuntu',
          episode: '01',
          page: 'ubuntu',
          downloads: [{ res: '720', magnet: 'magnet:?xt=urn:btih:' + hash }],
        },
      })
    if (url.hostname !== 'scenehd.org' || url.searchParams.get('passkey') !== passkey) throw Error('Unexpected request')
    if (url.pathname === '/download.php') return new Response(torrent)
    return Response.json([
      { id: 1, name: 'Ubuntu.Private', category: 5, seeders: 12 },
      { id: 2, name: passkey, category: 5 },
    ])
  })
  try {
    const ids: string[] = []
    for (const [site, account] of [
      ['scenehd', { passkey }],
      ['subsplease', undefined],
    ] as const) {
      const result = await call(
        '/admin/indexer-tests',
        { platform: 'bt:NabMux:1:' + site, exit: 'direct', probe: 'Ubuntu', account },
        '',
        cookie,
      )
      expect(result.status).toBe(200)
      const save = await call('/admin/indexers', await result.json(), '', cookie)
      expect(save.status).toBe(201)
      ids.push(((await save.json()) as { id: string }).id)
    }
    const xml = await (await call('/api?t=search&q=Ubuntu&cat=5000', undefined, key)).text()
    expect(xml).toContain('Ubuntu.Private')
    expect(xml).toContain('[SubsPlease]')
    expect(xml).not.toMatch(/private-scene-key|scenehd.org|passkey=/)
    const links = [...xml.matchAll(/enclosure url="([^"]+)"/g)].map((m) => new URL(m[1]).pathname)
    expect(links).toHaveLength(2)
    const files = await Promise.all(links.map((p) => call(p)))
    const index = files.findIndex((r) => r.status === 200)
    expect(await files[index].text()).toBe(torrent)
    expect(files[1 - index].headers.get('location')).toContain('magnet:?xt=urn:btih:')
    await change(cookie, ids[0], false)
    expect((await call(links[index])).status).toBe(410)
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: indexers/unique] concurrent proofs share a tracker slot across catalogues until removed', async () => {
  const { cookie, upstream } = await trackers()
  try {
    async function proof(platform: string) {
      const response = await call('/admin/indexer-tests', { platform, exit: 'direct' }, '', cookie)
      expect(response.status).toBe(200)
      return response.json()
    }
    const alternative = 'bt:Prowlarr:11:linuxtracker'
    const proofs = await Promise.all([proof(linux), proof(alternative)])
    const saves = await Promise.all(proofs.map((token) => call('/admin/indexers', token, '', cookie)))
    expect(saves.map((r) => r.status).sort()).toEqual([201, 409])
    const [one] = await listed(cookie)
    expect((await change(cookie, one.id, false)).status).toBe(200)
    const retry = await proof(alternative)
    expect((await call('/admin/indexers', retry, '', cookie)).status).toBe(409)
    expect(await listed(cookie)).toMatchObject([{ id: one.id, enabled: false }])
    expect((await change(cookie, one.id)).status).toBe(204)
    expect((await call('/admin/indexers', retry, '', cookie)).status).toBe(201)
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: indexers/unique] alternate showRSS IDs share one site', async () => {
  const { cookie, upstream, save } = await trackers()
  try {
    upstream.mockImplementation(
      async () =>
        new Response(
          '<rss><channel><item><raw_title>Ubuntu</raw_title><link>magnet:?xt=urn:btih:' +
            hash +
            '</link></item></channel></rss>',
        ),
    )
    await save('bt:Prowlarr:11:showrss-yml')
    const other = await call('/admin/indexer-tests', { platform: 'bt:Jackett:0:showrss', exit: 'direct' }, '', cookie)
    expect(other.status).toBe(200)
    expect((await call('/admin/indexers', await other.json(), '', cookie)).status).toBe(409)
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: indexers/unique] other sync keys and exit changes cannot replace a private tracker', async () => {
  const { cookie, save, listed } = await privateSetup()
  const home = await save('home')
  const work = await save('work')
  const key = await syncKey(cookie, 'home')
  expect((await upload(key, { 'proaudiotorrents.org': { sid: 'controlled-home' } })).status).toBe(200)
  expect(await listed()).toHaveLength(2)
  expect((await call('/admin/exits/' + work, { exit: 'home' }, '', cookie)).status).toBe(409)
  expect(await listed()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: home, exit: 'home' }),
      expect.objectContaining({ id: work, exit: 'work' }),
    ]),
  )
  expect((await call('/admin/exits/' + work, { exit: 'work' }, '', cookie)).status).toBe(200)
})

test('[spec: indexers/accounts] a browser sync cannot claim another manual music account', async () => {
  const cookie = await owner()
  const encrypted = await seal({ env } as C, 'source:qqmusic', {
    account: qqAccount('manual'),
    profile: { externalAccountId: 'other', displayName: 'Original', avatarUrl: null },
  })
  db.prepare("UPDATE indexers SET credentials_encrypted=? WHERE id='qqmusic'").run(encrypted)
  const first = await syncKey(cookie)
  await upload(first, qq('browser'))
  await upload(first, qq('refreshed'))
  const second = await syncKey(cookie)
  await upload(second, qq('another'))
  const accounts = (await listed(cookie)).filter((s) => s.platform === 'qqmusic')
  expect(accounts).toHaveLength(3)
  expect(accounts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'qqmusic', account: 'Original' }),
      expect.objectContaining({ sync: first.id, account: 'Music' }),
      expect.objectContaining({ sync: second.id, account: 'Music' }),
    ]),
  )
  expect(db.prepare("SELECT credentials_encrypted FROM indexers WHERE id='qqmusic'").get()).toMatchObject({
    credentials_encrypted: encrypted,
  })
})

test('[spec: indexers/accounts] a matching manual music account keeps its identity and settings', async () => {
  const cookie = await owner()
  await change(cookie, 'qqmusic', false)
  const encrypted = await seal({ env } as C, 'source:qqmusic', {
    account: qqAccount('manual'),
    profile: { externalAccountId: '123', displayName: 'Original', avatarUrl: null },
  })
  db.prepare("UPDATE indexers SET credentials_encrypted=? WHERE id='qqmusic'").run(encrypted)
  const sync = await syncKey(cookie)
  await upload(sync, qq('browser'))
  expect((await listed(cookie)).filter((s) => s.platform === 'qqmusic')).toMatchObject([
    { id: 'qqmusic', name: 'QQ Music', enabled: false, connected: true, sync: sync.id, account: 'Music' },
  ])
})

test('[spec: indexers/public-music] anonymous music has one entry even after disabling it', async () => {
  const { cookie } = await fresh()
  const input = { platform: 'audius', exit: 'direct' }
  const proof = async () => (await call('/admin/indexer-tests', input, '', cookie)).json()
  const first = await proof(),
    second = await proof()
  const saved = await call('/admin/indexers', first, '', cookie)
  expect(saved.status).toBe(201)
  const { id } = (await saved.json()) as { id: string }
  await change(cookie, id, false)
  expect((await call('/admin/indexers', second, '', cookie)).status).toBe(409)
  expect((await call('/admin/indexer-tests', { ...input, account: { token: 'test' } }, '', cookie)).status).toBe(400)
  await change(cookie, id)
  expect((await call('/admin/indexers', second, '', cookie)).status).toBe(201)
})
test('[spec: cookiecloud/native-session] native PT uses the session from CookieCloud for a real search probe', async () => {
  const { cookie } = await fresh()
  const sync = await syncKey(cookie)
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ status: 'success', response: { results: [] } }))
    .mockResolvedValueOnce(
      Response.json({
        status: 'success',
        response: {
          results: [
            {
              groupName: 'Ubuntu',
              torrentId: 41,
              category: 'TvHD',
              size: '10000',
              seeders: 4,
              leechers: 1,
              snatches: 20,
              time: '2024-05-06 09:10:11',
            },
          ],
        },
      }),
    )
  const send = (sid: string) => upload(sync, { 'alpharatio.cc': { sid } })
  await send('expired-session')
  expect(await listed(cookie)).toHaveLength(0)
  await send('verified-session')
  expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get('cookie')).toContain('sid=verified-session')
  expect(await listed(cookie)).toMatchObject([
    { platform: 'bt:NabMux:1:alpharatio', browserSync: true, connected: true, importable: false },
  ])
})

async function archiveAndBooks(input: RequestInfo | URL) {
  if (new URL(String(input)).hostname !== 'ebb.la') return Response.json(docs)
  return new Response(
    '<div id="content"><div class="poststuff"><div class="postname"><a>Ubuntu</a></div></div>' +
      '<div class="entry"><a class="detail download" href="/ubuntu">Ubuntu</a></div></div>',
  )
}

test('[spec: torznab/intent] ask only trackers or recording providers compatible with the request', async () => {
  const { cookie, key, upstream, save } = await trackers()
  try {
    await save(linux)
    await save(archive)
    await add(cookie)
    upstream.mockImplementation(archiveAndBooks)
    await save('bt:Jackett:0:ebookbay')
    const request = async (query: string, domains: string[], recordings = 0) => {
      upstream.mockClear()
      provider.qq.mockClear()
      const response = await call('/api?t=' + query, undefined, key)
      expect(response.status, query).toBe(200)
      expect(upstream.mock.calls.map(([url]) => new URL(String(url)).hostname).sort(), query).toEqual(domains)
      expect(provider.qq, query).toHaveBeenCalledTimes(recordings)
      return response.text()
    }
    expect(await request('caps', [])).toMatch(/<routing\b[^>]*version="1"/)
    await request('movie&q=Bunny', ['archive.org'])
    await request('tvsearch&q=Show&season=2&ep=3', ['archive.org'])
    await request('music&album=Live', ['archive.org'])
    expect(await request('music&artist=Artist&track=Song', [], 1)).toContain('QQ Song')
    await request('book&q=Ubuntu&cat=7020', ['ebb.la'])
    await request('search&q=Story&cat=3030', ['ebb.la'])
    for (const query of ['music&album=Album&cat=3030', 'movie&q=Film&cat=5000', 'book&q=Book&cat=2000']) {
      expect(await request(query, [])).not.toContain('<item>')
    }
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/standard-capabilities] a book search reaches audiobooks only in the Audiobook category', async () => {
  const { cookie, key, upstream, save } = await trackers()
  try {
    await save(archive)
    await add(cookie)
    upstream.mockImplementation(archiveAndBooks)
    await save('bt:Jackett:0:ebookbay')
    const contacted = async (query: string) => {
      upstream.mockClear()
      provider.qq.mockClear()
      expect((await call('/api?t=' + query, undefined, key)).status, query).toBe(200)
      expect(provider.qq, query).not.toHaveBeenCalled()
      return upstream.mock.calls.map(([url]) => new URL(String(url)).hostname).sort()
    }
    const caps = await (await call('/api?t=caps', undefined, key)).text()
    expect(caps).toMatch(/<book-search available="yes"/)
    expect(caps).toMatch(/<subcat id="3030"/)
    expect(await contacted('book&q=Story&cat=3030')).toEqual(['ebb.la'])
    expect(await contacted('book&q=Story')).toEqual(['archive.org', 'ebb.la'])
    expect(await contacted('book&q=Story&cat=7020')).toEqual(['ebb.la'])
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/batches] a continuation contacts only remaining compatible instances', async () => {
  const { cookie, key, save, upstream } = await trackers()
  try {
    await save(linux)
    const instances = []
    for (const credential of ['first', 'second', 'third', 'fourth']) {
      instances.push(await add(cookie, 'direct', credential))
    }
    provider.qq.mockClear()
    upstream.mockClear()
    const batch = (n: number) => call('/api?t=music&track=Song&quality=standard&batch=' + n, undefined, key)
    const first = await batch(0)
    expect(first.headers.get('X-Next-Batch')).toBe('1')
    expect(provider.qq).toHaveBeenCalledTimes(3)
    expect((await batch(0)).status).toBe(200)
    expect(provider.qq).toHaveBeenCalledTimes(3)
    const next = await batch(1)
    expect(next.headers.has('X-Next-Batch')).toBe(false)
    expect(provider.qq).toHaveBeenCalledTimes(4)
    expect(upstream).not.toHaveBeenCalled()
    const feeds = (await first.text()) + (await next.text())
    expect(feeds.match(/<item>/g)).toHaveLength(4)
    for (const id of instances) expect(feeds).toContain(id + ':track:42:standard')
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/automatic-order] group contacts by suitability even when public sources were added first', async () => {
  const installation = await privateSetup()
  const { cookie, key, home, work } = installation
  const { save, upstream } = await trackers(Promise.resolve(installation))
  try {
    await save(archive)
    await save(linux)
    await installation.save('home')
    await installation.save('work', formPlatform)
    await add(cookie)
    const batches = async (query: string, expected: string[]) => {
      for (const [batch, source] of expected.entries()) {
        upstream.mockClear()
        home.fetch.mockClear()
        work.fetch.mockClear()
        provider.qq.mockClear()
        const response = await call(`/api?t=${query}&batch=${batch}`, undefined, key)
        expect(response.status, query).toBe(200)
        const contacted = [
          ...upstream.mock.calls.map(([url]) => new URL(String(url)).hostname),
          ...(home.fetch.mock.calls.length ? ['general'] : []),
          ...(work.fetch.mock.calls.length ? ['specialist'] : []),
          ...(provider.qq.mock.calls.length ? ['recording'] : []),
        ]
        expect(contacted, `${query} batch ${batch}`).toEqual([source])
        expect(response.headers.get('X-Next-Batch')).toBe(batch + 1 < expected.length ? String(batch + 1) : null)
      }
    }
    await batches('tvsearch&q=Ubuntu', ['specialist', 'general', 'archive.org'])
    await batches('music&track=Ubuntu', ['recording', 'general', 'archive.org'])
    await batches('music&album=Ubuntu', ['general', 'archive.org'])
    await batches('movie&q=Ubuntu', ['archive.org'])
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/automatic-capabilities] report enabled release kinds and preserve unbatched track searches', async () => {
  const { cookie, key, save, upstream } = await trackers()
  try {
    const kinds = async () => {
      const caps = await (await call('/api?t=caps', undefined, key)).text()
      return /<routing\b[^>]*\bkinds="([^"]*)"/.exec(caps)?.[1].split(',').sort()
    }
    await add(cookie)
    expect(await kinds()).toEqual(['song'])
    const id = await save(archive)
    upstream.mockClear()
    expect(await kinds()).toEqual(['album', 'ebook', 'movie', 'song', 'tv'])
    expect(await (await call('/api?t=music&track=Song', undefined, key)).text()).toContain('QQ Song')
    expect(upstream).not.toHaveBeenCalled()
    upstream.mockImplementation(archiveAndBooks)
    const books = await save('bt:Jackett:0:ebookbay')
    expect(await kinds()).toEqual(['album', 'audiobook', 'ebook', 'movie', 'song', 'tv'])
    await change(cookie, books, false)
    await change(cookie, id, false)
    expect(await kinds()).toEqual(['song'])
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/recovery] one probe across concurrent clients, increasing delay and empty recovery', async () => {
  const now = vi.spyOn(Date, 'now')
  let time = Date.now()
  now.mockImplementation(() => time)
  try {
    const search = () => call('/api?t=music&q=Backoff&source=qqmusic')
    provider.qq
      .mockRejectedValueOnce(Error('offline'))
      .mockRejectedValueOnce(Error('offline'))
      .mockRejectedValueOnce(Error('offline'))
    expect((await search()).status).toBe(502)
    expect((await search()).status).toBe(502)
    const other = await call('/api?t=music&q=Backoff')
    expect(other.headers.get('X-Failed-Sources')).toBe('qqmusic')
    expect(await other.text()).toContain('Kuwo Song')
    expect(provider.qq).toHaveBeenCalledTimes(2)
    time += 30001
    await Promise.all([search(), search()])
    expect(provider.qq).toHaveBeenCalledTimes(3)
    time += 31000
    await search()
    expect(provider.qq).toHaveBeenCalledTimes(3)
    time += 30000
    provider.qq.mockResolvedValueOnce([])
    expect((await search()).status).toBe(200)
    expect(await (await search()).text()).toContain('QQ Song')
    expect(provider.qq).toHaveBeenCalledTimes(5)
  } finally {
    now.mockRestore()
  }
})

const quarkShare = 'https://pan.quark.cn/s/abcdef012345'
const movieTitle = '流浪地球2'
const magnetLink = `magnet:?xt=urn:btih:${hash}`
function telegramPage(channel: string, title: string, quality = ' 2160p HDR') {
  const post = `<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="${channel}/123">
    <div class="tgme_widget_message_text"><b>${title}${quality}</b><br/>
    <a href="${quarkShare}">夸克</a> 提取码：a2B3<br/>
    <a href="https://www.alipan.com/s/AbC1234DefG">阿里云盘</a><br/>
    <a href="${magnetLink}">${magnetLink}</a></div>
    <a class="tgme_widget_message_date" href="https://t.me/${channel}/123"><time datetime="2026-01-01T12:00:00+00:00"></time></a>
    </div></div>`
  return new Response(
    `<div class="tgme_channel_info_header_username">@${channel}</div>
    <section class="tgme_channel_history">${title ? post : '<div class="tme_no_messages_found">No posts found</div>'}</section>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  )
}
type ShareReplies = {
  channel?: (channel: string, query: string | null) => Response | Promise<Response>
  quarkToken?: () => Response
  quarkList?: (url: URL) => Response
  aliyunList?: () => Response
}
function telegramUpstream(replies: ShareReplies = {}) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin === 'https://drive-pc.quark.cn' && url.pathname.endsWith('/sharepage/token')) {
      const body = input instanceof Request ? await input.text() : String(init?.body)
      expect(JSON.parse(body)).toMatchObject({ pwd_id: 'abcdef012345', passcode: 'a2B3' })
      return replies.quarkToken?.() ?? Response.json({ status: 200, code: 0, data: { stoken: 'ok' } })
    }
    if (url.origin === 'https://drive-pc.quark.cn' && url.pathname.endsWith('/sharepage/detail')) {
      expect(url.searchParams.get('stoken')).toBe('ok')
      return replies.quarkList?.(url) ?? Response.json({ status: 200, code: 0, data: { list: [{ fid: 'abc' }] } })
    }
    if (url.origin === 'https://api.aliyundrive.com') {
      if (url.pathname === '/v2/share_link/get_share_token') return Response.json({ share_token: 'ok' })
      if (url.pathname === '/adrive/v2/file/list_by_share')
        return replies.aliyunList?.() ?? Response.json({ items: [{ file_id: 'abc' }] })
    }
    const channel = url.pathname.slice(3)
    expect(url.origin).toBe('https://t.me')
    expect(url.pathname).toMatch(/^\/s\/\w+$/)
    expect(new Headers(input instanceof Request ? input.headers : init?.headers).has('Authorization')).toBe(false)
    const q = url.searchParams.get('q')
    if (replies.channel) return replies.channel(channel, q)
    if (channel === 'timeout') throw new DOMException('Timed out', 'TimeoutError')
    const title = q === '庆余年' ? '庆余年 S02E03' : q === movieTitle ? movieTitle : ''
    return telegramPage(channel, title)
  })
}
type ChannelSource = { id: string; platform: string; channelHealth: string; enabled: boolean }
async function addChannels(cookie: string, names: string[]) {
  const result = await call('/admin/indexers', { channels: names, exit: 'direct' }, '', cookie)
  expect(result.status).toBe(201)
  return ((await result.json()) as { added: ChannelSource[] }).added
}
async function saveChannel(cookie: string, channel = 'movies') {
  return (await addChannels(cookie, [channel]))[0].id
}
async function listChannels(cookie: string) {
  const result = await call('/admin/sources', undefined, '', cookie)
  expect(result.status).toBe(200)
  return ((await result.json()) as { sources: ChannelSource[] }).sources
}
async function clientKey(cookie: string, protocols?: string[]) {
  const result = protocols
    ? await call('/admin/keys', { protocols }, '', cookie)
    : await app.request(origin + '/admin/keys', { method: 'POST', headers: { Origin: origin, Cookie: cookie } }, env)
  expect(result.ok).toBe(true)
  return ((await result.json()) as { key: string }).key
}

test('[spec: telegram/configure] save offline and check reachability independently of posts', async () => {
  const { cookie } = await fresh()
  const upstream = telegramUpstream()
  try {
    for (const names of [[], ['../invalid'], ['movies', 'https://t.me/videos']])
      expect((await call('/admin/indexers', { channels: names, exit: 'direct' }, '', cookie)).status).toBe(400)
    expect(
      (await call('/admin/indexer-tests', { platform: 'telegram:movies', exit: 'direct' }, '', cookie)).status,
    ).toBe(400)
    expect(await listChannels(cookie)).toEqual([])
    const id = await saveChannel(cookie, 'MoVies')
    expect(await listChannels(cookie)).toMatchObject([
      { id, platform: 'telegram:movies', enabled: true, channelHealth: 'unknown' },
    ])
    const other = await saveChannel(cookie, 'timeout')
    expect(upstream).not.toHaveBeenCalled()
    expect((await call('/admin/indexer-tests', { id }, '', cookie)).status).toBe(200)
    expect(upstream).toHaveBeenCalledOnce()
    const [input] = upstream.mock.calls[0]
    expect(input instanceof Request ? input.url : String(input)).toBe('https://t.me/s/movies')
    expect((await call('/admin/indexer-tests', { id: other }, '', cookie)).status).toBe(502)
    expect(await listChannels(cookie)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id, channelHealth: 'reachable' }),
        expect.objectContaining({ id: other, channelHealth: 'unreachable', enabled: true }),
      ]),
    )
    expect(await (await change(cookie, id, false)).json()).toMatchObject({ enabled: false, search: false })
    expect(await (await change(cookie, id, true)).json()).toMatchObject({ enabled: true, search: true })
    expect((await change(cookie, id)).status).toBe(204)
    expect(await listChannels(cookie)).toMatchObject([{ id: other, platform: 'telegram:timeout', enabled: true }])
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: telegram/clients] each key limits capabilities and releases even when selecting an exact source', async () => {
  const cookie = await owner()
  const upstream = telegramUpstream()
  try {
    const id = await saveChannel(cookie)
    const shares = await clientKey(cookie, ['cloudshare'])
    const audio = await clientKey(cookie, ['http'])
    const defaultKey = await clientKey(cookie)
    const get = async (key: string, query: string) => {
      const result = await call(`/api?t=${query}`, undefined, key)
      expect(result.status).toBe(200)
      return result.text()
    }
    const movie = `movie&q=${movieTitle}&indexer=${id}`
    const list = await (await call('/admin/keys', undefined, '', cookie)).json()
    expect(list).toMatchObject({
      keys: expect.arrayContaining([expect.objectContaining({ id: shares.slice(0, 10), protocols: ['cloudshare'] })]),
    })
    expect((await call('/admin/keys', { protocols: ['bogus'] }, '', cookie)).status).toBe(400)
    expect(await get(shares, 'caps')).toContain('<movie-search available="yes"')
    expect(await get(shares, 'caps')).toContain('<music-search available="no"')
    expect(await get(shares, 'music&q=Song&indexer=netease')).not.toContain('<item>')
    const restricted = await get(shares, movie)
    expect(restricted).toContain(quarkShare)
    expect(restricted).not.toContain('magnet:')
    expect(await get(audio, `caps&indexer=${id}`)).toContain('<movie-search available="no"')
    expect(await get(audio, movie)).not.toContain('<item>')
    for (const key of ['client', defaultKey]) {
      const feed = await get(key, movie)
      expect(feed).toContain(magnetLink)
      expect(feed).not.toMatch(/cloudshare|passcode|pan\.quark|alipan/)
      expect(await get(key, 'music&q=Song&indexer=netease')).toContain('audio/mpeg')
    }
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/protocols] declare served protocols and filter a search by one protocol', async () => {
  const { cookie, key } = await fresh()
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin === 'https://drive-pc.quark.cn' && url.pathname.endsWith('/sharepage/token'))
      return Response.json({ status: 200, code: 0, data: { stoken: 'ok' } })
    if (url.origin === 'https://drive-pc.quark.cn' && url.pathname.endsWith('/sharepage/detail'))
      return Response.json({ status: 200, code: 0, data: { list: [{ fid: 'abc' }] } })
    if (url.origin === 'https://api.aliyundrive.com') {
      if (url.pathname === '/v2/share_link/get_share_token') return Response.json({ share_token: 'ok' })
      if (url.pathname === '/adrive/v2/file/list_by_share') return Response.json({ items: [{ file_id: 'abc' }] })
    }
    if (url.origin === 'https://t.me')
      return telegramPage(url.pathname.slice(3), url.searchParams.get('q') === movieTitle ? movieTitle : '')
    if (url.hostname === 'linuxtracker.org') return new Response(html)
    if (url.pathname === '/advancedsearch.php') return Response.json(docs)
    return new Response(torrent)
  })
  const save = async (platform: string) => {
    const proof = await call('/admin/indexer-tests', { platform, exit: 'direct' }, '', cookie)
    expect(proof.status).toBe(200)
    const saved = await call('/admin/indexers', await proof.json(), '', cookie)
    expect(saved.status).toBe(201)
    return ((await saved.json()) as { id: string }).id
  }
  try {
    await add(cookie)
    await saveChannel(cookie)
    await save(linux)
    const allKey = await clientKey(cookie, ['torrent', 'http', 'cloudshare'])
    const shareKey = await clientKey(cookie, ['cloudshare'])
    const torrentKey = await clientKey(cookie, ['torrent'])
    const advertised = async (key: string) => {
      const caps = await (await call('/api?t=caps', undefined, key)).text()
      return /<routing\b[^>]*\bprotocols="([^"]*)"/.exec(caps)?.[1]
    }
    expect(await advertised(allKey)).toBe('torrent,http,cloudshare')
    expect(await advertised(shareKey)).toBe('cloudshare')
    expect(await advertised(torrentKey)).toBe('torrent')
    expect(await advertised(key)).toBe('torrent,http')
    provider.qq.mockClear()
    upstream.mockClear()
    const shares = await call(`/api?t=movie&q=${movieTitle}&protocol=cloudshare`, undefined, allKey)
    expect(shares.status).toBe(200)
    const shareXml = await shares.text()
    expect(shareXml).toContain(quarkShare)
    expect(shareXml).toContain('www.alipan.com')
    expect(shareXml).not.toContain('magnet:')
    expect(provider.qq).not.toHaveBeenCalled()
    expect(
      upstream.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input)).hostname),
    ).not.toContain('linuxtracker.org')
    const torrentXml = await (await call(`/api?t=movie&q=${movieTitle}&protocol=torrent`, undefined, allKey)).text()
    expect(torrentXml).toContain(magnetLink)
    expect(torrentXml).not.toMatch(/cloudshare|pan\.quark|alipan/)
    provider.qq.mockClear()
    const httpXml = await (await call('/api?t=music&q=Song&protocol=http', undefined, allKey)).text()
    expect(httpXml).toContain('QQ Song')
    expect(httpXml).toContain('name="protocol" value="http"')
    expect(httpXml).not.toMatch(/magnet:|cloudshare|pan\.quark/)
    expect(
      await (await call(`/api?t=movie&q=${movieTitle}&protocol=cloudshare`, undefined, torrentKey)).text(),
    ).not.toContain('<item>')
    const ids = (xml: string) => [...xml.matchAll(/<guid[^>]*>([^<]+)<\/guid>/g)].map((m) => m[1]).sort()
    const first = await (
      await call(`/api?t=movie&q=${movieTitle}&protocol=cloudshare&batch=0`, undefined, allKey)
    ).text()
    const second = await (
      await call(`/api?t=movie&q=${movieTitle}&protocol=cloudshare&batch=0`, undefined, allKey)
    ).text()
    expect(ids(first).length).toBeGreaterThan(0)
    expect(ids(first)).toEqual(ids(second))
    expect((await call(`/api?t=movie&q=${movieTitle}&protocol=bogus`, undefined, allKey)).status).toBe(400)
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: telegram/videos] one post delivers distinct shares and a magnet in the matching movie or episode search', async () => {
  const { cookie } = await fresh()
  const upstream = telegramUpstream()
  try {
    const id = await saveChannel(cookie)
    const key = await clientKey(cookie, ['cloudshare', 'torrent'])
    const search = async (query: string) => (await call(`/api?t=${query}`, undefined, key)).text()
    const feed = await search(`movie&q=${movieTitle}`)
    const items = feed.match(/<item>.*?<\/item>/gs) ?? []
    expect(items).toHaveLength(3)
    const quark = items.find((item) => item.includes('name="provider" value="quark"'))
    expect(quark).toContain(`<link>${quarkShare}</link>`)
    expect(quark).toContain('name="protocol" value="cloudshare"')
    expect(quark).toContain('name="passcode" value="a2B3"')
    expect(quark).not.toContain('<enclosure')
    const aliyun = items.find((item) => item.includes('name="provider" value="aliyundrive"'))
    expect(aliyun).toContain('https://www.alipan.com/s/AbC1234DefG')
    expect(aliyun).not.toContain('passcode')
    expect(feed).toContain(`name="magneturl" value="${magnetLink}"`)
    const ids = (xml: string) => new Set([...xml.matchAll(/<guid[^>]*>([^<]+)<\/guid>/g)].map((m) => m[1]))
    expect(ids(feed).size).toBe(3)
    expect(ids(await search(`movie&q=${movieTitle}`))).toEqual(ids(feed))
    expect(await search('tvsearch&q=庆余年&season=2&ep=3')).toContain('S02E03')
    expect(await search('tvsearch&q=庆余年&season=2&ep=4')).not.toContain('<item>')
    const results = await (await call(`/admin/search?q=${movieTitle}&indexer=${id}`, undefined, '', cookie)).json()
    expect(results).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ delivery: 'cloudshare', provider: 'quark', url: quarkShare }),
      ]),
    })
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: torznab/standard-feed] a Telegram magnet carries the magnet as its enclosure', async () => {
  const { cookie } = await fresh()
  await saveChannel(cookie)
  const key = await clientKey(cookie, ['cloudshare', 'torrent'])
  const upstream = telegramUpstream()
  try {
    const items =
      (await (await call(`/api?t=movie&q=${movieTitle}`, undefined, key)).text()).match(/<item>.*?<\/item>/gs) ?? []
    const magnet = items.find((item) => item.includes('name="protocol" value="torrent"'))
    expect(magnet).toContain(`<enclosure url="${magnetLink}" type="application/x-bittorrent"`)
    expect(magnet).toContain(`name="magneturl" value="${magnetLink}"`)
    for (const share of items.filter((item) => item.includes('value="cloudshare"')))
      expect(share).not.toContain('<enclosure')
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: telegram/source-page] shares and magnets name their public post', async () => {
  const { cookie } = await fresh()
  await saveChannel(cookie)
  const key = await clientKey(cookie, ['cloudshare', 'torrent'])
  const upstream = telegramUpstream()
  try {
    const feed = await (await call(`/api?t=movie&q=${movieTitle}`, undefined, key)).text()
    const items = feed.match(/<item>.*?<\/item>/gs) ?? []
    expect(items).toHaveLength(3)
    for (const item of items) expect(item).toContain('<comments>https://t.me/movies/123</comments>')
    const quark = items.find((item) => item.includes(quarkShare))
    expect(quark).toContain(`<link>${quarkShare}</link>`)
    expect(quark).not.toContain('<enclosure')
    expect(quark).toContain('name="provider" value="quark"')
    expect(quark).toContain('name="passcode" value="a2B3"')
  } finally {
    upstream.mockRestore()
  }
  const unnamed = await saveChannel(cookie, 'unnamed')
  const anonymous = telegramUpstream({
    channel: async (channel, q) =>
      new Response(
        (await telegramPage(channel, q === movieTitle ? movieTitle : '').text()).replace(/ data-post="[^"]*"/, ''),
      ),
  })
  try {
    const feed = await (await call(`/api?t=movie&q=${movieTitle}&indexer=${unnamed}`, undefined, key)).text()
    expect(feed).toContain('<item>')
    expect(feed).not.toContain('<comments>')
  } finally {
    anonymous.mockRestore()
  }
})

test('[spec: telegram/metadata] report verified totals in both feeds and drop stale metadata on a cached search', async () => {
  const { cookie } = await fresh()
  const id = await saveChannel(cookie)
  const key = await clientKey(cookie, ['cloudshare', 'torrent'])
  const channel = vi.fn((name: string) => telegramPage(name, movieTitle))
  const now = Date.now()
  const expiry = now + 86400000
  const file = { fid: 'abc', file_name: 'video.mkv', dir: false, size: 5368709120 }
  const replies: ShareReplies = {
    channel,
    quarkList: () =>
      Response.json({
        status: 200,
        code: 0,
        metadata: { _total: 1 },
        data: { share: { status: 1, title: 'Movie & Extras', expired_at: expiry }, list: [file] },
      }),
  }
  const upstream = telegramUpstream(replies)
  const search = async () => {
    const response = await call(`/api?t=movie&q=${movieTitle}&indexer=${id}&batch=0`, undefined, key)
    expect(response.status).toBe(200)
    const items = (await response.text()).match(/<item>.*?<\/item>/gs) ?? []
    const magnet = items.find((item) => item.includes(magnetLink))
    expect(magnet).toContain('name="protocol" value="torrent"')
    expect(magnet).not.toMatch(/<size>|name="(?:size|files|sharename|sharekind|expiresat|verifiedat)"/)
    const quark = items.find((item) => item.includes(quarkShare))
    expect(quark).toContain(`<title>${movieTitle} 2160p HDR</title>`)
    expect(quark).toContain('>quark:abcdef012345</guid>')
    expect(quark).toContain('name="passcode" value="a2B3"')
    return quark
  }
  vi.useFakeTimers({ toFake: ['Date'], now })
  try {
    const item = await search()
    expect(item).toContain('<size>5368709120</size>')
    expect(item).toContain('name="size" value="5368709120"')
    expect(item).toContain('name="files" value="1"')
    expect(item).toContain('name="sharename" value="Movie &amp; Extras"')
    expect(item).toContain('name="sharekind" value="file"')
    expect(item).toContain(`name="expiresat" value="${new Date(expiry).toISOString()}"`)
    expect(item).toContain(`name="verifiedat" value="${new Date(now).toISOString()}"`)
    const consoleResponse = await call(`/admin/search?q=${movieTitle}&indexer=${id}`, undefined, '', cookie)
    expect(await consoleResponse.json()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          provider: 'quark',
          title: movieTitle + ' 2160p HDR',
          shareName: 'Movie & Extras',
          size: file.size,
          files: 1,
          shareKind: 'file',
          expiresAt: new Date(expiry).toISOString(),
          verifiedAt: new Date(now).toISOString(),
        }),
      ]),
    })
    channel.mockClear()
    vi.setSystemTime(now + 2000)
    replies.quarkList = () => Response.json({ status: 200, code: 0, data: { list: [{ fid: 'def' }] } })
    const freshShare = await search()
    expect(freshShare).toContain(`name="verifiedat" value="${new Date(now + 2000).toISOString()}"`)
    expect(freshShare).not.toMatch(/<size>|name="(?:size|files|sharename|sharekind|expiresat)"/)
    replies.quarkList = () =>
      Response.json({
        status: 200,
        code: 0,
        metadata: { _total: 4 },
        data: { list: [{ fid: 'folder', dir: true, file_name: 'Season 1', size: 1234 }] },
      })
    expect(await search()).not.toMatch(/<size>|name="(?:size|files)"/)
    expect(channel).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    upstream.mockRestore()
  }
})

test('[spec: telegram/quality] name a share by the quality of its largest video file', async () => {
  const { cookie } = await fresh()
  const id = await saveChannel(cookie)
  const key = await clientKey(cookie, ['cloudshare'])
  const title = '挽救计划 Project Hail Mary (2026)'
  const folder = [{ fid: 'e', file_name: 'Project.Hail.Mary.2026.1080p.BluRay.x264.mkv', dir: false, size: 9000000000 }]
  let list: { fid: string; file_name: string; dir: boolean; size: number }[] = [
    { fid: 'a', file_name: 'sample.mkv', dir: false, size: 1024 },
    { fid: 'b', file_name: 'Project.Hail.Mary.2026.2160p.WEB-DL.DV.H265.mkv', dir: false, size: 5000000000 },
    { fid: 'c', file_name: 'Project.Hail.Mary.2026.zh.srt', dir: false, size: 2048 },
  ]
  const upstream = telegramUpstream({
    channel: (name: string) => telegramPage(name, title, ''),
    quarkList: (url) => {
      const inner = url.searchParams.get('pdir_fid') !== '0'
      const page = inner ? folder : list
      return Response.json({
        status: 200,
        code: 0,
        metadata: { _total: page.length },
        data: { share: { status: 1 }, list: page },
      })
    },
  })
  const search = async () => {
    const response = await call(`/api?t=movie&q=Project%20Hail%20Mary&indexer=${id}&batch=0`, undefined, key)
    expect(response.status).toBe(200)
    return ((await response.text()).match(/<item>.*?<\/item>/gs) ?? []).find((item) => item.includes(quarkShare))
  }
  try {
    const named = await search()
    expect(named).toContain(`<title>${title} 2160p WEB-DL DV H265</title>`)
    expect(named).toContain('name="filename" value="Project.Hail.Mary.2026.2160p.WEB-DL.DV.H265.mkv"')
    list = [{ fid: 'f', file_name: '挽救计划', dir: true, size: 0 }]
    expect(await search()).toContain(`<title>${title} 1080p BluRay x264</title>`)
    list = [{ fid: 'd', file_name: '挽救计划.mkv', dir: false, size: 5000000000 }]
    const plain = await call(`/admin/search?q=Project%20Hail%20Mary&indexer=${id}`, undefined, '', cookie)
    expect(await plain.json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ title, fileName: '挽救计划.mkv' })]),
    })
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: telegram/quality] keep the quality a Telegram title already gives', () => {
  expect(withQuality('Movie 2160p HDR', 'Movie.1080p.WEB-DL.x264.mkv')).toBe('Movie 2160p HDR WEB-DL x264')
  expect(withQuality('Movie', undefined, 'Movie 4K REMUX')).toBe('Movie 4K REMUX')
  expect(withQuality('Movie', 'Movie.mkv')).toBe('Movie')
})

test('[spec: telegram/drives] carry each verified provider and passcode from Telegram to Torznab', async () => {
  const { cookie } = await fresh()
  const drives = [
    ['tianyi', 'https://cloud.189.cn/t/AbC1234DefG', 'aB12'],
    ['mobile', 'https://yun.139.com/shareweb/#/w/i/AbC1234DefG', 'bC23'],
    ['uc', 'https://drive.uc.cn/s/AbC1234DefG', 'cD34'],
    ['xunlei', 'https://pan.xunlei.com/s/AbC1234DefG', 'dE45'],
    ['pikpak', 'https://mypikpak.com/s/AbC1234DefG', 'eF56'],
    ['guangya', 'https://www.guangyapan.com/s/AbC1234DefG', 'fG67'],
  ]
  const links = drives.map(([name, url, pwd]) =>
    name === 'xunlei' ? `<a href="${url}?pwd=${pwd}">迅雷</a>` : `<a href="${url}">${name}</a> 提取码：${pwd}`,
  )
  const upstream = telegramUpstream({
    channel: () =>
      new Response(`<section class="tgme_channel_history"><div class="tgme_widget_message_text">
      ${movieTitle} 2160p<br/>${links.join('<br/>')}<br/>
      <a href="https://drive.uc.cn.example.org/s/other">仿冒链接</a></div></section>`),
  })
  const check = vi.spyOn(shareCheck, 'confirmed').mockResolvedValue({ verifiedAt: new Date().toISOString() })
  try {
    const id = await saveChannel(cookie)
    const key = await clientKey(cookie, ['cloudshare'])
    const search = async (credential = key) => {
      const response = await call(`/api?t=movie&q=${movieTitle}&indexer=${id}`, undefined, credential)
      expect(response.status).toBe(200)
      return (await response.text()).match(/<item>.*?<\/item>/gs) ?? []
    }
    expect(await search(await clientKey(cookie, ['torrent']))).toEqual([])
    expect(check).not.toHaveBeenCalled()
    const items = await search()
    expect(items).toHaveLength(drives.length)
    expect(check).toHaveBeenCalledTimes(drives.length)
    for (const [name, url, passcode] of drives) {
      const item = items.find((value) => value.includes(`name="provider" value="${name}"`))
      expect(item).toContain(`<link>${url}</link>`)
      expect(item).toContain(`name="passcode" value="${passcode}"`)
      expect(item).toContain('name="protocol" value="cloudshare"')
      expect(item).not.toContain('<enclosure')
      expect(check.mock.calls.map(([share]) => share)).toContainEqual(
        expect.objectContaining({ provider: name, url, passcode }),
      )
    }
    const guids = (feed: string[]) => new Set(feed.map((item) => /<guid[^>]*>([^<]+)<\/guid>/.exec(item)?.[1]))
    expect(guids(items).size).toBe(drives.length)
    expect(guids(items)).not.toContain(undefined)
    expect(guids(await search())).toEqual(guids(items))
    check.mockResolvedValue(false)
    expect(await search()).toEqual([])
    const consoleResults = await call(`/admin/search?q=${movieTitle}&indexer=${id}`, undefined, '', cookie)
    expect(await consoleResults.json()).toMatchObject({ items: [] })
  } finally {
    check.mockRestore()
    upstream.mockRestore()
  }
})

test('[spec: telegram/providers] verify and search only the drives a client wants', async () => {
  const { cookie } = await fresh()
  const asked: (string | null)[] = []
  const upstream = telegramUpstream({
    channel: (_channel, q) => {
      asked.push(q)
      return new Response(`<section class="tgme_channel_history"><div class="tgme_widget_message_text">
      ${movieTitle} 2160p<br/><a href="https://pan.quark.cn/s/AbC1234DefG">q</a><br/>
      <a href="https://pan.xunlei.com/s/AbC1234DefG">x</a><br/>
      <a href="https://115.com/s/AbC1234DefG">115</a><br/>
      <a href="${magnetLink}">m</a></div></section>`)
    },
  })
  const check = vi.spyOn(shareCheck, 'confirmed').mockResolvedValue({ verifiedAt: new Date().toISOString() })
  try {
    const id = await saveChannel(cookie)
    const key = await clientKey(cookie, ['cloudshare', 'torrent'])
    const search = async (extra = '') => {
      asked.length = 0
      check.mockClear()
      const response = await call(`/api?t=movie&q=${movieTitle}&indexer=${id}${extra}`, undefined, key)
      expect(response.status).toBe(200)
      return (await response.text()).match(/<item>.*?<\/item>/gs) ?? []
    }
    const providers = (items: string[]) =>
      items.flatMap((item) => /name="provider" value="([^"]+)"/.exec(item)?.[1] ?? [])
    expect(await (await call('/api?t=caps', undefined, key)).text()).toMatch(
      /<movie-search[^>]*supportedParams="[^"]*provider/,
    )
    const all = await search()
    expect(providers(all).sort()).toEqual(['115', 'quark', 'xunlei'])
    expect(asked).toEqual([movieTitle])
    expect(check).toHaveBeenCalledTimes(3)
    const quark = await search('&provider=quark,nonsense')
    expect(providers(quark)).toEqual(['quark'])
    expect(quark.some((item) => item.includes('magnet:'))).toBe(true)
    expect(check).toHaveBeenCalledTimes(1)
    expect(check.mock.calls[0][0]).toMatchObject({ provider: 'quark' })
    expect(asked).toEqual([`${movieTitle} quark`])
    expect(providers(await search('&provider=nonsense')).sort()).toEqual(['115', 'quark', 'xunlei'])
    expect(providers(await search('&provider='))).toHaveLength(3)
    expect(providers(await search('&provider=xunlei,115')).sort()).toEqual(['115', 'xunlei'])
    expect(asked).toEqual([movieTitle, `${movieTitle} xunlei`])
    expect(providers(await search('&provider=quark,xunlei,baidu,aliyundrive')).sort()).toEqual(['quark', 'xunlei'])
    expect(asked).toEqual([movieTitle])
  } finally {
    check.mockRestore()
    upstream.mockRestore()
  }
})

test('[spec: telegram/reliability] deduplicate before paging and distinguish an unavailable channel from no hits', async () => {
  const { cookie } = await fresh()
  const upstream = telegramUpstream()
  try {
    const healthy = await saveChannel(cookie)
    await saveChannel(cookie, 'reposts')
    const failed = await saveChannel(cookie, 'timeout')
    const key = await clientKey(cookie, ['cloudshare'])
    const mixed = await call(`/api?t=movie&q=${movieTitle}`, undefined, key)
    expect(mixed.headers.get('X-Failed-Sources')).toBe(failed)
    const xml = await mixed.text()
    expect(xml.match(/<item>/g)).toHaveLength(2)
    expect(xml).toContain('total="2"')
    const page = await call(`/api?t=movie&q=${movieTitle}&limit=1&offset=1`, undefined, key)
    expect(await page.text()).toContain('offset="1" total="2"')
    const empty = await call(`/api?t=movie&q=absent&indexer=${healthy}`, undefined, key)
    expect(empty.status).toBe(200)
    expect(empty.headers.get('X-Failed-Sources')).toBeNull()
    expect(await empty.text()).not.toContain('<item>')
    expect((await call(`/api?t=movie&q=absent&indexer=${failed}`, undefined, key)).status).toBe(502)
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: telegram/verified] recheck listings even when the Telegram search page is cached', async () => {
  const { cookie } = await fresh()
  const channel = vi.fn((name: string) => telegramPage(name, movieTitle))
  const replies: ShareReplies = { channel }
  const upstream = telegramUpstream(replies)
  try {
    const id = await saveChannel(cookie)
    const key = await clientKey(cookie, ['cloudshare', 'torrent'])
    const search = async () => {
      const response = await call(`/api?t=movie&q=${movieTitle}&indexer=${id}&batch=0`, undefined, key)
      expect(response.status).toBe(200)
      return response.text()
    }
    expect(await search()).toContain(quarkShare)
    replies.quarkToken = () => Response.json({ status: 200, code: 41008, message: 'locked' })
    const locked = await search()
    expect(channel).toHaveBeenCalledOnce()
    expect(locked).not.toMatch(/pan\.quark|a2B3/)
    expect(locked).toContain('www.alipan.com')
    expect(locked).toContain(magnetLink)
    replies.quarkToken = undefined
    replies.aliyunList = () => Response.json({ code: 'ShareExpiredError' })
    replies.quarkList = () => Response.json({ status: 200, code: 0, data: { list: [] } })
    const empty = await search()
    expect(empty).not.toMatch(/cloudshare|pan\.quark|alipan|a2B3/)
    expect(empty).toContain(magnetLink)
    replies.quarkList = () => {
      throw new DOMException('Timed out', 'TimeoutError')
    }
    replies.aliyunList = () => new Response('challenge', { status: 403 })
    const consoleResults = await call(`/admin/search?q=${movieTitle}&indexer=${id}`, undefined, '', cookie)
    expect(consoleResults.status).toBe(200)
    expect(await consoleResults.json()).toMatchObject({ items: [{ delivery: 'magnet', url: magnetLink }] })
    replies.quarkList = () => new Response('<html>verification required</html>')
    replies.aliyunList = () => Response.json({ items: [] })
    expect(await search()).not.toMatch(/cloudshare|pan\.quark|alipan|a2B3/)
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: telegram/bulk] add the complete directory offline, skipping duplicates and existing channels', async () => {
  const { cookie } = await fresh()
  const upstream = telegramUpstream()
  try {
    const existing = await saveChannel(cookie, channels[0])
    await change(cookie, existing, false)
    const added = await addChannels(cookie, [...channels, channels[1].toUpperCase()])
    expect(added.map((row) => row.platform).sort()).toEqual(
      channels
        .slice(1)
        .map((name) => `telegram:${name}`)
        .sort(),
    )
    expect(added.every((row) => row.enabled)).toBe(true)
    expect(await addChannels(cookie, channels)).toEqual([])
    const saved = await listChannels(cookie)
    expect(saved).toHaveLength(channels.length)
    expect(saved.find((row) => row.id === existing)).toMatchObject({ enabled: false })
    expect(upstream).not.toHaveBeenCalled()
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: telegram/coverage] search the entire directory and report channel health independently of shares', async () => {
  const { cookie } = await fresh()
  const queried: string[] = []
  const [healthy, unsupported, failed] = channels
  const upstream = telegramUpstream({
    channel(channel, query) {
      queried.push(channel)
      expect(query).toBe(movieTitle)
      if (channel === failed) throw new DOMException('Timed out', 'TimeoutError')
      if (channel === unsupported)
        return new Response(`<section class="tgme_channel_history"><div class="tgme_widget_message_text">${movieTitle}
          <a href="https://unknown.example/s/abc">新网盘</a></div></section>`)
      return telegramPage(channel, channel === healthy ? movieTitle : '')
    },
  })
  try {
    await addChannels(cookie, channels)
    const disabled = await saveChannel(cookie, 'disabled')
    await change(cookie, disabled, false)
    const key = await clientKey(cookie, ['cloudshare'])
    const result = await call(`/api?t=movie&q=${movieTitle}`, undefined, key)
    expect(result.status).toBe(200)
    expect(queried.sort()).toEqual([...channels].sort())
    const xml = await result.text()
    expect(xml).toContain(quarkShare)
    expect(xml).not.toContain('unknown.example')
    const rows = await listChannels(cookie)
    const unavailable = rows.find((row) => row.platform === `telegram:${failed}`)
    expect(result.headers.get('X-Failed-Sources')).toBe(unavailable?.id)
    expect(unavailable).toMatchObject({ channelHealth: 'unreachable', enabled: true })
    expect(rows.find((row) => row.id === disabled)?.channelHealth).toBe('unknown')
    expect(rows.filter((row) => row.channelHealth === 'reachable')).toHaveLength(channels.length - 1)
    upstream.mockResolvedValueOnce(telegramPage(failed, ''))
    const retry = await call(`/api?t=movie&q=retry&indexer=${unavailable?.id}`, undefined, key)
    expect(retry.status).toBe(200)
    expect(await retry.text()).not.toContain('<item>')
    expect((await listChannels(cookie)).find((row) => row.id === unavailable?.id)?.channelHealth).toBe('reachable')
  } finally {
    upstream.mockRestore()
  }
})

test('[spec: telegram/coverage] final failed batch reports failures without invalidating earlier hits', async () => {
  const { cookie } = await fresh()
  let offline = false
  const upstream = telegramUpstream({
    channel(channel) {
      if (offline) throw new DOMException('Timed out', 'TimeoutError')
      return telegramPage(channel, movieTitle)
    },
  })
  try {
    await addChannels(cookie, channels.slice(0, 6))
    const key = await clientKey(cookie, ['cloudshare'])
    const search = (batch: number) => call(`/api?t=movie&q=${movieTitle}&batch=${batch}`, undefined, key)
    const first = await search(0)
    expect(first.headers.get('X-Next-Batch')).toBe('1')
    expect(await first.text()).toContain(quarkShare)
    offline = true
    const last = await search(1)
    expect(last.status).toBe(200)
    expect(last.headers.has('X-Next-Batch')).toBe(false)
    expect(await last.text()).not.toContain('<item>')
    const failed = (await listChannels(cookie)).filter((row) => row.channelHealth === 'unreachable')
    expect(failed).toHaveLength(3)
    expect(last.headers.get('X-Failed-Sources')?.split(',').sort()).toEqual(failed.map((row) => row.id).sort())
  } finally {
    upstream.mockRestore()
  }
})
