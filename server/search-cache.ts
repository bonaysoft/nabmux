export function searchCache<T>() {
  const results = new Map<string, { until: number; value: T }>()
  return async (source: string, query: string, load: () => Promise<T>) => {
    const now = Date.now()
    for (const [key, entry] of results) if (entry.until <= now) results.delete(key)
    const key = JSON.stringify([source, query])
    const cached = results.get(key)
    if (cached) return cached.value
    // [spec: torznab/reuse]
    const value = await load()
    if (results.size >= 128) results.delete(results.keys().next().value!)
    results.set(key, { until: Date.now() + 15_000, value })
    return value
  }
}
