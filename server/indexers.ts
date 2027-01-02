import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { Locale } from '../shared/locale'
import { trackerKey } from '../shared/tracker'
import { type C, digest, open, random, seal } from './auth'
import { bookAdapter } from './books'
import { directOnly, searchSite, site } from './cardigann'
import { lookupSite, sites } from './cardigann/registry'
import { browserSignIn } from './cardigann/rules'
import { authenticate } from './cardigann/session'
import { music, nameIn } from './definitions'
import { localeOf, Problem } from './i18n'
import { adapters, nativeAccount } from './native'
import { checkExit, exitInput, tunnelExits, withExit } from './network'
import type { ConnectedMusicAccount } from './providers'
import { searchChannel, telegram } from './telegram'
export function assertTrackerExit(c: C, platform: string, exit: string) {
  if (!platform.startsWith('bt:')) return
  const rule = lookupSite(platform)
  if (!rule || (rule.route ? !tunnelExits(c).includes(exit) : directOnly(platform) && exit !== 'direct'))
    throw new HTTPException(400)
}
export class AccountMismatch extends Problem {
  constructor() {
    super(409, 'account_mismatch')
  }
}
export type Connection = { account: unknown; profile: ConnectedMusicAccount }
type Row = {
  channel_checked_at: number | null
  search_failures: number
  retry_at: number
  id: string
  platform: string
  status: 'enabled' | 'disabled'
  exit_name: string
  generation: string
  credentials_encrypted: string | null
  cookie_sync_id: string | null
  revision: string
}
export async function rows(c: C) {
  return (await c.env.DB.prepare('SELECT * FROM indexers WHERE deleted_at IS NULL ORDER BY created_at,id').all<Row>())
    .results
}
export async function instance(c: C, id: string, status: 404 | 410 = 404) {
  const row = await c.env.DB.prepare('SELECT * FROM indexers WHERE id=? AND deleted_at IS NULL').bind(id).first<Row>()
  if (!row || (status === 410 && row.status !== 'enabled')) throw new HTTPException(status)
  return row
}
export async function connection(c: C, row: Row) {
  if (!row.credentials_encrypted) return null
  const saved = await open<Connection>(c, `source:${row.id}`, row.credentials_encrypted)
  if (row.platform.startsWith('bt:')) {
    const rule = lookupSite(row.platform)
    if (
      !rule ||
      (saved.profile.externalAccountId !== row.platform &&
        saved.profile.externalAccountId !== (await digest(rule.base)))
    )
      return null
  }
  return saved
}
export async function trackerConnection(platform: string, input: unknown): Promise<Connection> {
  const rule = site(platform)
  if (!rule.login) throw new HTTPException(400)
  const account = adapters.has(platform) ? nativeAccount(rule, input) : await authenticate(rule, input)
  return {
    account,
    profile: { displayName: 'Signed in', externalAccountId: await digest(rule.base), avatarUrl: null },
  }
}
export function browserSync(platform: string) {
  if (telegram(platform)) return false
  if (!platform.startsWith('bt:')) return !!music(platform).platform.browser
  const rule = lookupSite(platform)
  return !!rule && browserSignIn(rule)
}
export function platformName(platform: string, locale: Locale = 'en') {
  if (telegram(platform)) return 'Telegram @' + platform.slice(9)
  if (!platform.startsWith('bt:')) return nameIn(music(platform).name, locale)
  return lookupSite(platform)?.name ?? platform
}
export function publishedAt(platform: string, locale: Locale) {
  if (telegram(platform)) return { name: '@' + platform.slice(9), url: 'https://t.me/' + platform.slice(9) }
  if (!platform.startsWith('bt:')) {
    const definition = music(platform)
    return { name: nameIn(definition.name, locale), url: definition.homepage }
  }
  const rule = lookupSite(platform)
  return { name: rule?.name ?? platform, url: rule && (rule.vars['.Config.sitelink'] ?? rule.base) }
}
export async function view(c: C, row: Row) {
  const profile = (await connection(c, row))?.profile
  const channel = telegram(row.platform)
  const definition = channel || row.platform.startsWith('bt:') ? undefined : music(row.platform)
  const tracker = definition ? undefined : lookupSite(row.platform)
  const method = tracker?.login?.method
  const synced = browserSync(row.platform)
  const { importable, fields, required, qualities } = definition ?? {
    importable: !!method,
    fields: tracker?.fields ?? [],
    required: !!method,
    qualities: [],
  }
  return {
    id: row.id,
    platform: row.platform,
    name: platformName(row.platform, localeOf(c)),
    exit: row.exit_name,
    enabled: row.status === 'enabled',
    connected: !!profile,
    channelHealth: channel
      ? row.search_failures
        ? 'unreachable'
        : row.channel_checked_at
          ? 'reachable'
          : 'unknown'
      : undefined,
    probe: tracker?.probe,
    auth: method,
    probeOnConnect: tracker?.login && !tracker.login.test ? true : undefined,
    account: tracker ? undefined : profile?.displayName,
    search: row.status === 'enabled' && !!(channel || definition || tracker) && (!method || !!profile),
    browserSync: synced,
    signIn: synced ? (definition?.platform.browser?.signIn ?? tracker?.base) : undefined,
    directMedia: definition?.platform.directMediaHost ? true : undefined,
    sync: row.cookie_sync_id ?? undefined,
    importable: importable && !synced,
    fields,
    required,
    qualities,
  }
}
export const settings = z.object({ enabled: z.boolean() }).strict()
export const probeInput = z.string().trim().min(1).max(160).optional()
const draft = exitInput.extend({
  platform: z.string(),
  account: z.unknown().optional(),
  probe: probeInput,
})
type Tested = { id: string; platform: string; exit: string; credentials: string | null; exp: number }
export function uuid7() {
  const time = Date.now().toString(16).padStart(12, '0')
  const uuid = crypto.randomUUID()
  return `${time.slice(0, 8)}-${time.slice(8)}-7${uuid.slice(15)}`
}
export async function testIndexer(c: C) {
  const input = z.union([z.object({ id: z.string(), probe: probeInput }).strict(), draft]).parse(await c.req.json())
  if ('id' in input) {
    const row = await instance(c, input.id)
    if (telegram(row.platform)) {
      const record = (failed: number) =>
        c.env.DB.prepare(
          'UPDATE indexers SET channel_checked_at=?,search_failures=?,retry_at=0 WHERE id=? AND revision=? AND generation=? AND deleted_at IS NULL RETURNING id',
        )
          .bind(Date.now(), failed, row.id, row.revision, row.generation)
          .first()
      try {
        await withExit(c, row.exit_name, () => searchChannel(row.platform), row.revision)
      } catch (error) {
        await record(1)
        throw error
      }
      if (!(await record(0))) throw new HTTPException(410)
      return { id: row.id, exit: row.exit_name }
    }
    if (row.platform.startsWith('bt:')) {
      assertTrackerExit(c, row.platform, row.exit_name)
      return withExit(
        c,
        row.exit_name,
        async () => {
          const location = site(row.platform).route ? {} : await checkExit(c, row.exit_name)
          const term = input.probe ?? bookAdapter(row.platform)?.probe ?? 'Ubuntu'
          if (!(await searchSite(row.platform, term, [], true, (await connection(c, row))?.account)).length)
            throw new HTTPException(502)
          if ((await instance(c, row.id)).revision !== row.revision) throw new HTTPException(410)
          return { id: row.id, exit: row.exit_name, ...location }
        },
        row.revision,
      )
    }
    const definition = music(row.platform)
    return withExit(
      c,
      row.exit_name,
      async () => {
        const location = await checkExit(c, row.exit_name)
        const saved = await connection(c, row)
        if (saved) {
          const profile = await definition.platform.open(saved.account).account()
          if (!profile || profile.externalAccountId !== saved.profile.externalAccountId) throw new AccountMismatch()
        }
        if (!(await definition.search(saved?.account ?? null, definition.probe)).length) throw new HTTPException(502)
        const current = await instance(c, row.id)
        if (current.revision !== row.revision) throw new HTTPException(410)
        return { id: row.id, exit: row.exit_name, ...location }
      },
      row.revision,
    )
  }
  const { platform, exit, account, probe } = input
  if (platform.startsWith('telegram:')) throw new HTTPException(400)
  if (browserSync(platform)) throw new HTTPException(400)
  if (platform.startsWith('bt:')) {
    assertTrackerExit(c, platform, exit)
    if (!site(platform).login && account !== undefined) throw new HTTPException(400)
    return withExit(c, exit, async () => {
      const value = site(platform).login ? await trackerConnection(platform, account) : null
      const term = probe ?? bookAdapter(platform)?.probe ?? 'Ubuntu'
      const results = await searchSite(platform, term, [], true, value?.account)
      if (!results.length) throw new HTTPException(502)
      const id = uuid7()
      return {
        token: await seal(c, 'tested', {
          id,
          platform,
          exit,
          credentials: value ? await seal(c, 'source:' + id, value) : null,
          exp: Date.now() + 600000,
        }),
      }
    })
  }
  const definition = music(platform)
  return withExit(c, exit, async () => {
    let value: Connection | null = null
    if (account !== undefined) {
      if (!definition.importable) throw new HTTPException(400)
      if (!account) throw new HTTPException(400)
      const profile = await definition.platform.open(account).account()
      if (!profile) throw new HTTPException(409)
      value = { account, profile }
    }
    const hits = await definition.search(value?.account ?? null, definition.probe)
    if (!hits.length) throw new HTTPException(502)
    const id = uuid7()
    const credentials = value ? await seal(c, `source:${id}`, value) : null
    return { token: await seal(c, 'tested', { id, platform, exit, credentials, exp: Date.now() + 600000 }) }
  })
}
export class TrackerConflict extends Problem {
  constructor() {
    super(409, 'tracker_conflict')
  }
}

const trackerPatterns = new Map<string, Set<string>>()
for (const [platform, rule] of sites()) {
  const key = trackerKey(platform)
  const patterns = trackerPatterns.get(key) ?? new Set<string>()
  patterns.add(`bt:*:*:${rule.id}`)
  trackerPatterns.set(key, patterns)
}
function aliases(platform: string) {
  return JSON.stringify(platform.startsWith('bt:') ? [...(trackerPatterns.get(trackerKey(platform)) ?? [])] : [])
}
const available = `NOT EXISTS (
  SELECT 1 FROM indexers i JOIN json_each(?) patterns ON i.platform GLOB patterns.value
  WHERE i.deleted_at IS NULL AND i.exit_name=?
)`

export async function insertIndexer(
  c: C,
  { id, platform, exit, credentials }: Omit<Tested, 'exp'>,
  sync: string | null = null,
) {
  const singleton = telegram(platform) || (!platform.startsWith('bt:') && !music(platform).importable) ? platform : null
  const now = Date.now()
  return c.env.DB.prepare(
    `INSERT INTO indexers(id,platform,status,exit_name,revision,generation,credentials_encrypted,cookie_sync_id,created_at,updated_at)
     SELECT ?,?,'enabled',?,?,?,?,?,?,?
     WHERE (? IS NULL OR EXISTS(SELECT 1 FROM cookie_syncs WHERE id=? AND deleted_at IS NULL))
       AND (? IS NULL OR NOT EXISTS (SELECT 1 FROM indexers WHERE platform=? AND deleted_at IS NULL))
       AND ${available}
     ON CONFLICT DO NOTHING RETURNING *`,
  )
    .bind(
      id,
      platform,
      exit,
      random(),
      random(),
      credentials,
      sync,
      now,
      now,
      sync,
      sync,
      singleton,
      singleton,
      aliases(platform),
      exit,
    )
    .first<Row>()
}

export async function setExit(c: C, row: Row, exit: string) {
  if (row.exit_name === exit) return
  const updated = await c.env.DB.prepare(
    `UPDATE indexers SET exit_name=?,revision=?,updated_at=? WHERE id=? AND deleted_at IS NULL AND ${available} RETURNING id`,
  )
    .bind(exit, random(), Date.now(), row.id, aliases(row.platform), exit)
    .first()
  if (!updated) throw new TrackerConflict()
}

export async function create(c: C) {
  const input = z
    .union([
      exitInput.extend({
        channels: z
          .array(
            z
              .string()
              .trim()
              .toLowerCase()
              .transform((name) => 'telegram:' + name)
              .refine(telegram),
          )
          .min(1)
          .max(200),
      }),
      z.object({ token: z.string() }).strict(),
    ])
    .parse(await c.req.json())
  if ('channels' in input) {
    const requested = [...new Set(input.channels)].map((platform) => ({
      id: uuid7(),
      platform,
      revision: random(),
      generation: random(),
    }))
    const now = Date.now()
    const result = await withExit(c, input.exit, () =>
      c.env.DB.prepare(
        `INSERT INTO indexers(id,platform,status,exit_name,revision,generation,created_at,updated_at)
       SELECT json_extract(value,'$.id'),json_extract(value,'$.platform'),'enabled',?,
              json_extract(value,'$.revision'),json_extract(value,'$.generation'),?,?
       FROM json_each(?) AS requested
       WHERE NOT EXISTS (SELECT 1 FROM indexers WHERE platform=json_extract(requested.value,'$.platform') AND deleted_at IS NULL)
       RETURNING *`,
      )
        .bind(input.exit, now, now, JSON.stringify(requested))
        .all<Row>(),
    )
    return { added: await Promise.all(result.results.map((row) => view(c, row))) }
  }
  const { token } = input
  const { id, platform, exit, credentials, exp } = await open<Tested>(c, 'tested', token)
  if (exp <= Date.now()) throw new HTTPException(410)
  assertTrackerExit(c, platform, exit)
  const row = await withExit(c, exit, () => insertIndexer(c, { id, platform, exit, credentials }))
  if (!row) throw platform.startsWith('bt:') ? new TrackerConflict() : new HTTPException(409)
  return view(c, row)
}
export async function update(c: C, id: string) {
  const { enabled } = settings.parse(await c.req.json())
  const status = enabled ? 'enabled' : 'disabled'
  const row = await c.env.DB.prepare(
    'UPDATE indexers SET status=?,generation=CASE WHEN status=? THEN generation ELSE ? END,updated_at=? WHERE id=? AND deleted_at IS NULL RETURNING *',
  )
    .bind(status, status, random(), Date.now(), id)
    .first<Row>()
  if (!row) throw new HTTPException(404)
  return view(c, row)
}
