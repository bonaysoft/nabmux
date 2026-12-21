import { load } from 'cheerio'
import { HTTPException } from 'hono/http-exception'
import { magnet } from './cardigann/transport'
import { privateTrackerFetch } from './network'
import type { ShareDetails } from './share-details'

export function telegram(platform: string) {
  return /^telegram:[a-z][a-z0-9_]{4,31}$/.test(platform)
}

const hosts = new Map([
  ['pan.quark.cn', 'quark'],
  ['drive.uc.cn', 'uc'],
  ['pan.xunlei.com', 'xunlei'],
  ['mypikpak.com', 'pikpak'],
  ['guangyapan.com', 'guangya'],
  ['cloud.189.cn', 'tianyi'],
  ['yun.139.com', 'mobile'],
  ['caiyun.139.com', 'mobile'],
  ['caiyun.feixin.10086.cn', 'mobile'],
  ['115.com', '115'],
  ['115cdn.com', '115'],
  ['anxia.com', '115'],
  ['alipan.com', 'aliyundrive'],
  ['aliyundrive.com', 'aliyundrive'],
  ['pan.baidu.com', 'baidu'],
  ['123pan.com', '123pan'],
  ['123pan.cn', '123pan'],
  ['123684.com', '123pan'],
  ['123865.com', '123pan'],
  ['123912.com', '123pan'],
])
type Resource = { id: string; url: string } & (
  | (ShareDetails & { delivery: 'cloudshare'; provider: string; passcode?: string; verifiedAt?: string })
  | { delivery: 'magnet' }
)
export type TelegramResult = Resource & { title: string; published?: string; category: number[]; details?: string }
function resource(raw: string, context: string): Resource | undefined {
  const uri = magnet(raw)
  if (uri) return { delivery: 'magnet', id: uri.split('&')[0].toLowerCase(), url: uri }
  const url = URL.parse(raw)
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return
  const host = url.hostname.replace(/^www\./, '')
  const provider = hosts.get(host)
  if (!provider) return
  let code: string | undefined
  let embedded: string | undefined
  let canonical: string
  if (provider === 'mobile') {
    const path = url.pathname + url.hash
    embedded = new URLSearchParams(url.hash.split('?')[1]).get('pwd') ?? undefined
    if (host === 'yun.139.com') code = /^\/shareweb\/?#\/w\/i\/(\w+)\/?(?:\?.*)?$/.exec(path)?.[1]
    else if (host === 'caiyun.139.com')
      code = url.pathname === '/m/i' ? url.search.slice(1).split('&')[0] : /^\/w\/i\/(\w+)\/?$/.exec(url.pathname)?.[1]
    else code = /^\/(\w+)\/?$/.exec(url.pathname)?.[1]
    canonical = 'https://yun.139.com/shareweb/#/w/i/' + code
  } else if (provider === 'tianyi') {
    let path: string
    try {
      path = decodeURIComponent(url.pathname === '/' ? url.hash.slice(1) : url.pathname)
    } catch {
      return
    }
    const match = /^\/t\/(\w+)\/?(?:[（(]访问码[:：](\w+)[）)])?$/.exec(path)
    code = path === '/web/share' ? (url.searchParams.get('code') ?? undefined) : match?.[1]
    embedded = match?.[2]
    canonical = 'https://cloud.189.cn/t/' + code
  } else if (provider === 'pikpak') {
    code = /^\/s\/([\w-]+)(?:\/[\w-]+)?\/?$/.exec(url.pathname)?.[1]
    canonical = 'https://mypikpak.com/s/' + code
  } else {
    code = /^\/s\/([\w-]+)\/?$/.exec(url.pathname)?.[1]
    canonical = 'https://' + (provider === '123pan' ? 'www.123865.com' : url.hostname) + url.pathname
  }
  if (!code || !/^[\w-]{3,128}$/.test(code)) return
  const passcode = [
    embedded,
    url.searchParams.get('accessCode'),
    url.searchParams.get('shareCode'),
    url.searchParams.get('pass_code'),
    url.searchParams.get('pwd'),
    url.searchParams.get('password'),
    url.searchParams.get('receive_code'),
    url.hash.slice(1),
    /^提取码[:：]([a-z0-9]{3,12})$/i.exec([...url.searchParams.keys()][0] ?? '')?.[1],
    /(?:提取码|访问码|密码|接收码|口令)\s*[:：]?\s*([a-z0-9]{3,12})\b/i.exec(context)?.[1],
  ].find((v) => v && /^[a-z0-9]{3,12}$/i.test(v))
  return {
    delivery: 'cloudshare',
    id: provider + ':' + code,
    provider,
    url: canonical,
    passcode: passcode ?? undefined,
  }
}

const words = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
const YEAR = /(?<![0-9])(?:19|20)\d{2}(?![0-9])/g
export function splitYear(q: string) {
  const text = q.normalize('NFKC').trim()
  const match = /^(.*?)[\s([{]*((?:19|20)\d{2})[\s)\]}]*$/.exec(text)
  return match && words(match[1]) ? { title: match[1].trim(), year: match[2] } : { title: text, year: undefined }
}
function markers(title: string) {
  const digits = '零一二三四五六七八九十'
  return title
    .replace(
      /第(\d{1,3}|[一二三四五六七八九十])季(?:\s*第?(\d{1,4})集)?/g,
      (_, season, episode) =>
        ' S' +
        String(Number(season) || digits.indexOf(season)).padStart(2, '0') +
        (episode ? 'E' + episode.padStart(2, '0') : '') +
        ' ',
    )
    .trim()
}
export function parseChannel(html: string, q?: string) {
  const $ = load(html)
  const messages = $('.tgme_widget_message_text')
  if (!messages.length && !$('.tgme_channel_history').length) throw new HTTPException(502)
  const items: TelegramResult[] = []
  const { title: wantedTitle, year } = splitYear(q ?? '')
  const query = words(wantedTitle)
  if (q !== undefined && !query) return items
  messages.each((_, node) => {
    const message = $(node)
    const date = message.closest('.tgme_widget_message_wrap, .tgme_widget_message').find('time').attr('datetime')
    // [spec: telegram/source-page]
    const post = message.closest('.tgme_widget_message').attr('data-post')
    const details = post && /^[a-z][a-z0-9_]{4,31}\/\d{1,12}$/i.test(post) ? 'https://t.me/' + post : undefined
    const published = date && Number.isFinite(Date.parse(date)) ? new Date(date).toUTCString() : undefined
    message.find('br').replaceWith('\n')
    message.find('a').each((_, a) => {
      const link = $(a).attr('href')
      if (link && /^(https?:|magnet:)/i.test(link)) $(a).replaceWith($('<span>').text(' ' + link + ' '))
    })
    const body = message.text()
    const lines = body
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const heading = (line: string) =>
      line
        .split(/(?:https?:\/\/|magnet:\?|提取码|访问码|密码[:：])/i)[0]
        .replace(/^(?:名称|片名|标题)\s*[:：]\s*/, '')
        .trim()
        .slice(0, 350)
    const title = heading(lines.find((line) => !/^📅|^\d{1,2}月\d{1,2}日$|^(?:https?:\/\/|magnet:)/i.test(line)) ?? '')
    const entries = lines
      .map((line, index) => {
        const links = [...line.matchAll(/(?:https?:\/\/|magnet:\?)[^\s<>"，。；【】（）]+/gi)]
        return { line, links, index }
      })
      .filter((entry) => entry.links.length)
    const preceding = entries.map(({ index }) => lines[index - 1] ?? '')
    const digest =
      entries.length > 1 &&
      entries.every(({ line }) => /^(?:链接\s*[:：]\s*)?https?:/i.test(line)) &&
      preceding.every((line) => heading(line) && !/https?:|magnet:|提取码|访问码|描述[:：]/i.test(line))
    const inline = entries.filter(({ line }) => words(heading(line)).length >= 5 && !/[:：]$/.test(heading(line)))
    for (const entry of entries) {
      const { line, links, index } = entry
      const label =
        inline.length > 1 && inline.includes(entry) ? heading(line) : digest ? heading(lines[index - 1]) : title
      if (!label || !words(label).includes(query)) continue
      // [spec: telegram/year]
      const years = label.normalize('NFKC').match(YEAR)
      if (year && years && !years.includes(year)) continue
      const name = markers(label)
      const tv = /(?:S\d{1,4}(?:E\d+)?(?![a-z0-9])|\b\d+x\d+\b|剧集|连续剧|全\d+集|\d+季|更新至)/i.test(name)
      for (const [i, match] of links.entries()) {
        const after = line.slice(match.index + match[0].length, links[i + 1]?.index)
        const next = lines[index + 1] ?? ''
        const context = !links[i + 1] && !/https?:|magnet:/i.test(next) ? after + ' ' + next : after
        const link = resource(match[0], context.slice(0, 80))
        if (link) items.push({ ...link, title: name, published, details, category: [tv ? 5000 : 2000] })
      }
    }
  })
  return items
}
export const drives = new Set(hosts.values())
const keywords = new Map([
  ['quark', ['quark']],
  ['xunlei', ['xunlei']],
  ['baidu', ['baidu']],
  ['aliyundrive', ['alipan', 'aliyundrive']],
  ['pikpak', ['mypikpak']],
  ['guangya', ['guangyapan']],
  ['tianyi', ['cloud.189']],
  ['uc', ['drive.uc']],
])
export function channelQueries(q: string, wanted?: string[], plainToo = false, budget = 3) {
  const known = [...new Set(wanted)].filter((id) => drives.has(id))
  if (!known.length || known.length === drives.size) return [q]
  const plain = plainToo || known.some((id) => !keywords.has(id))
  const words = known.flatMap((id) => keywords.get(id) ?? [])
  const queries = (plain ? [q] : []).concat(words.map((word) => q + ' ' + word))
  return queries.length > budget ? [q] : queries
}
async function fetchChannel(platform: string, search: string | undefined, before?: number) {
  const query = search ? '?q=' + encodeURIComponent(search) : before ? '?before=' + before : ''
  const url = 'https://t.me/s/' + platform.slice(9) + query
  const response = await privateTrackerFetch('https://t.me', url, {
    signal: AbortSignal.timeout(8000),
    credentials: 'omit',
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new HTTPException(502)
  }
  return response.text()
}
export async function searchChannel(platform: string, q?: string, wanted?: string[], plainToo = false, budget = 3) {
  if (!telegram(platform)) throw new HTTPException(400)
  const pages = await Promise.allSettled(
    (q ? channelQueries(splitYear(q).title, wanted, plainToo, budget) : [q]).map(async (search) =>
      parseChannel(await fetchChannel(platform, search), q),
    ),
  )
  const items = new Map<string, TelegramResult>()
  for (const page of pages)
    if (page.status === 'fulfilled') for (const item of page.value) if (!items.has(item.id)) items.set(item.id, item)
  const failure = pages.find((page) => page.status === 'rejected')
  if (failure && !items.size && pages.every((page) => page.status === 'rejected')) throw failure.reason
  return [...items.values()]
}
export async function channelPost(platform: string, post: number) {
  if (!telegram(platform) || !post) return []
  return parseChannel(await fetchChannel(platform, undefined, post + 1)).filter((item) =>
    item.details?.endsWith('/' + post),
  )
}
