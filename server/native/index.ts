import { categoriesOf } from '../../shared/catalog'
import { bookAdapters } from '../books'
import { browserSignIn, type Rule } from '../cardigann/rules'
import { addCookies, credentialSchema } from '../cardigann/session'
import { type Cookies, decode, request } from '../cardigann/transport'
import { apiSites } from './api'
import { families } from './families'
import { privateSites } from './private'
import { publicSites } from './public'
import type { Adapter, Context } from './types'

export const adapters = new Map<string, Adapter>()
export const nativeRules = new Map<string, Rule>()
for (const adapter of [...families, ...apiSites, ...privateSites, ...publicSites]) {
  const { id, base, name, fields, access, categories, encoding, probe } = adapter
  const key = 'bt:NabMux:1:' + id
  if (adapters.has(key) || (access === 'public') !== !fields.length) throw Error('Invalid tracker definition: ' + id)
  adapters.set(key, adapter)
  nativeRules.set(key, {
    id,
    base,
    name,
    fields,
    probe:
      probe ??
      (categories.includes(5070)
        ? 'One Piece'
        : categories.some((c) => c >= 2000 && c < 3000)
          ? 'Matrix'
          : categories.some((c) => c >= 5000 && c < 6000)
            ? 'House'
            : categories.some((c) => c >= 3000 && c < 4000)
              ? 'Beatles'
              : 'Linux'),
    encoding: encoding ?? 'utf-8',
    categories: categories.map((code) => ({ code, id: String(code), cat: String(code) })),
    login: fields.length ? { method: fields.includes('cookie') ? 'cookie' : 'get', inputs: {}, error: [] } : undefined,
    privateHash: true,
    route: undefined,
    action: undefined,
    mirrors: undefined,
    vars: {},
    requestDelay: undefined,
    download: undefined,
    search: { paths: [], keywordsfilters: [], inputs: {}, rows: { selector: '' }, fields: {} },
  })
}
for (const adapter of bookAdapters) {
  const key = 'bt:Book:1:' + adapter.id
  if (nativeRules.has(key)) throw Error('Duplicate book adapter: ' + adapter.id)
  nativeRules.set(key, {
    id: adapter.id,
    base: adapter.base,
    name: adapter.name,
    fields: [],
    probe: adapter.probe,
    encoding: 'utf-8',
    categories: [{ code: 7020, id: '7020', cat: 'Books' }],
    login: undefined,
    privateHash: true,
    route: undefined,
    action: undefined,
    mirrors: undefined,
    vars: { '.Config.sitelink': adapter.homepage },
    requestDelay: undefined,
    download: undefined,
    search: {
      paths: [],
      keywordsfilters: [],
      inputs: {},
      rows: { selector: '' },
      fields: {},
      headers: adapter.headers
        ? Object.fromEntries(Object.entries(adapter.headers).map(([key, value]) => [key, [value]]))
        : undefined,
    },
  })
}
export const nativeDirectory = [...nativeRules]
  .filter(([id]) => adapters.has(id))
  .map(([id, r]) => ({
    id,
    name: r.name,
    type: 'site',
    access: adapters.get(id)!.access,
    home: adapters.get(id)!.base,
    categories: categoriesOf(adapters.get(id)!.categories),
    fields: r.fields,
    auth: r.login?.method,
    required: !!r.login,
    probe: r.probe,
    qualities: [],
    importable: false,
    browserSync: browserSignIn(r),
    signIn: browserSignIn(r) ? r.base : undefined,
  }))
export const bookDirectory = bookAdapters.map((adapter) => ({
  id: 'bt:Book:1:' + adapter.id,
  name: adapter.name,
  type: 'site',
  access: 'public',
  home: adapter.base,
  categories: categoriesOf([7020]),
  fields: [],
  auth: undefined,
  required: false,
  probe: adapter.probe,
  qualities: [],
  importable: false,
  browserSync: false,
  signIn: undefined,
}))
export function nativeAccount(rule: Rule, input: unknown) {
  return Object.fromEntries(Object.entries(credentialSchema(rule.fields).parse(input)).map(([k, v]) => [k, v ?? '']))
}
export function destination(adapter: Pick<Adapter, 'base' | 'hosts'>, value?: string) {
  if (!value) return
  const url = URL.parse(value, adapter.base)
  if (!url || url.port || url.username || url.password || url.protocol !== 'https:' || url.href.length > 4096) return
  if (url.origin === URL.parse(adapter.base)?.origin || adapter.hosts?.includes(url.hostname)) return url.href
}
export function context(
  adapter: Pick<Adapter, 'base' | 'hosts'>,
  rule: Rule,
  account: unknown,
  q = '',
  cat: number[] = [],
): Context & { secrets: Set<string> } {
  const credentials = rule.login ? nativeAccount(rule, account) : {}
  const jars = new Map<string, Cookies>()
  const jar: Cookies = new Map()
  if (credentials.cookie) addCookies(jar, credentials.cookie)
  const baseOrigin = URL.parse(rule.base)?.origin ?? ''
  jars.set(baseOrigin, jar)
  const secrets = new Set([...Object.values(credentials), ...jar.values()])
  return {
    secrets,
    base: rule.base,
    q,
    cat,
    credentials,
    async request(path, options = {}) {
      const href = destination(adapter, path)
      if (!href) throw Error('Invalid tracker destination')
      const origin = URL.parse(href)?.origin ?? ''
      const scoped = origin === baseOrigin ? rule : { ...rule, base: origin + '/' }
      if (!jars.has(origin)) jars.set(origin, new Map())
      const body = options.body ?? (options.method === 'POST' ? '' : undefined)
      for (const [key, value] of Object.entries(options.headers ?? {})) {
        if (/authorization|api-key|cookie/i.test(key)) {
          secrets.add(value)
          secrets.add(value.replace(/^(?:Basic|Bearer|Token) /i, ''))
        }
      }
      const page = await request(
        scoped,
        href,
        body,
        options.download,
        rule.login ? jars.get(origin) : undefined,
        undefined,
        false,
        options.follow,
        options.headers,
      )
      for (const value of jars.get(origin)!.values()) secrets.add(value)
      return { ...page, text: options.download ? '' : decode(rule, page.bytes) }
    },
  }
}
