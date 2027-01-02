export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>) {
  const results = new Array<R>(items.length)
  let next = 0
  const size = Math.min(Math.max(limit, 1), items.length)
  const worker = async () => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      results[index] = await fn(items[index], index)
    }
  }
  const workers: Promise<void>[] = []
  for (let i = 0; i < size; i++) workers.push(worker())
  await Promise.all(workers)
  return results
}
