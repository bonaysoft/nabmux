import { expect, test } from 'vitest'
import { jsonPath, lxQualityForTier, lxTierOf, renderTemplate, templateVariables } from './lx'

test('[spec: lx-music/templates] map LX qualities to download tiers', () => {
  expect(lxTierOf('128k')).toBe('standard')
  expect(lxTierOf('320k')).toBe('exhigh')
  expect(lxTierOf('flac')).toBe('lossless')
  expect(lxTierOf('flac24bit')).toBe('hires')
  expect(lxQualityForTier.exhigh).toBe('320k')
})

test('[spec: lx-music/templates] render input, step and volatile placeholders', () => {
  const vars = templateVariables(
    {
      id: '186016',
      platform: 'wy',
      title: '晴天',
      artists: ['周杰伦', '费玉清'],
      album: '叶惠美',
      durationMs: 269_000,
    },
    { '_types.320k.hash': 'abc123' },
  )
  expect(vars).toMatchObject({
    source: 'wy',
    id: '186016',
    songmid: '186016',
    hash: '186016',
    name: '晴天',
    singer: '周杰伦、费玉清',
    albumName: '叶惠美',
    interval: '04:29',
    _interval: '269',
    '_types.320k.hash': 'abc123',
  })
  const steps = [
    { body: { data: { token: 'tok' } }, text: '', status: 200, location: '' },
    { body: { url: 'https://cdn.test/a.mp3' }, text: '', status: 200, location: 'https://next.test/' },
  ]
  expect(
    renderTemplate(
      'https://api.test/?source={{source}}&name={{name|url}}&token={{s0:data.token}}&url={{s1:url}}&loc={{s1:location}}&ts={{timestamp}}&sec={{timestamp:s}}',
      vars,
      steps,
    ),
  ).toMatch(
    /^https:\/\/api\.test\/\?source=wy&name=%E6%99%B4%E5%A4%A9&token=tok&url=https:\/\/cdn\.test\/a\.mp3&loc=https:\/\/next\.test\/&ts=\d{13}&sec=\d{10}$/,
  )
  expect(renderTemplate('{{random:8:h}}', vars)).toMatch(/^[0-9a-f]{8}$/)
  expect(renderTemplate('{{missing}}', vars)).toBe('{{missing}}')
})

test('[spec: lx-music/templates] read response values by path', () => {
  expect(jsonPath({ data: { list: [{ url: 'a' }], token: 't' } }, 'data.list.0.url')).toBe('a')
  expect(jsonPath({ data: { token: 't' } }, 'data.missing')).toBeUndefined()
})
