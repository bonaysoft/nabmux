import { afterEach, expect, test, vi } from 'vitest'
import { pikpakListing } from './share-pikpak'

afterEach(() => vi.unstubAllGlobals())

async function inspect(kind: string, count: string, size: string, expiresAt: string, next = '') {
  const table = [
    { path: 1, data: 2 },
    '/s/code',
    ['ShallowReactive', 3],
    { query: 4 },
    {
      share_status: 5,
      files: 6,
      file_num: 7,
      expiration_left_seconds: 8,
      title: 12,
      expiration_at: 13,
      next_page_token: 16,
    },
    'OK',
    [9],
    count,
    '-1',
    { id: 10, kind: 11, name: 14, size: 15 },
    'id',
    kind,
    'Public title',
    expiresAt,
    'File.mp4',
    size,
    next,
  ]
  const html = `<script type="application/json" id="__NUXT_DATA__">${JSON.stringify(table)}</script>`
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(html)))
  return pikpakListing('code', '', new AbortController().signal)
}

test('[spec: telegram/metadata] PikPak distinguishes a single shared file from a folder or an incomplete collection', async () => {
  expect(await inspect('drive#file', '1', '2395702261', '-1')).toEqual({
    shareName: 'Public title',
    fileName: 'File.mp4',
    shareKind: 'file',
    files: 1,
    size: 2395702261,
  })
  expect(await inspect('drive#folder', '1', '0', '-1')).toEqual({ shareName: 'Public title', shareKind: 'folder' })
  expect(await inspect('drive#file', '3', '50', '-1', 'more')).toEqual({
    shareName: 'Public title',
    fileName: 'File.mp4',
    shareKind: 'collection',
  })
  expect(await inspect('drive#file', '1', '50', '-1', 'more')).toEqual({
    shareName: 'Public title',
    fileName: 'File.mp4',
  })
})

test('[spec: telegram/metadata] PikPak rejects stale expiration dates and omits unsafe byte counts', async () => {
  expect(await inspect('drive#file', '1', '12', '2020-01-01T00:00:00Z')).toBe(false)
  expect(await inspect('drive#file', '1', '9007199254740992', '2099-01-01T00:00:00Z')).toEqual({
    shareName: 'Public title',
    fileName: 'File.mp4',
    shareKind: 'file',
    files: 1,
    expiresAt: '2099-01-01T00:00:00.000Z',
  })
})
