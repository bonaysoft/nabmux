export function sourcesFromTree(tree: { type?: string; path?: string }[]): string[]
export function synchronize(options?: {
  load?: (url: string, options?: unknown) => Promise<string>
  fetchImpl?: typeof fetch
  token?: string
  file?: URL | string
  concurrency?: number
  timeoutMs?: number
}): Promise<{ changed: boolean; revision: string; sources: number; rules: number; rejected: string[] }>
