import { expect, test, vi } from 'vitest'
import type { LxRule } from '../../../shared/lx'
import { lxMusicCatalogues } from './index'
import { resolveLxRule } from './rules'

const rule: LxRule = {
  platform: 'wy',
  quality: '320k',
  steps: [
    {
      method: 'GET',
      url: 'https://api.test/token?device=dev-{{random:6:l}}',
      headers: { 'User-Agent': 'lx-music' },
    },
    {
      method: 'GET',
      url: 'https://api.test/url?source={{source}}&id={{songmid}}&name={{name|url}}&quality=320k',
      headers: { 'X-Token': '{{s0:data.token}}' },
    },
  ],
  audio: '{{s1:url}}',
}

function audio() {
  const bytes = new Uint8Array(16)
  bytes.set([0x49, 0x44, 0x33])
  return new Response(bytes, {
    status: 206,
    headers: {
      'Content-Type': 'audio/mpeg',
      'Content-Range': 'bytes 0-15/9000000',
      'Content-Length': '16',
    },
  })
}

test('[spec: lx-music/rules] execute the request chain and resolve the final audio file', async () => {
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    if (url.hostname === 'api.test' && url.pathname === '/token') {
      expect(url.searchParams.get('device')).toMatch(/^dev-[a-z0-9]{6}$/)
      return Response.json({ data: { token: 'tok-1' } })
    }
    if (url.hostname === 'api.test' && url.pathname === '/url') {
      expect(headers.get('x-token')).toBe('tok-1')
      expect(url.searchParams.get('source')).toBe('wy')
      expect(url.searchParams.get('id')).toBe('186016')
      expect(url.searchParams.get('name')).toBe('晴天')
      return Response.json({ url: 'https://api.test/redirect' })
    }
    if (url.hostname === 'api.test' && url.pathname === '/redirect')
      return new Response(null, { status: 302, headers: { Location: 'https://cdn.test/audio.mp3' } })
    if (url.hostname === 'cdn.test') {
      expect(headers.get('range')).toBe('bytes=0-16383')
      return audio()
    }
    throw new Error('unexpected request ' + url.href)
  })
  try {
    const resource = await resolveLxRule(rule, {
      id: '186016',
      platform: 'wy',
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      durationMs: 269_000,
    })
    expect(resource).toMatchObject({
      url: 'https://cdn.test/audio.mp3',
      quality: 'exhigh',
      extension: 'mp3',
      contentType: 'audio/mpeg',
      contentLength: 9000000,
    })
  } finally {
    request.mockRestore()
  }
})

test('[spec: lx-music/rules] refuse a preview or a missing step response', async () => {
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.test' && url.pathname === '/token') return Response.json({ data: { token: 'tok' } })
    if (url.hostname === 'api.test' && url.pathname === '/url')
      return Response.json({ url: 'https://cdn.test/preview.mp3' })
    if (url.hostname === 'cdn.test')
      return new Response(new Uint8Array([0x49, 0x44, 0x33]), {
        status: 206,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Range': 'bytes 0-2/100000',
          'Content-Length': '3',
        },
      })
    throw new Error('unexpected request ' + url.href)
  })
  try {
    await expect(
      resolveLxRule(rule, {
        id: '186016',
        platform: 'wy',
        title: '晴天',
        artists: ['周杰伦'],
        album: '叶惠美',
        durationMs: 269_000,
      }),
    ).rejects.toMatchObject({ availability: { reason: 'trial_only' } })
  } finally {
    request.mockRestore()
  }
})

test('[spec: lx-music/catalogues] expose community sources without credentials', () => {
  for (const definition of lxMusicCatalogues) {
    expect(definition.id).toMatch(/^lx:/)
    expect(definition.community).toBe(true)
    expect(definition.importable).toBe(false)
    expect(definition.required).toBe(false)
    expect(definition.fields).toEqual([])
    expect(definition.qualities.length).toBeGreaterThan(0)
  }
})
