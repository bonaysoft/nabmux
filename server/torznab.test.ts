import { expect, test } from 'vitest'
import { musicCategory } from './source-order'
import { categories, describe } from './torznab'

const sources = [
  { platform: 'telegram:movies', categories: categories('telegram:movies') },
  { platform: 'netease', categories: categories('netease') },
  { platform: 'bt:movies', categories: [{ code: 2040, cat: 'Movies/HD' }] },
  { platform: 'bt:series', categories: [{ code: 5040, cat: 'TV/HD' }] },
  {
    platform: 'bt:music',
    categories: [
      { code: 3010, cat: 'Audio/MP3' },
      { code: 3040, cat: 'Audio/Lossless' },
    ],
  },
  { platform: 'bt:audiobooks', categories: [{ code: 3030, cat: 'Audio/Audiobook' }] },
  { platform: 'bt:ebooks', categories: [{ code: 7020, cat: 'Books/EBook' }] },
  { platform: 'bt:comics', categories: [{ code: 7030, cat: 'Books/Comics' }] },
  { platform: 'bt:software', categories: [{ code: 4000, cat: 'PC' }] },
]

test('[spec: torznab/standard-capabilities] standard modes and categories agree with routing kinds for every source set', () => {
  for (let mask = 0; mask < 1 << sources.length; mask++) {
    const enabled = sources.filter((_, i) => mask & (1 << i))
    const names = new Set(enabled.map(({ platform }) => platform))
    const caps = describe(enabled, [])
    const kinds = new Set(caps.routing['@_kinds'].split(',').filter(Boolean))
    const available = (mode: keyof typeof caps.searching) => caps.searching[mode]['@_available'] === 'yes'
    const listed = new Set(
      caps.categories.category.flatMap((group) => [group['@_id'], ...group.subcat.map((sub) => sub['@_id'])]),
    )
    const group = (id: number) => caps.categories.category.some((v) => v['@_id'] === id)
    const label = [...names].join(',') || 'none'
    const recordings = names.has('netease')
    const expected = {
      movie: names.has('telegram:movies') || names.has('bt:movies'),
      tv: names.has('telegram:movies') || names.has('bt:series'),
      song: recordings || names.has('bt:music'),
      album: names.has('bt:music'),
      ebook: names.has('bt:ebooks'),
      audiobook: names.has('bt:audiobooks'),
    }
    for (const [kind, on] of Object.entries(expected)) expect(kinds.has(kind), `${label} ${kind}`).toBe(on)
    expect(kinds.size, label).toBe(Object.values(expected).filter(Boolean).length)

    expect(available('movie-search'), label).toBe(kinds.has('movie'))
    expect(group(2000), label).toBe(kinds.has('movie'))
    expect(available('tv-search'), label).toBe(kinds.has('tv'))
    expect(group(5000), label).toBe(kinds.has('tv'))

    expect(available('music-search'), label).toBe(kinds.has('song') || kinds.has('album'))
    if (kinds.has('song')) expect(group(3000), label).toBe(true)
    expect(kinds.has('album'), label).toBe(
      enabled.some((s) => s.platform.startsWith('bt:') && s.categories.some((c) => musicCategory(c.code))),
    )
    const music = caps.searching['music-search']['@_supportedParams'] ?? ''
    expect(music.split(',').includes('quality'), label).toBe(recordings)
    expect((caps.searching.search['@_supportedParams'] ?? '').split(',').includes('quality'), label).toBe(recordings)

    expect(available('book-search'), label).toBe(kinds.has('ebook') || kinds.has('audiobook'))
    if (kinds.has('ebook')) expect(group(7000), label).toBe(true)
    expect(listed.has(7020), label).toBe(names.has('bt:ebooks'))
    expect(listed.has(3030), label).toBe(kinds.has('audiobook'))

    expect(available('search'), label).toBe(enabled.length > 0)
  }
})
