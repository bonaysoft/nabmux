import type { BookDelivery } from './types'

type Entry = { until: number; value: unknown }
const memory = new Map<string, Entry>()
const limit = 512
const deliveryTtl = 600
const readTtl = 60

function remember(key: string, value: unknown, ttlSeconds: number) {
  if (memory.size >= limit && !memory.has(key)) memory.delete(memory.keys().next().value!)
  memory.set(key, { until: Date.now() + ttlSeconds * 1000, value })
}

function storage(): Cache | undefined {
  return (globalThis as { caches?: { default?: Cache } }).caches?.default
}

function request(key: string) {
  return new Request(`https://cache.nabmux.internal/${encodeURIComponent(key)}`)
}

export async function cacheGet<T>(key: string): Promise<T | undefined> {
  const entry = memory.get(key)
  if (entry) {
    if (entry.until > Date.now()) return entry.value as T
    memory.delete(key)
  }
  const cache = storage()
  if (!cache) return undefined
  try {
    const hit = await cache.match(request(key))
    if (!hit) return undefined
    const value = (await hit.json()) as T
    remember(key, value, readTtl)
    return value
  } catch {
    return undefined
  }
}

export async function cacheSet<T>(key: string, ttlSeconds: number, value: T) {
  remember(key, value, ttlSeconds)
  const cache = storage()
  if (!cache) return
  try {
    await cache.put(
      request(key),
      new Response(JSON.stringify(value), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${ttlSeconds}` },
      }),
    )
  } catch {
    return
  }
}

export async function cachedJson<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const hit = await cacheGet<T>(key)
  if (hit !== undefined) return hit
  const value = await load()
  await cacheSet(key, ttlSeconds, value)
  return value
}

export async function cachedDeliveries(platform: string, id: string) {
  return cacheGet<BookDelivery[]>(`delivery:${platform}:${id}`)
}

export async function storeDeliveries(platform: string, id: string, value: BookDelivery[]) {
  await cacheSet(`delivery:${platform}:${id}`, deliveryTtl, value)
}

export function resetBookCaches() {
  memory.clear()
}
