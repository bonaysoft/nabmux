import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { compileSource, deriveRule, parseMetadata, validateAudio } from './lx/compile.mjs'
import { synchronize, sourcesFromTree } from './lx.mjs'

const script = `/*!
 * @name Test Source
 * @version 1.0.0
 * @author Tester
 * @homepage https://example.test/
 */
const { EVENT_NAMES, request, on, send } = globalThis.lx
const http = (url, options) =>
  new Promise((resolve, reject) => request(url, options, (err, resp) => (err ? reject(err) : resolve(resp))))
on(EVENT_NAMES.request, ({ action, source, info }) => {
  if (action !== 'musicUrl') return Promise.reject(new Error('unsupported action'))
  const id = info.musicInfo.songmid || info.musicInfo.id
  const device = 'dev-' + Array.from({ length: 10 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('')
  return http('https://api.test/token?device=' + device, { method: 'GET' })
    .then((response) => {
      const token = response.body.data.token
      return http('https://api.test/url?source=' + source + '&id=' + id + '&quality=' + info.type + '&ts=' + Math.floor(Date.now() / 1000), {
        method: 'GET',
        headers: { 'X-Token': token, 'X-Request-Id': Date.now().toString() },
      })
    })
    .then((response) => response.body.url)
})
send(EVENT_NAMES.inited, {
  sources: {
    wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k'] },
  },
})
`

const sha = 'b'.repeat(40)

function audioResponse(id: string) {
  const bytes = new Uint8Array(16)
  bytes.set([0x49, 0x44, 0x33])
  return new Response(bytes, {
    status: 206,
    headers: {
      'Content-Type': 'audio/mpeg',
      'Content-Range': 'bytes 0-15/9000000',
      'Content-Length': '16',
      'X-Served': id,
    },
  })
}

function fakeFetch(counter = { token: 0 }) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    if (url.hostname === 'api.test' && url.pathname === '/token') {
      counter.token += 1
      return Response.json({ code: 0, data: { token: `tok-${counter.token}` } })
    }
    if (url.hostname === 'api.test' && url.pathname === '/url') {
      if (!headers.get('x-token')?.startsWith('tok-')) return new Response('unauthorized', { status: 401 })
      const id = url.searchParams.get('id') ?? ''
      const quality = url.searchParams.get('quality')
      if (!['186016', '185809'].includes(id) || !['128k', '320k'].includes(quality ?? ''))
        return Response.json({ code: 404, url: null })
      return Response.json({ code: 0, url: `https://cdn.test/audio/${id}.mp3` })
    }
    if (url.hostname === 'cdn.test') {
      if (!headers.get('range')?.startsWith('bytes=0-')) return new Response('range required', { status: 400 })
      return audioResponse(url.pathname)
    }
    throw new Error('unexpected request ' + url.href)
  }
}

test('[spec: lx-music/metadata] read the script header and upstream source directories', () => {
  expect(parseMetadata(script)).toMatchObject({
    name: 'Test Source',
    version: '1.0.0',
    author: 'Tester',
    homepage: 'https://example.test/',
  })
  expect(
    sourcesFromTree([
      { type: 'blob', path: 'xinghai/latest.js' },
      { type: 'blob', path: 'xinghai/1.0.0.js' },
      { type: 'blob', path: 'archive/old/latest.js' },
      { type: 'blob', path: 'site/index.html' },
      { type: 'tree', path: 'huibq' },
      { type: 'blob', path: 'huibq/latest.js' },
    ]),
  ).toEqual(['huibq', 'xinghai'])
})

test('[spec: lx-music/compile] derive and verify a declarative rule from two probes', async () => {
  const fetchImpl = fakeFetch()
  const outcome = await deriveRule({
    scriptText: script,
    platform: 'wy',
    quality: '320k',
    fetchImpl: fetchImpl as unknown as typeof fetch,
  })
  expect(outcome.rejected).toBeUndefined()
  expect(outcome.rule).toMatchObject({
    platform: 'wy',
    quality: '320k',
    audio: '{{s1:url}}',
  })
  expect(outcome.rule?.steps).toHaveLength(2)
  const [tokenStep, urlStep] = outcome.rule?.steps ?? []
  expect(tokenStep?.url).toBe('https://api.test/token?device=dev-{{random:10:l}}')
  expect(urlStep?.url).toBe(
    'https://api.test/url?source={{source}}&id={{songmid}}&quality=320k&ts={{timestamp:s}}',
  )
  expect(urlStep?.headers?.['X-Token']).toBe('{{s0:data.token}}')
  expect(urlStep?.headers?.['X-Request-Id']).toBe('{{timestamp}}')
  expect(outcome.hosts).toEqual(['api.test', 'cdn.test'])
})

test('[spec: lx-music/compile] reject sources whose rule fails audio verification', async () => {
  const fetchImpl = async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.test' && url.pathname === '/token')
      return Response.json({ code: 0, data: { token: 'tok' } })
    if (url.hostname === 'api.test' && url.pathname === '/url') {
      const id = url.searchParams.get('id')
      return Response.json({ code: 0, url: `https://cdn.test/audio/${id}.mp3` })
    }
    if (url.hostname === 'cdn.test')
      return new Response(new Uint8Array(16), {
        status: 206,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Range': 'bytes 0-15/100000',
          'Content-Length': '16',
        },
      })
    throw new Error('unexpected request ' + url.href)
  }
  const outcome = await deriveRule({
    scriptText: script,
    platform: 'wy',
    quality: '320k',
    fetchImpl: fetchImpl as unknown as typeof fetch,
  })
  expect(outcome.rule).toBeUndefined()
  expect(outcome.rejected).toContain('verify:')
})

test('[spec: lx-music/compile] validate the audio format, length and bitrate', async () => {
  const fetchImpl = async () =>
    new Response(new Uint8Array([0x49, 0x44, 0x33, 0, 0, 0, 0, 0, 0, 0, 0, 0]), {
      status: 206,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Range': 'bytes 0-11/9000000',
        'Content-Length': '12',
      },
    })
  const audio = await validateAudio('https://cdn.test/audio.mp3', {
    quality: '320k',
    durationMs: 269000,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  })
  expect(audio).toMatchObject({ extension: 'mp3', contentType: 'audio/mpeg', contentLength: 9000000 })
  await expect(
    validateAudio('https://cdn.test/audio.mp3', {
      quality: '320k',
      durationMs: 269000,
      fetchImpl: (async () =>
        new Response(new Uint8Array([0x49, 0x44, 0x33]), {
          status: 206,
          headers: {
            'Content-Type': 'audio/mpeg',
            'Content-Range': 'bytes 0-2/100000',
            'Content-Length': '3',
          },
        })) as unknown as typeof fetch,
    }),
  ).rejects.toThrow(/bitrate|too short/)
})

test('[spec: lx-music/compile] compile a source and report rejected qualities', async () => {
  const fetchImpl = fakeFetch()
  const result = await compileSource({
    scriptText: script,
    id: 'test',
    meta: parseMetadata(script),
    revision: sha,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  })
  expect(result.rules.map((rule: { platform: string; quality: string }) => `${rule.platform}/${rule.quality}`)).toEqual([
    'wy/128k',
    'wy/320k',
  ])
  expect(result.hosts).toEqual(['api.test', 'cdn.test'])
})

test('[spec: lx-music/sync] keep the previous snapshot when nothing verifies', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nabmux-lx-'))
  const file = join(dir, 'lx-sources.json')
  try {
    const previous = JSON.stringify({
      source: 'pdone/lx-music-source',
      revision: 'old',
      sources: [{ id: 'test', name: 'Test', version: '1', author: '', homepage: '', script: 'test/latest.js', sha256: '', hosts: [], rules: [{ platform: 'wy', quality: '320k', steps: [], audio: '' }] }],
    })
    writeFileSync(file, previous)
    const load = async (url: string) => {
      if (url.endsWith('/commits/main')) return JSON.stringify({ sha })
      if (url.includes('/git/trees/')) return JSON.stringify({ tree: [{ type: 'blob', path: 'test/latest.js' }] })
      return script
    }
    const fetchImpl = async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.hostname === 'api.test' && url.pathname === '/token')
        return Response.json({ code: 0, data: { token: 'tok' } })
      if (url.hostname === 'api.test' && url.pathname === '/url')
        return Response.json({ code: 0, url: 'https://cdn.test/audio.mp3' })
      return new Response(new Uint8Array([0x49, 0x44, 0x33]), {
        status: 206,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Range': 'bytes 0-2/100000',
          'Content-Length': '3',
        },
      })
    }
    await expect(
      synchronize({
        load,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        token: '',
        file,
        concurrency: 1,
        timeoutMs: 4000,
      }),
    ).rejects.toThrow(/No LX source rule was verified/)
    expect(readFileSync(file, 'utf8')).toBe(previous)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('[spec: lx-music/sync] pin upstream scripts and write only verified rules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nabmux-lx-'))
  const file = join(dir, 'lx-sources.json')
  try {
    writeFileSync(file, JSON.stringify({ source: 'pdone/lx-music-source', revision: '', sources: [] }))
    const fetchImpl = fakeFetch()
    const load = async (url: string) => {
      if (url.endsWith('/commits/main')) return JSON.stringify({ sha })
      if (url.includes('/git/trees/')) return JSON.stringify({ tree: [{ type: 'blob', path: 'test/latest.js' }] })
      if (url.endsWith('/test/latest.js')) return script
      throw new Error('unexpected url ' + url)
    }
    const result = await synchronize({
      load,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      token: '',
      file,
      concurrency: 1,
      timeoutMs: 4000,
    })
    expect(result.changed).toBe(true)
    expect(result.revision).toBe(sha)
    expect(result.sources).toBe(1)
    expect(result.rules).toBe(2)
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(saved).toMatchObject({ source: 'pdone/lx-music-source', revision: sha })
    expect(saved.sources[0]).toMatchObject({
      id: 'test',
      name: 'Test Source',
      version: '1.0.0',
      script: 'test/latest.js',
    })
    expect(saved.sources[0].rules).toHaveLength(2)
    const again = await synchronize({
      load,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      token: '',
      file,
      concurrency: 1,
      timeoutMs: 4000,
    })
    expect(again.changed).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
