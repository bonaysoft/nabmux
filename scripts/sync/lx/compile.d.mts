import type { LxRule } from '@shared/lx'

export function parseMetadata(text: string): {
  name: string
  description: string
  version: string
  author: string
  homepage: string
}
export function deriveRule(options: {
  scriptText: string
  platform: string
  quality: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<{ rule?: LxRule; hosts?: string[]; rejected?: string }>
export function compileSource(options: {
  scriptText: string
  id: string
  meta: ReturnType<typeof parseMetadata>
  revision: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<{ rules: LxRule[]; hosts: string[]; rejected: string[] }>
export function validateAudio(
  url: string,
  options: { quality: string; durationMs?: number; headers?: Record<string, string>; fetchImpl?: typeof fetch },
): Promise<{ extension: string; contentType: string; contentLength: number }>
