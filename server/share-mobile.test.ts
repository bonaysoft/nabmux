import { afterEach, expect, test, vi } from 'vitest'
import { mobileListing } from './share-mobile'

afterEach(() => vi.unstubAllGlobals())

const protocolKey = () =>
  crypto.subtle.importKey('raw', new TextEncoder().encode('PVGDwmcvfs1uV3d1'), 'AES-CBC', false, ['encrypt', 'decrypt'])
const readable = { illegalType: 1, illegalResult: 1 }
const data = { nodNum: 1, expireTime: '', caLst: [{ caID: 'folder', ...readable }], coLst: null }
const success = { resultCode: '0', success: true, code: '0', data }

async function reply(value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(16))
  const raw = await crypto.subtle.encrypt(
    { name: 'AES-CBC', iv },
    await protocolKey(),
    new TextEncoder().encode(JSON.stringify(value)),
  )
  return new Response(Buffer.concat([iv, new Uint8Array(raw)]).toString('base64'))
}

test('[spec: telegram/drives] Mobile checks the public root using the supplied passcode and accepts a readable folder or file', async () => {
  const signal = AbortSignal.timeout(2000)
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(await reply(success))
    .mockResolvedValueOnce(
      await reply({
        ...success,
        data: { ...data, caLst: null, coLst: [{ coID: 'file', ...readable }], expireTime: '20991231000000' },
      }),
    )
  vi.stubGlobal('fetch', fetch)
  expect(await mobileListing('sample', 'p123', signal)).toEqual({ shareKind: 'folder' })
  expect(await mobileListing('sample', '', signal)).toEqual({
    shareKind: 'file',
    files: 1,
    expiresAt: '2099-12-30T16:00:00.000Z',
  })
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe('https://share-kd-njs.yun.139.com/yun-share/richlifeApp/devapp/IOutLink/getOutLinkInfoV6')
  expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'manual', signal })
  const payload = Uint8Array.from(Buffer.from(JSON.parse(init.body), 'base64'))
  const raw = await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv: payload.slice(0, 16) },
    await protocolKey(),
    payload.slice(16),
  )
  expect(JSON.parse(new TextDecoder().decode(raw)).getOutLinkInfoReq).toMatchObject({
    linkID: 'sample',
    passwd: 'p123',
    pCaID: 'root',
    eNum: 1,
  })
})

test('[spec: telegram/drives] Mobile rejects canceled, blocked, empty, malformed and expired listings', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  for (const response of [
    { ...success, resultCode: '200000727' },
    { ...success, success: false },
    { ...success, data: { ...data, caLst: [] } },
    { ...success, data: { ...data, caLst: [{ ...readable, caID: ' ' }] } },
    { ...success, data: { ...data, caLst: [{ ...readable, caID: 'hidden', illegalResult: 2 }] } },
    { ...success, data: { ...data, expireTime: '20000101000000' } },
  ]) {
    fetch.mockResolvedValueOnce(await reply(response))
    expect(await mobileListing('sample', '', AbortSignal.timeout(2000))).toBe(false)
  }
  for (const response of [new Response('challenge'), new Response('abcd'), new Response(null, { status: 403 })]) {
    fetch.mockResolvedValueOnce(response)
    expect(await mobileListing('sample', '', AbortSignal.timeout(2000))).toBe(false)
  }
})

test('[spec: telegram/metadata] Mobile publishes the share name and size only for a complete file listing', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  const root = { ...data, lkName: 'Public series', caLst: [{ ...readable, caID: 'folder', caName: 'season one' }] }
  const file = { ...data, caLst: null, coLst: [{ ...readable, coID: 'file', coName: 'Movie.mp4', coSize: '123456' }] }
  for (const sample of [root, file, { ...file, nodNum: 2, nextPageCursor: 'next' }]) {
    fetch.mockResolvedValueOnce(await reply({ ...success, data: sample }))
  }
  expect(await mobileListing('sample', '', signal)).toEqual({ shareName: 'Public series', shareKind: 'folder' })
  expect(await mobileListing('sample', '', signal)).toEqual({
    shareName: 'Movie.mp4',
    fileName: 'Movie.mp4',
    shareKind: 'file',
    size: 123456,
    files: 1,
  })
  expect(await mobileListing('sample', '', signal)).toEqual({ shareKind: 'collection', fileName: 'Movie.mp4' })
})
