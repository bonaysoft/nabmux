import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { compileSource, parseMetadata } from './lx/compile.mjs'

process.on('unhandledRejection', () => undefined)

export const REPO = 'pdone/lx-music-source'
export const snapshot = new URL('../../shared/lx-sources.json', import.meta.url)
const ignored = new Set(['archive', 'site', 'design-demos'])

export function sourcesFromTree(tree) {
  const directories = new Set()
  for (const entry of tree) {
    if (entry?.type !== 'blob') continue
    const match = /^([a-z0-9-]+)\/latest\.js$/i.exec(String(entry.path ?? ''))
    if (match && !ignored.has(match[1])) directories.add(match[1])
  }
  return [...directories].sort()
}

async function read(url, { fetchImpl = fetch, token } = {}) {
  const headers = { 'User-Agent': 'nabmux-lx-sync' }
  if (token) headers.Authorization = 'Bearer ' + token
  const response = await fetchImpl(url, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw new Error(url + ' HTTP ' + response.status)
  return response.text()
}

function parseJson(text, label) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('Invalid ' + label + ' JSON')
  }
}

export async function upstream({ load = read, fetchImpl = fetch, token = process.env.GH_TOKEN } = {}) {
  const head = parseJson(await load(`https://api.github.com/repos/${REPO}/commits/main`, { fetchImpl, token }), 'commit')
  const revision = head?.sha
  if (!/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('Invalid upstream revision')
  const tree = parseJson(
    await load(`https://api.github.com/repos/${REPO}/git/trees/${revision}?recursive=1`, { fetchImpl, token }),
    'tree',
  )
  const sources = sourcesFromTree(Array.isArray(tree?.tree) ? tree.tree : [])
  if (!sources.length) throw new Error('No LX sources found upstream')
  return { revision, sources }
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

async function mapLimited(items, limit, fn) {
  const results = []
  let index = 0
  async function worker() {
    while (index < items.length) {
      const current = index++
      results[current] = await fn(items[current])
    }
  }
  const workers = []
  for (let i = 0; i < Math.min(limit, items.length); i++) workers.push(worker())
  await Promise.all(workers)
  return results
}

export async function synchronize({
  load = read,
  fetchImpl = fetch,
  token = process.env.GH_TOKEN,
  file = snapshot,
  previous = readFileSync(file, 'utf8'),
  concurrency = 4,
  timeoutMs = 10000,
} = {}) {
  const { revision, sources } = await upstream({ load, fetchImpl, token })
  const compiled = await mapLimited(sources, concurrency, async (id) => {
    const scriptText = await load(`https://raw.githubusercontent.com/${REPO}/${revision}/${id}/latest.js`, {
      fetchImpl,
      token,
    })
    const meta = parseMetadata(scriptText)
    const result = await compileSource({ scriptText, id, meta, revision, fetchImpl, timeoutMs })
    return { ...result, script: `${id}/latest.js`, sha256: sha256(scriptText) }
  })
  const artifact = {
    source: REPO,
    revision,
    sources: compiled
      .filter((source) => source.rules.length)
      .map(({ id, meta, script, sha256: digest, hosts, rules }) => ({
        id,
        name: meta.name || id,
        version: meta.version,
        author: meta.author,
        homepage: meta.homepage || `https://github.com/${REPO}`,
        script,
        sha256: digest,
        hosts,
        rules,
      })),
  }
  const content = JSON.stringify(artifact, null, 2) + '\n'
  const changed = content !== previous
  if (changed && !artifact.sources.length) throw new Error('No LX source rule was verified; keeping the snapshot')
  if (changed) {
    let before = 0
    try {
      before = JSON.parse(previous).sources?.length ?? 0
    } catch {
      before = 0
    }
    if (before && artifact.sources.length < before / 2)
      throw new Error('The LX source snapshot unexpectedly shrank by over half')
    writeFileSync(file, content)
  }
  const rejected = compiled.filter((source) => !source.rules.length).map((source) => source.id)
  const totalRules = artifact.sources.reduce((sum, source) => sum + source.rules.length, 0)
  return {
    revision,
    changed,
    sources: artifact.sources.length,
    rules: totalRules,
    rejected,
    artifact,
  }
}

if (import.meta.main) {
  const result = await synchronize()
  console.log(
    JSON.stringify({
      revision: result.revision,
      changed: result.changed,
      sources: result.sources,
      rules: result.rules,
      rejected: result.rejected,
    }),
  )
  process.exit(0)
}
