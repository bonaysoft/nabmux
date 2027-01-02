import type { Context } from '../native/types'
import { readBoundedBody } from '../providers/bounded-body'
import type { BookAdapter } from './types'

const limit = 2_097_152
const retryDelay = 3000

function allowlisted(value: string | undefined, origin: string) {
  const href = value ? URL.parse(value) : undefined
  if (!href || href.protocol !== 'https:' || href.origin !== origin || href.port || href.username || href.password)
    throw new Error('Invalid book source destination')
  return href.href
}

export function bookContext(adapter: BookAdapter, q = '', cat: number[] = []): Context {
  const base = URL.parse(adapter.base)
  if (!base || base.protocol !== 'https:') throw new Error('Invalid book source base')
  const origin = base.origin
  return {
    q,
    cat,
    base: adapter.base,
    credentials: {},
    async request(path, options = {}) {
      const url = allowlisted(URL.parse(path, adapter.base)?.href, origin)
      const headers = new Headers(adapter.headers)
      for (const [key, value] of Object.entries(options.headers ?? {})) headers.set(key, value)
      const method = options.method ?? (options.body !== undefined ? 'POST' : 'GET')
      const send = () =>
        fetch(url, {
          method,
          headers,
          body: options.body,
          signal: AbortSignal.timeout(15000),
          redirect: options.follow === false ? 'manual' : 'follow',
          credentials: 'omit',
        })
      let response = await send()
      if (response.status === 429 || response.status === 503) {
        await response.body?.cancel()
        await new Promise((resolve) => setTimeout(resolve, response.status === 429 ? retryDelay : 800))
        response = await send()
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`Book source answered ${response.status}`)
      }
      const bytes = await readBoundedBody(response, limit)
      return {
        url,
        bytes,
        text: new TextDecoder().decode(bytes),
        headers: response.headers,
        status: response.status,
      }
    },
  }
}
