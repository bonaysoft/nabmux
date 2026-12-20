import { afterEach, expect, test, vi } from 'vitest'
import { tianyiListing } from './share-tianyi'

afterEach(() => vi.unstubAllGlobals())

const signal = new AbortController().signal
const shared = {
  res_code: 0,
  expireTime: 0,
  shareId: 111,
  fileId: '523811212422043118',
  isFolder: true,
  shareMode: 1,
  reviewStatus: 1,
  needAccessCode: 0,
}

function responses(...values: unknown[]) {
  const fetch = vi.fn()
  for (const value of values) fetch.mockResolvedValueOnce(Response.json(value))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

test('[spec: telegram/drives] Tianyi verifies the copied access code and reads the exact shared folder', async () => {
  const fetch = responses(
    { ...shared, needAccessCode: 1, accessCode: 'abc1' },
    { res_code: 0, expireTime: 0, fileListAO: { count: 1, folderList: [{ id: '456' }] } },
  )
  expect(await tianyiListing('example', 'abc1', signal)).toEqual({ shareKind: 'folder' })
  const [info, list] = fetch.mock.calls.map(([url]) => new URL(url))
  expect(info.origin).toBe('https://cloud.189.cn')
  expect(info.searchParams.get('shareCode')).toBe('example（访问码：abc1）')
  expect(list.pathname).toBe('/api/open/share/listShareDir.action')
  expect(Object.fromEntries(list.searchParams)).toMatchObject({
    shareId: '111',
    fileId: shared.fileId,
    accessCode: 'abc1',
  })
  for (const [, init] of fetch.mock.calls)
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual', signal })
})

test('[spec: telegram/drives] Tianyi rejects missing and invalid codes, expired or unaudited metadata', async () => {
  for (const change of [
    { needAccessCode: 1, accessCode: '' },
    { res_code: 'ErrorAccessCode' },
    { reviewStatus: 0 },
    { expireTime: Date.now() - 1 },
    { shareId: undefined },
    { res_code: 'ShareAuditNotPass' },
  ]) {
    const fetch = responses({ ...shared, ...change })
    expect(await tianyiListing('example', '', signal)).toBe(false)
    expect(fetch).toHaveBeenCalledOnce()
  }
})

test('[spec: telegram/drives] Tianyi requires a nonempty, current listing with a real file id', async () => {
  const listing = { res_code: 0, expireTime: 0, fileListAO: { count: 1, fileList: [{ id: '123' }] } }
  responses(shared, listing)
  expect(await tianyiListing('example', '', signal)).toEqual({ shareKind: 'folder', files: 1 })
  for (const change of [
    { fileListAO: { count: 1, fileList: [] } },
    { fileListAO: { count: 1, fileList: [{ id: '0' }] } },
    { res_code: 'FileNotFound' },
    { expireTime: Date.now() - 1 },
    { success: false },
  ]) {
    responses(shared, { ...listing, ...change })
    expect(await tianyiListing('example', '', signal)).toBe(false)
  }
})

test('[spec: telegram/metadata] Tianyi reports the public name and expiration, never a directory placeholder size', async () => {
  const expireTime = Date.parse('2099-01-01T00:00:00Z')
  const info = { ...shared, expireTime, fileName: 'Series', fileSize: 0 }
  const listing = { res_code: 0, expireTime, fileListAO: { count: 1, folderList: [{ id: '123', fileListSize: 0 }] } }
  responses(info, listing)
  expect(await tianyiListing('example', '', signal)).toEqual({
    shareName: 'Series',
    shareKind: 'folder',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })
  responses(info, { ...listing, fileListAO: { count: 20, fileList: [{ id: '123', size: 20 }] } })
  expect(await tianyiListing('example', '', signal)).toEqual({
    shareName: 'Series',
    shareKind: 'folder',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })
  responses(
    { ...shared, isFolder: false, fileName: 'Movie.mp4', fileSize: 5678 },
    { ...listing, expireTime: 0, fileListAO: { count: 1, fileList: [{ id: shared.fileId, size: 5678 }] } },
  )
  expect(await tianyiListing('example', '', signal)).toEqual({
    shareName: 'Movie.mp4',
    shareKind: 'file',
    size: 5678,
    files: 1,
  })
})

test('[spec: telegram/metadata] Tianyi totals the files of a folder share, including one level of subfolders', async () => {
  const movie = { id: '1', name: '封神第一部.mkv', size: 30064771072 }
  const nfo = { id: '2', name: '封神第一部.nfo', size: 2048 }
  const expireTime = Date.parse('2099-01-01T00:00:00Z')
  const base = { ...shared, expireTime, fileName: '封神第一部：朝歌风云 (2023) 4K' }
  responses(base, { res_code: 0, expireTime, fileListAO: { count: 2, fileList: [movie, nfo], folderList: [] } })
  expect(await tianyiListing('example', '', signal)).toMatchObject({ size: 30064773120, files: 2 })

  const fetch = responses(
    base,
    { res_code: 0, expireTime, fileListAO: { count: 1, folderList: [{ id: '900', name: 'dir' }] } },
    { res_code: 0, expireTime, fileListAO: { count: 2, fileList: [movie, nfo] } },
  )
  expect(await tianyiListing('example', '', signal)).toMatchObject({ size: 30064773120, files: 2 })
  const nested = new URL(fetch.mock.calls[2][0])
  expect(nested.searchParams.get('fileId')).toBe('900')
  expect(nested.searchParams.get('pageSize')).toBe('100')

  responses(base, { res_code: 0, expireTime, fileListAO: { count: 150, fileList: [movie] } })
  expect(await tianyiListing('example', '', signal)).toMatchObject({ shareKind: 'folder', size: undefined })
})
