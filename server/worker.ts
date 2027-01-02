import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { anynab } from './anynab'
import { admin, auth, client, digest, type Env, protocols, random } from './auth'
import { directOnly } from './cardigann'
import { lookupSite, trackerRoutes } from './cardigann/registry'
import { cookieCloud, createSync, listSyncs, removeSync } from './cookiecloud'
import { directory } from './definitions'
import { localeOf, messagesFor, Problem, problemText } from './i18n'
import { assertTrackerExit, create, instance, platformName, rows, setExit, testIndexer, update, view } from './indexers'
import { bookDirectory, nativeDirectory } from './native'
import { checkExit, exitInput, exits, tunnelExits, withExit } from './network'
import { MusicResourceUnavailableError } from './providers'
import { connect } from './sources'
import { download, find, index, resolve } from './tracks'

const app = new Hono<Env>()
const temporaryRefusals = new Set(['risk_control', 'rate_limited'])
app.onError((e, c) => {
  const temporary = e instanceof MusicResourceUnavailableError && temporaryRefusals.has(e.availability.reason)
  const status =
    e instanceof MusicResourceUnavailableError
      ? temporary
        ? 503
        : 409
      : e instanceof HTTPException
        ? e.status
        : e instanceof z.ZodError || e instanceof SyntaxError
          ? 400
          : 502
  const music = c.req.path.startsWith('/dl/') && !c.req.path.startsWith('/dl/bt.')
  if (e instanceof MusicResourceUnavailableError)
    console.warn(JSON.stringify({ event: 'music_unavailable', ...e.availability }))
  else if (music && status >= 500)
    console.warn(JSON.stringify({ event: 'music_failed', status, error: String(e), cause: String(e.cause ?? '') }))
  if (status === 401) c.header('WWW-Authenticate', 'Bearer')
  if (temporary) c.header('Retry-After', '60')
  const t = messagesFor(c)
  const title = t.titles[status] ?? t.unavailable
  const detail =
    e instanceof MusicResourceUnavailableError
      ? (problemText(c, e.availability.reason ?? '') ?? t.problems.incomplete)
      : e instanceof Problem
        ? t.problems[e.code]
        : title
  return c.body(
    JSON.stringify({ type: 'about:blank', title, status, detail, instance: `urn:request:${c.get('requestId')}` }),
    status,
    { 'Content-Type': 'application/problem+json' },
  )
})
app.use('*', async (c, next) => {
  const path = c.req.path
  c.set('requestId', crypto.randomUUID())
  c.header('Request-Id', c.get('requestId'))
  c.header('Cache-Control', 'private, no-store')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Content-Type-Options', 'nosniff')
  if (path.startsWith('/admin/') || path.startsWith('/auth/')) {
    if (c.req.method !== 'GET' && c.req.header('Origin') !== URL.parse(c.req.url)?.origin) throw new HTTPException(403)
    if (path.startsWith('/admin/')) await admin(c)
  } else if (path === '/api') await client(c)
  else if (path.startsWith('/anynab/releases') || (path === '/anynab/manifest' && c.req.header('Authorization')))
    await client(c, false)
  await next()
})
const limit = bodyLimit({ maxSize: 256 * 1024 })
app.use('*', (c, next) => (c.req.path === '/cookiecloud/update' ? next() : limit(c, next)))
app.get('/health', (c) => c.json({ ok: true }))
app.route('/auth', auth)
app.get('/admin/me', (c) => c.json({ name: c.get('name'), endpoint: new URL('/api', c.req.url).href }))
app.get('/admin/keys', async (c) =>
  c.json({
    keys: (
      await c.env.DB.prepare(
        `SELECT id,protocols,strftime('%Y-%m-%dT%H:%M:%fZ',created_at/1000.0,'unixepoch') AS createdAt FROM client_keys WHERE deleted_at IS NULL ORDER BY created_at DESC`,
      ).all<{ id: string; protocols: string; createdAt: string }>()
    ).results.map((row) => ({ ...row, protocols: row.protocols.split(',') })),
  }),
)
app.post('/admin/keys', async (c) => {
  const body = await c.req.text()
  let raw: unknown
  try {
    raw = body ? JSON.parse(body) : {}
  } catch {
    throw new HTTPException(400)
  }
  const input = z
    .object({ protocols: z.array(z.enum(protocols)).min(1).max(3).default(['torrent', 'http']) })
    .strict()
    .parse(raw)
  const enabled = protocols.filter((p) => input.protocols.includes(p)).join(',')
  const key = random()
  await c.env.DB.prepare('INSERT INTO client_keys(id,digest,created_at,updated_at,protocols) VALUES(?,?,?,?,?)')
    .bind(key.slice(0, 10), await digest(key), Date.now(), Date.now(), enabled)
    .run()
  return c.json({ key })
})
app.delete('/admin/keys/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM client_keys WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})
app.get('/admin/exits', async (c) =>
  c.json({
    exits: exits(c),
    sources: (await rows(c)).map(({ id, exit_name: exit, platform }) => ({
      id,
      name: platformName(platform, localeOf(c)),
      exit,
      allowedExits: lookupSite(platform)?.route ? tunnelExits(c) : undefined,
      directOnly: directOnly(platform) || undefined,
    })),
  }),
)
app.post('/admin/exits/check', async (c) => {
  const { exit } = exitInput.parse(await c.req.json())
  return c.json(await checkExit(c, exit))
})
app.post('/admin/exits/:source', async (c) => {
  const row = await instance(c, c.req.param('source'))
  const { exit } = exitInput.parse(await c.req.json())
  assertTrackerExit(c, row.platform, exit)
  if (!exits(c).includes(exit)) throw new HTTPException(400)
  await setExit(c, row, exit)
  return c.json({ ok: true })
})
app.get('/admin/sources', async (c) => {
  return c.json({
    sources: await Promise.all((await rows(c)).map((row) => view(c, row))),
    directory: [...directory(localeOf(c)), ...nativeDirectory, ...bookDirectory],
    routes: trackerRoutes(c),
    exits: exits(c),
  })
})
app.post('/admin/indexer-tests', async (c) => c.json(await testIndexer(c)))
app.post('/admin/indexers', async (c) => {
  const result = await create(c)
  if ('id' in result) c.header('Location', `/admin/indexers/${result.id}`)
  return c.json(result, 201)
})
app.get('/admin/indexers/:id', async (c) => c.json(await view(c, await instance(c, c.req.param('id')))))
app.put('/admin/indexers/:id', async (c) => c.json(await update(c, c.req.param('id'))))
app.delete('/admin/indexers/:id', async (c) => {
  const now = Date.now()
  await c.env.DB.prepare(
    'UPDATE indexers SET deleted_at=?,updated_at=?,credentials_encrypted=NULL WHERE id=? AND deleted_at IS NULL',
  )
    .bind(now, now, c.req.param('id'))
    .run()
  return c.body(null, 204)
})
app.post('/admin/tracks', resolve)
app.get('/admin/search', async (c) => c.json(await find(c)))
app.delete('/admin/sources/:id', async (c) => {
  const saved = await c.env.DB.prepare(
    'UPDATE indexers SET credentials_encrypted=NULL,generation=?,revision=?,updated_at=? WHERE id=? AND deleted_at IS NULL RETURNING id',
  )
    .bind(random(), random(), Date.now(), c.req.param('id'))
    .first()
  if (!saved) throw new HTTPException(404)
  return c.json({ ok: true })
})
app.post('/admin/sources/:id/import', async (c) => {
  const row = await instance(c, c.req.param('id'))
  const { account } = await c.req.json()
  return c.json({
    account: await withExit(c, row.exit_name, () => connect(c, row.id, row.platform, account), row.revision),
  })
})
app.get('/admin/cookie-syncs', async (c) => c.json(await listSyncs(c)))
app.post('/admin/cookie-syncs', async (c) => {
  const result = await createSync(c)
  c.header('Location', `/admin/cookie-syncs/${result.id}`)
  return c.json(result, 201)
})
app.delete('/admin/cookie-syncs/:id', async (c) => {
  await removeSync(c, c.req.param('id'))
  return c.body(null, 204)
})
app.route('/cookiecloud', cookieCloud)
app.get('/api', index)
app.route('/anynab', anynab)
app.get('/dl/:token', download)
app.post('/dl/:token', async (c) => {
  if (c.req.header('Origin') !== URL.parse(c.req.url)?.origin) throw new HTTPException(403)
  await admin(c)
  return download(c)
})
export default app
