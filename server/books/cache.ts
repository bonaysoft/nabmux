import type { BookDelivery } from './types'

const deliveries = new Map<string, { until: number; value: BookDelivery[] }>()
const documents = new Map<string, { until: number; value: unknown }>()
const deliveryTtl = 600_000
const documentTtl = 1_800_000
const limit = 512

export function cachedDeliveries(platform: string, id: string) {
  const entry = deliveries.get(`${platform}|${id}`)
  if (!entry) return undefined
  if (entry.until <= Date.now()) {
    deliveries.delete(`${platform}|${id}`)
    return undefined
  }
  return entry.value
}

export function storeDeliveries(platform: string, id: string, value: BookDelivery[]) {
  if (deliveries.size >= limit) deliveries.delete(deliveries.keys().next().value!)
  deliveries.set(`${platform}|${id}`, { until: Date.now() + deliveryTtl, value })
}

export async function cachedDocument<T>(key: string, load: () => Promise<T>): Promise<T> {
  const entry = documents.get(key)
  if (entry && entry.until > Date.now()) return entry.value as T
  const value = await load()
  if (documents.size >= limit) documents.delete(documents.keys().next().value!)
  documents.set(key, { until: Date.now() + documentTtl, value })
  return value
}

export function resetBookCaches() {
  deliveries.clear()
  documents.clear()
}
