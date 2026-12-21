import { timingSafeEqual } from 'node:crypto'
import { type Context, Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { base64url, createRemoteJWKSet, jwtVerify } from 'jose'
export type Env = {
  Bindings: {
    DB: D1Database
    MASTER_KEY: string
    ADMIN_PASSWORD?: string
    ADMIN_USERNAME?: string
    OIDC_ISSUER?: string
    OIDC_CLIENT_ID?: string
  }
  Variables: { protocols: string[]; name: string; requestId: string }
}
export type C = Context<Env>
const bytes = new TextEncoder()
export const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
export const digest = async (s: string) =>
  base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.encode(s))))
async function key(c: C) {
  if (!c.env.MASTER_KEY || c.env.MASTER_KEY.length < 32) throw new HTTPException(503)
  return crypto.subtle.importKey(
    'raw',
    await crypto.subtle.digest('SHA-256', bytes.encode(c.env.MASTER_KEY)),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  )
}
export async function seal(c: C, scope: string, data: unknown, stable = false) {
  const plain = bytes.encode(JSON.stringify(data))
  const iv = stable
    ? new Uint8Array(
        await crypto.subtle.sign(
          'HMAC',
          await crypto.subtle.importKey(
            'raw',
            await crypto.subtle.digest('SHA-256', bytes.encode(`nonce:${c.env.MASTER_KEY}`)),
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['sign'],
          ),
          bytes.encode(`${scope}\0${JSON.stringify(data)}`),
        ),
      ).slice(0, 12)
    : crypto.getRandomValues(new Uint8Array(12))
  const body = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: bytes.encode(scope) },
    await key(c),
    plain,
  )
  return `${base64url.encode(iv)}.${base64url.encode(new Uint8Array(body))}`
}
export async function open<T>(c: C, scope: string, value: string): Promise<T> {
  const [iv, body, extra] = value.split('.')
  if (!iv || !body || extra !== undefined) throw new HTTPException(401)
  try {
    const data = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64url.decode(iv) as Uint8Array<ArrayBuffer>, additionalData: bytes.encode(scope) },
      await key(c),
      base64url.decode(body) as Uint8Array<ArrayBuffer>,
    )
    return JSON.parse(new TextDecoder().decode(data))
  } catch {
    throw new HTTPException(401)
  }
}
export async function client(c: C, queryKey = true) {
  const token =
    c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1] || (queryKey ? c.req.query('apikey') : undefined)
  if (!token) throw new HTTPException(401)
  const row = await c.env.DB.prepare('SELECT protocols FROM client_keys WHERE digest=? AND deleted_at IS NULL')
    .bind(await digest(token))
    .first<{ protocols: string }>()
  if (!row) throw new HTTPException(401)
  c.set('protocols', row.protocols.split(','))
}
export const protocols = ['torrent', 'http', 'cloudshare'] as const
export type Protocol = (typeof protocols)[number]
export function allows(c: C, protocol: Protocol) {
  return c.get('protocols')?.includes(protocol) ?? c.req.path.startsWith('/admin/')
}
const cookie = { httpOnly: true, secure: true, path: '/', sameSite: 'Lax' as const }
const session = '__Host-index'
const pending = '__Host-pkce'
function methods({ MASTER_KEY, ADMIN_PASSWORD, ADMIN_USERNAME, OIDC_ISSUER, OIDC_CLIENT_ID }: Env['Bindings']) {
  const ready = Boolean(MASTER_KEY && MASTER_KEY.length >= 32 && ADMIN_USERNAME?.trim())
  return {
    password: ready && Boolean(ADMIN_PASSWORD?.trim()) && ADMIN_PASSWORD !== MASTER_KEY,
    oidc: ready && Boolean(OIDC_ISSUER?.trim() && OIDC_CLIENT_ID?.trim()),
  }
}
const credentials = (username: string, password: string) => digest(JSON.stringify([username, password]))

async function discovery(c: C) {
  const issuer = c.env.OIDC_ISSUER
  const response = await fetch(`${issuer}/.well-known/openid-configuration`, { redirect: 'manual' })
  if (!response.ok) throw new HTTPException(502)
  const meta = await response.json<{
    issuer: string
    authorization_endpoint: string
    token_endpoint: string
    jwks_uri: string
  }>()
  if (meta.issuer !== issuer) throw new HTTPException(502)
  return meta
}
export const auth = new Hono<Env>()
auth.get('/methods', (c) => c.json(methods(c.env)))
auth.post('/login', async (c) => {
  const { ADMIN_USERNAME, ADMIN_PASSWORD } = c.env
  if (!methods(c.env).password || !ADMIN_USERNAME || !ADMIN_PASSWORD) throw new HTTPException(403)
  const input = await c.req.json<{ username?: unknown; password?: unknown }>()
  if (typeof input?.username !== 'string' || typeof input?.password !== 'string') throw new HTTPException(401)
  const expected = await credentials(ADMIN_USERNAME, ADMIN_PASSWORD)
  const actual = await credentials(input.username, input.password)
  if (!timingSafeEqual(bytes.encode(actual), bytes.encode(expected))) throw new HTTPException(401)
  const maxAge = 12 * 3600
  const exp = Math.floor(Date.now() / 1000) + maxAge
  setCookie(c, session, await seal(c, 'admin', { method: 'password', proof: expected, exp }), { ...cookie, maxAge })
  return c.json({ ok: true })
})
auth.get('/login', async (c) => {
  if (!methods(c.env).oidc || !c.env.OIDC_CLIENT_ID) return c.redirect('/')
  const meta = await discovery(c)
  const url = new URL(meta.authorization_endpoint)
  const proof = { nonce: random(), state: random(), verifier: random(), exp: Date.now() + 300000 }
  setCookie(c, pending, await seal(c, 'login', proof), { ...cookie, maxAge: 300 })
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: c.env.OIDC_CLIENT_ID,
    redirect_uri: new URL('/auth/callback', c.req.url).href,
    scope: 'openid profile',
    nonce: proof.nonce,
    state: proof.state,
    code_challenge_method: 'S256',
    code_challenge: await digest(proof.verifier),
  }).toString()
  if (c.req.query('prompt') === 'select_account') url.searchParams.set('prompt', 'select_account')
  return c.redirect(url.href)
})
auth.get('/callback', async (c) => {
  if (!methods(c.env).oidc || !c.env.OIDC_CLIENT_ID) throw new HTTPException(403)
  const proof = await open<{ nonce: string; state: string; verifier: string; exp: number }>(
    c,
    'login',
    getCookie(c, pending) ?? '',
  )
  deleteCookie(c, pending, cookie)
  const code = c.req.query('code')
  if (proof.exp < Date.now() || proof.state !== c.req.query('state') || !code) throw new HTTPException(401)
  const meta = await discovery(c)
  const r = await fetch(meta.token_endpoint, {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: c.env.OIDC_CLIENT_ID,
      redirect_uri: new URL('/auth/callback', c.req.url).href,
      code_verifier: proof.verifier,
    }),
  })
  if (!r.ok) throw new HTTPException(401)
  const { id_token } = await r.json<{ id_token: string }>()
  const { payload } = await jwtVerify(id_token, createRemoteJWKSet(new URL(meta.jwks_uri)), {
    issuer: meta.issuer,
    audience: c.env.OIDC_CLIENT_ID,
    requiredClaims: ['sub', 'exp'],
  })
  if (payload.nonce !== proof.nonce) throw new HTTPException(401)
  if (payload.sub !== c.env.ADMIN_USERNAME) return c.redirect('/?denied')
  setCookie(
    c,
    session,
    await seal(c, 'admin', {
      method: 'oidc',
      sub: payload.sub,
      issuer: meta.issuer,
      client: c.env.OIDC_CLIENT_ID,
      exp: payload.exp,
    }),
    { ...cookie, maxAge: Math.max(0, Number(payload.exp) - Math.floor(Date.now() / 1000)) },
  )
  return c.redirect('/')
})
auth.post('/logout', (c) => {
  deleteCookie(c, session, cookie)
  return c.json({ ok: true })
})
export async function admin(c: C) {
  const { ADMIN_USERNAME, ADMIN_PASSWORD, OIDC_ISSUER, OIDC_CLIENT_ID } = c.env
  const allowed = methods(c.env)
  if (!ADMIN_USERNAME || (!allowed.password && !allowed.oidc)) throw new HTTPException(401)
  type Session = { exp: number } & (
    | { method: 'password'; proof: string }
    | { method: 'oidc'; sub: string; issuer: string; client: string }
  )
  const user = await open<Session>(c, 'admin', getCookie(c, session) ?? '')
  if (!(user.exp * 1000 > Date.now())) throw new HTTPException(401)
  const valid =
    user.method === 'password'
      ? allowed.password && ADMIN_PASSWORD && user.proof === (await credentials(ADMIN_USERNAME, ADMIN_PASSWORD))
      : user.method === 'oidc' &&
        allowed.oidc &&
        user.sub === ADMIN_USERNAME &&
        user.issuer === OIDC_ISSUER &&
        user.client === OIDC_CLIENT_ID
  if (!valid) throw new HTTPException(401)
  c.set('name', ADMIN_USERNAME)
}
