import { bookAdapter, bookRelease, resolveBookDeliveries } from '../books'
import { bookContext } from '../books/context'
import type { BookMeta, TorrentSelection } from '../books/types'
import { adapters, context, destination } from '../native'
import { type Approval, performAction } from './actions'
import { site, sites } from './registry'

export { directOnly, site } from './registry'

import { digest } from '../auth'
import type { SignedIn } from '../cookies'
import { extract, filter, type Reader, readers } from './fields'
import { browserSignIn, type Rule, render, type Vars } from './rules'
import { session } from './session'
import { validateTorrent } from './torrent'
import { decode, encode, magnet, request, target } from './transport'

function preference(id: string) {
  const [, source, version, site] = id.split(':')
  return [site, source, -Number(version)] as const
}
let signInSites: [string, Rule][] | undefined
export function browserSites() {
  if (signInSites) return signInSites
  const hosts = new Set<string>()
  signInSites = []
  const ordered = sites()
    .filter(([, rule]) => browserSignIn(rule))
    .sort(([a], [b]) => {
      const [x, y] = [preference(a), preference(b)]
      return x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : x[2] - y[2]
    })
  for (const [id, rule] of ordered) {
    const host = URL.parse(rule.base)?.hostname
    if (!host || hosts.has(host)) continue
    hosts.add(host)
    signInSites.push([id, rule])
  }
  return signInSites
}
const cookieName = /^[\w.-]+$/
const cookieValue = /^[!-:<-~]+$/
export function browserCookie(rule: Rule, read: SignedIn) {
  const host = URL.parse(rule.base)?.hostname
  if (!host) return null
  const pairs = Object.entries(read(host)).filter(([name, value]) => cookieName.test(name) && cookieValue.test(value))
  const header = pairs.map(([name, value]) => `${name}=${value}`).join('; ')
  return pairs.length && pairs.length <= 64 && header.length <= 8192 ? header : null
}
export function accepts(categories: number[], id: number) {
  return !categories.length || categories.includes(id) || categories.includes(Math.floor(id / 1000) * 1000)
}
export const groups = ['Console', 'Movies', 'Audio', 'PC', 'TV', 'XXX', 'Books', 'Other']
function count(text?: string) {
  const v = text?.replaceAll(',', '')
  if (v && /^\d+$/.test(v) && Number.isSafeInteger(+v)) return +v
}
function factor(value?: string) {
  if (value && /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(+value)) return +value
}
function size(text?: string) {
  const match = /^([\d,.]+)\s*([kmgtp]?)i?b?\b/i.exec(text ?? '')
  if (!match) return
  const value = Math.round(Number(match[1].replaceAll(',', '')) * 1024 ** ' kmgtp'.indexOf(match[2].toLowerCase()))
  if (value > 0 && Number.isSafeInteger(value)) return value
}
function date(text?: string) {
  if (!text || text === 'now') return
  const time = /^\d{10}$/.test(text) ? Number(text) * 1000 : /^\d{13}$/.test(text) ? Number(text) : Date.parse(text)
  if (Number.isFinite(time) && time > 0) return new Date(time).toISOString()
}
function hash(value: string) {
  return magnet('magnet:?xt=urn:btih:' + value)
}
function release(rule: Rule, read: Reader, context: Vars, url: string, cat: number[]) {
  const vars = { ...context }
  const row: Vars = {}
  for (const [key, f] of Object.entries(rule.search.fields)) {
    if (['seeders', 'leechers', 'size', 'date'].includes(key) && f.text && !f.text.includes('{{')) continue
    try {
      row[key] = vars['.Result.' + key] = extract(f, read, vars)
    } catch {
      row[key] = ''
    }
  }
  if (!row.title || row.title.length > 512) return
  const details = row.details === '/' || row.details === rule.base ? undefined : target(rule, row.details, url)
  const download = target(rule, row.download, url)
  const uri = magnet(row.magnet) || magnet(row.download) || hash(row.infohash)
  if (!download && !uri) return
  const category = rule.categories
    .filter((m) => row.category === m.id || (!!row.categorydesc && row.categorydesc === m.desc))
    .map((m) => m.code)
    .filter(Boolean)
  if (cat.length && !category.some((id) => accepts(cat, id))) return
  return {
    id: uri ?? download!,
    title: row.title,
    details,
    download,
    magnet: uri,
    category: [...new Set(category)],
    published: date(row.date || read.date),
    downloadVolumeFactor: factor(row.downloadvolumefactor),
    uploadVolumeFactor: factor(row.uploadvolumefactor),
    grabs: count(row.grabs),
    minimumRatio: factor(row.minimumratio),
    minimumSeedTime: count(row.minimumseedtime),
    size: size(row.size),
    seeders: count(row.seeders),
    leechers: count(row.leechers),
  }
}
export type Release = NonNullable<ReturnType<typeof release>> & {
  privateMagnet?: string
  book?: BookMeta
  selection?: TorrentSelection
  http?: { url: string; fileName?: string; contentType?: string }
}
async function protect(rule: Rule, hit: Release, values: string[]) {
  if (rule.login) {
    if (!hit.download && rule.privateHash && hit.magnet) hit.privateMagnet = hit.magnet.split('&')[0]
    const resource = hit.download ?? hit.privateMagnet
    if (!resource) return false
    const secrets = [...values]
    for (const value of [hit.download, hit.details]) {
      if (!value) continue
      const url = URL.parse(value)
      if (!url) continue
      for (const [key, part] of url.searchParams)
        if (/key|auth|pass|token|secret|session|cookie/i.test(key)) secrets.push(part)
      secrets.push(...url.pathname.split('/').filter((v) => v.length >= 24))
    }
    if (secrets.some((v) => v.length >= 4 && (hit.title.includes(v) || hit.title.includes(encodeURIComponent(v)))))
      return false
    hit.id = await digest(resource)
    hit.details = undefined
    hit.magnet = undefined
  }
  return true
}
export async function searchSite(
  platform: string,
  q: string,
  cat: number[] = [],
  probe = false,
  account?: unknown,
  query: Vars = {},
) {
  const rule = site(platform)
  const book = bookAdapter(platform)
  if (book) {
    if (!accepts(cat, 7020)) return []
    const ctx = bookContext(book, q, cat)
    const listed = (await book.search(ctx)).filter((hit) => hit.id && hit.title && hit.title.length <= 512)
    if (probe) return listed.slice(0, 1).map((hit) => bookRelease(hit))
    if (!listed.length) return []
    const deliveries = await resolveBookDeliveries(platform, book, ctx, listed)
    const releases: Release[] = []
    listed.forEach((hit, i) => {
      for (const delivery of deliveries[i] ?? []) releases.push(bookRelease(hit, delivery))
    })
    return releases.slice(0, 300)
  }
  const adapter = adapters.get(platform)
  if (adapter) {
    const ctx = context(adapter, rule, account, q, cat)
    const hits = new Map<string, Release>()
    for (const row of await adapter.search(ctx)) {
      const title = row.title?.trim()
      const download = destination(adapter, row.download)
      const uri = magnet(row.magnet ?? row.download ?? '')
      if (!title || title.length > 512 || (!uri && !download)) continue
      const category = row.category?.length ? row.category : adapter.categories.length === 1 ? adapter.categories : []
      if (cat.length && !category.some((id) => accepts(cat, id))) continue
      const hit: Release = {
        id: uri ?? download!,
        title,
        category,
        download,
        magnet: uri,
        details: destination(adapter, row.details),
        published: date(row.published),
        size: count(String(row.size)),
        seeders: count(String(row.seeders)),
        leechers: count(String(row.leechers)),
        grabs: count(String(row.grabs)),
        downloadVolumeFactor: factor(String(row.downloadVolumeFactor)),
        uploadVolumeFactor: factor(String(row.uploadVolumeFactor)),
        minimumRatio: undefined,
        minimumSeedTime: undefined,
      }
      if (!(await protect(rule, hit, [...ctx.secrets]))) continue
      hits.set(hit.id, hit)
      if (probe || hits.size >= 300) break
    }
    return [...hits.values()]
  }
  const jar = await session(rule, account)
  const { search } = rule
  const categories = [...new Set(rule.categories.filter((m) => cat.length && accepts(cat, m.code)).map((m) => m.id))]
  if (cat.length && !categories.length) return []
  const keywords = filter(q, search.keywordsfilters, rule.vars)
  const vars = {
    ...rule.vars,
    ...query,
    ...jar?.vars,
    '.Keywords': keywords,
    '.Query.Keywords': q,
    '.Query.Q': q,
    '.Categories': categories.join(','),
    '.Today.Year': String(new Date().getUTCFullYear()),
  }
  const hits = new Map<string, Release>()
  const visited = new Set<string>()
  const encodeValue = (s: string) => encode(rule, s)
  for (const path of search.paths) {
    if (path.categories && cat.length && !path.categories.some((id) => categories.includes(id))) continue
    const url = target(rule, render(path.path, vars, encodeValue))
    if (!url) throw Error('Invalid search URL')
    const params = Object.entries({ ...search.inputs, ...path.inputs })
      .flatMap(([key, pattern]) => {
        const value = render(pattern, vars)
        if (key === '$raw')
          return [...new URLSearchParams(value)].map(([name, id]) => encodeURIComponent(name) + '=' + encodeValue(id))
        return value || search.allowEmptyInputs ? [encodeURIComponent(key) + '=' + encodeValue(value)] : []
      })
      .join('&')
    const post = render(path.method ?? 'get', vars) === 'post'
    const href = url + (!post && params ? (url.includes('?') ? '&' : '?') + params : '')
    const key = href + ' ' + params
    if (visited.has(key)) continue
    if (visited.size && rule.requestDelay)
      await new Promise((resolve) => setTimeout(resolve, rule.requestDelay! * 1000))
    visited.add(key)
    const page = await request(rule, href, post ? params : undefined, false, jar, vars)
    const body = decode(rule, page.bytes)
    if (path.response?.noResultsMessage && body.includes(path.response.noResultsMessage)) continue
    const rows = readers(
      body,
      search.rows.selector,
      path.response?.type ?? 'html',
      vars,
      search.error?.map((e) => e.selector),
      search.rows.after,
      search.rows.attribute,
      search.rows.multiple,
      search.rows.missingAttributeEqualsNoResults,
      search.rows.dateheaders,
      search.rows.count?.selector,
    )
    for (const read of rows) {
      const hit: Release | undefined = release(rule, read, vars, page.url, cat)
      if (!hit) continue
      if (search.rows.filters?.length) {
        const terms = keywords.toLowerCase().split(/\s+/).filter(Boolean)
        const matched = terms.filter((s) => hit.title.toLowerCase().includes(s)).length
        if (search.rows.filters.some((f) => matched * 100 < terms.length * (f.args ?? 100))) continue
      }
      if (jar && !(await protect(rule, hit, [...jar.values(), ...Object.values(jar.vars ?? {})]))) continue
      hits.set(hit.id, hit)
      if (probe || hits.size >= 300) return [...hits.values()]
    }
  }
  return [...hits.values()]
}
function redirectMagnet(rule: Rule, value: string) {
  const uri = magnet(value)
  if (!uri || rule.action || (rule.login && !rule.privateHash)) return
  return new Response(null, {
    status: 302,
    headers: { Location: rule.login ? uri.split('&')[0] : uri, 'Cache-Control': 'private, no-store' },
  })
}
export async function deliver(platform: string, value: string, account?: unknown, approval?: Approval) {
  const rule = site(platform)
  if (bookAdapter(platform)) {
    const location = magnet(value) ? value : undefined
    const href = URL.parse(value)
    const target = location ?? (href?.protocol === 'https:' && !href.username && !href.password ? href.href : undefined)
    if (!target) throw Error('Invalid book delivery')
    return new Response(null, {
      status: 302,
      headers: { Location: target, 'Cache-Control': 'private, no-store' },
    })
  }
  const adapter = adapters.get(platform)
  if (adapter) {
    const ctx = context(adapter, rule, account)
    const redirect = redirectMagnet(rule, value)
    if (redirect) return redirect
    const href = destination(adapter, value)
    if (!href) throw Error('Invalid tracker download')
    const result = adapter.resolve ? await adapter.resolve(ctx, href) : href
    if (typeof result !== 'string') return torrentResponse(result)
    return redirectMagnet(rule, result) ?? torrentResponse((await ctx.request(result, { download: true })).bytes)
  }
  const jar = await session(rule, account)
  const immediate = redirectMagnet(rule, value)
  if (immediate) return immediate
  const initial = target(rule, value)
  if (!initial) throw Error('Invalid download URL')
  const original = URL.parse(initial)
  if (!original) throw Error('Invalid download URL')
  const vars: Vars = {
    ...rule.vars,
    ...jar?.vars,
    '.DownloadUri.AbsoluteUri': initial,
    '.DownloadUri.AbsolutePath': original.pathname,
    '.DownloadUri.PathAndQuery': original.pathname + original.search,
  }
  for (const [name, v] of original.searchParams) vars['.DownloadUri.Query.' + name] = v
  let url = initial
  const { before, selectors, infohash, method } = rule.download ?? {}
  async function pageAt(href: string) {
    const page = await request(rule, href, undefined, false, jar, vars)
    const [read] = readers(decode(rule, page.bytes), '', 'html', vars)
    return { read, url: page.url }
  }
  if (rule.action) {
    if (!jar) throw Error('Authenticated session required')
    await performAction(rule, jar, vars, approval)
  } else if (before) {
    const path = before.pathselector
      ? extract(before.pathselector, (await pageAt(initial)).read, vars)
      : render(before.path ?? '', vars)
    const next = target(rule, path)
    if (!next || before.method !== 'get') throw Error('Invalid download step')
    const ref = URL.parse(next)
    if (!ref) throw Error('Invalid download step')
    for (const [name, pattern] of Object.entries(before.inputs)) ref.searchParams.set(name, render(pattern, vars))
    url = ref.href
  }
  if (infohash || selectors?.length) {
    const page = await pageAt(url)
    url = infohash ? (hash(extract(infohash.hash, page.read, vars)) ?? '') : ''
    for (const selector of selectors ?? []) {
      const ref = extract(selector, page.read, vars)
      const link = (!jar && magnet(ref)) || target(rule, ref, page.url)
      if (link) {
        url = link
        break
      }
    }
  }
  const resolved = redirectMagnet(rule, url)
  if (resolved) return resolved
  const { bytes } = await request(rule, url, method === 'post' ? '' : undefined, true, jar, vars)
  return torrentResponse(bytes)
}
function torrentResponse(bytes: Uint8Array) {
  validateTorrent(bytes)
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      'Content-Type': 'application/x-bittorrent',
      'Content-Disposition': 'attachment; filename="download.torrent"',
    },
  })
}
