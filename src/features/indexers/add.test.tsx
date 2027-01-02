import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import type { Definition, Source } from '@/shared/api'
import { Dialog } from '@/shared/ui/dialog'
import { AddIndexer } from './add'
import { choices, enableBatch } from './choices'
import { ManageIndexer } from './manage'
import { health } from './model'
import { MusicDirectory } from './music'
import { definitionRow } from './rows'

vi.mock('../../../shared/telegram-channels.json', () => ({
  default: ['movies1', 'movies2', 'movies3', 'movies4', 'saved1'],
}))

const definition = (id: string, name: string): Definition => ({
  id: 'bt:NabMux:1:' + id,
  name,
  type: 'site',
  browserSync: false,
  access: 'public',
  fields: [],
  required: false,
  importable: false,
  qualities: [],
})
const a = definition('knaben', 'Knaben'),
  b = definition('torrentscsv', 'Torrents.csv'),
  c = definition('anidex', 'Anidex')
const source = (d: Definition): Source => ({
  ...d,
  id: 'saved-' + d.id,
  platform: d.id,
  exit: 'direct',
  enabled: true,
  connected: false,
  search: true,
})
const host = document.createElement('div')
let root: ReturnType<typeof createRoot> | undefined
function mount(view: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(host)
  act(() => root?.render(view))
}
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
function button(text: string) {
  const element = Array.from(host.querySelectorAll('button')).find((el) => el.textContent.includes(text))
  if (!element) throw Error('Missing button ' + text)
  return element
}
const click = (text: string) => act(() => button(text).click())
function search(text: string) {
  const input = host.querySelector('input[type=search]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
test('[spec: indexers/recommendations] select across searches, keep only failed items for retry', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  cache.setQueryData(['cardigann'], { sites: [] })
  const finish = vi.fn(),
    lock = vi.fn()
  const tests: string[] = []
  const saves: string[] = []
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    const body = JSON.parse(String(options?.body))
    if (url === '/admin/indexer-tests') {
      tests.push(body.platform)
      if (body.platform === b.id && tests.length < 3) return Response.json({ detail: '测试失败' }, { status: 502 })
      return Response.json({ token: body.platform })
    }
    saves.push(body.token)
    return Response.json(source(body.token === a.id ? a : b), { status: 201 })
  })
  mount(
    <QueryClientProvider client={cache}>
      <Dialog open>
        <AddIndexer
          directory={[c, b, a]}
          routes={{}}
          sources={[]}
          exits={['direct']}
          synced={false}
          initial={{ kind: 'public', category: '', query: '' }}
          lock={lock}
          finish={finish}
          done={() => {}}
        />
      </Dialog>
    </QueryClientProvider>,
  )
  expect(host.querySelector('strong')?.textContent).toBe('Knaben')
  expect(host.querySelectorAll('input:checked')).toHaveLength(0)
  click('Select recommended')
  search('Knaben')
  expect(host.querySelectorAll('input:checked')).toHaveLength(1)
  click('Music')
  click('Public BT')
  expect(host.querySelectorAll('input:checked')).toHaveLength(2)
  expect(fetcher).not.toHaveBeenCalled()
  await act(async () => {
    button('Enable selected').click()
    await vi.waitFor(() => expect(lock).toHaveBeenCalledWith(false))
  })
  expect(host.textContent).toContain('测试失败')
  expect(host.querySelectorAll('input:checked')).toHaveLength(1)
  await act(async () => {
    button('Enable selected').click()
    await vi.waitFor(() => expect(finish).toHaveBeenCalledWith(1))
  })
  expect(saves).toEqual([a.id, b.id])
  expect(tests.filter((id) => id === a.id)).toHaveLength(1)
  cache.clear()
})
test('[spec: indexers/unique] resume a disabled tracker even when saved from a different catalog', async () => {
  const old = { ...source(a), platform: 'bt:Jackett:0:knaben', enabled: false, name: 'Saved' }
  const list = choices([definitionRow(a), definitionRow({ ...a, id: old.platform })], [old])
  expect(list).toHaveLength(1)
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ...old, enabled: true }))
  const report = vi.fn()
  await enableBatch(list, report)
  expect(report).toHaveBeenCalledWith('knaben')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls[0][1]?.method).toBe('PUT')
})
test('[spec: indexers/accounts] CookieCloud capability alone separates synced platforms from manual setup', () => {
  const sync: Definition = {
    ...a,
    type: 'music',
    id: 'netease',
    name: '网易云音乐',
    browserSync: true,
    signIn: 'https://music.163.com/',
    importable: true,
  }
  const manual: Definition = {
    ...sync,
    id: 'jamendo',
    name: 'Jamendo',
    browserSync: false,
    signIn: undefined,
    fields: ['clientId'],
    required: true,
  }
  const guest: Definition = { ...manual, id: 'audius', name: 'Audius', fields: [], required: false, importable: false }
  const add = vi.fn(),
    manage = vi.fn()
  const saved = { ...source(sync), account: 'Alice', connected: true }
  const cache = new QueryClient()
  mount(
    <QueryClientProvider client={cache}>
      <MusicDirectory
        platforms={[manual, guest, sync]}
        sources={[saved, { ...saved, id: 'second', account: 'Bob' }]}
        query=""
        synced
        manage={manage}
        add={add}
      />
    </QueryClientProvider>,
  )
  expect(host.querySelectorAll('section')).toHaveLength(3)
  expect(host.querySelectorAll('section')[1].textContent).toContain('2 accounts synced')
  expect(host.querySelector('section a[href="https://music.163.com/"]')).toBeTruthy()
  expect(host.querySelector('[aria-label="Add 网易云音乐 manually"]')).toBeNull()
  click('Alice')
  expect(manage).toHaveBeenCalledWith(saved)
  click('Add account')
  expect(add).toHaveBeenCalledWith(manual)
  expect(host.querySelector('section')?.textContent).toContain('No sign-in')
  expect(host.querySelector('section')?.textContent).not.toContain('ccount')
  expect(host.querySelector('section button')?.textContent).toBe('Enable')
  cache.clear()
})

test('[spec: lx-music/catalogues] label a community source with its version', () => {
  const d: Definition = {
    ...a,
    type: 'music',
    id: 'lx:xinghai',
    name: '星海音乐源',
    community: true,
    version: 'v3.2.23',
  }
  const cache = new QueryClient()
  mount(
    <QueryClientProvider client={cache}>
      <MusicDirectory platforms={[d]} sources={[]} query="" synced={false} add={vi.fn()} manage={vi.fn()} />
    </QueryClientProvider>,
  )
  expect(host.textContent).toContain('Community source · v3.2.23')
  cache.clear()
})

test('[spec: indexers/public-music] activate a public source without opening account setup', async () => {
  const d: Definition = { ...a, type: 'music', id: 'audius', name: 'Audius' }
  const cache = new QueryClient()
  const add = vi.fn()
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ token: 'checked' }))
    .mockResolvedValueOnce(Response.json(source(d), { status: 201 }))
  mount(
    <QueryClientProvider client={cache}>
      <MusicDirectory platforms={[d]} sources={[]} query="" synced={false} add={add} manage={vi.fn()} />
    </QueryClientProvider>,
  )
  await act(async () => {
    button('Enable').click()
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
  })
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
    platform: 'audius',
    exit: 'direct',
  })
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({ token: 'checked' })
  expect(add).not.toHaveBeenCalled()
  cache.clear()
})

test('[spec: telegram/configure] save a unique username without a search', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  cache.setQueryData(['cardigann'], { sites: [] })
  const done = vi.fn()
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ added: [{ ...source(a), platform: 'telegram:my_channel' }] }, { status: 201 }))
  mount(
    <QueryClientProvider client={cache}>
      <Dialog open>
        <AddIndexer
          directory={[]}
          routes={{}}
          sources={[{ ...source(a), platform: 'telegram:saved1', enabled: false }]}
          exits={['direct']}
          synced={false}
          initial={{ kind: 'public', category: '', query: '' }}
          lock={vi.fn()}
          finish={vi.fn()}
          done={done}
        />
      </Dialog>
    </QueryClientProvider>,
  )
  click('Telegram')
  click('Add manually')
  function enter(id: string, text: string) {
    const input = host.querySelector<HTMLInputElement>(`#indexer-${id}`)!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  expect(host.querySelector('#indexer-probe')).toBeNull()
  enter('channel', '1invalid')
  expect(button('Save').disabled).toBe(true)
  enter('channel', '@SAVED1')
  expect(host.textContent).toContain('already added')
  expect(button('Save').disabled).toBe(true)
  enter('channel', '@My_Channel')
  expect(button('Save').disabled).toBe(false)
  await act(async () => {
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce())
  })
  expect(fetcher).toHaveBeenCalledOnce()
  expect(fetcher.mock.calls[0][0]).toBe('/admin/indexers')
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ channels: ['my_channel'], exit: 'direct' })
  cache.clear()
})

test('[spec: telegram/bulk] save all new channels together and keep selection on write failure', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  cache.setQueryData(['cardigann'], { sites: [] })
  const finish = vi.fn()
  const lock = vi.fn()
  const channels = (await import('../../../shared/telegram-channels.json')).default
  const saved = channels.slice(4).map((name) => ({ ...source(a), platform: 'telegram:' + name, enabled: false }))
  const names = channels.slice(0, 4)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementationOnce(async () => {
      await gate
      return Response.json({ detail: 'Save failed' }, { status: 502 })
    })
    .mockResolvedValueOnce(
      Response.json(
        { added: names.slice(1).map((name) => ({ ...source(a), platform: 'telegram:' + name })) },
        { status: 201 },
      ),
    )
  mount(
    <QueryClientProvider client={cache}>
      <Dialog open>
        <AddIndexer
          directory={[]}
          routes={{}}
          sources={saved}
          exits={['direct']}
          synced={false}
          initial={{ kind: 'telegram', category: '', query: '' }}
          lock={lock}
          finish={finish}
          done={vi.fn()}
        />
      </Dialog>
    </QueryClientProvider>,
  )
  expect(host.textContent).toContain('PanSou')
  expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(4)
  click('Select all')
  expect(host.querySelectorAll('input:checked')).toHaveLength(4)
  await act(async () => {
    button('Add selected').click()
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
  })
  expect(button('Music').disabled).toBe(true)
  expect(host.textContent).toContain('Saving…')
  await act(async () => {
    release()
    await vi.waitFor(() => expect(lock).toHaveBeenCalledWith(false))
  })
  expect(host.textContent).toContain('Save failed')
  expect(host.querySelectorAll('input:checked')).toHaveLength(4)
  await act(async () => {
    button('Retry selected').click()
    await vi.waitFor(() => expect(finish).toHaveBeenCalledWith(3, 'telegram'))
  })
  expect(fetcher).toHaveBeenCalledTimes(2)
  for (const [url, options] of fetcher.mock.calls) {
    expect(url).toBe('/admin/indexers')
    expect(options?.method).toBe('POST')
    expect(JSON.parse(String(options?.body))).toEqual({ channels: names, exit: 'direct' })
  }
  cache.clear()
})

test('[spec: telegram/coverage] show reachability and check a saved channel without a keyword', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  cache.setQueryData(['exits'], { sources: [], exits: ['direct'] })
  const done = vi.fn()
  const channel = { ...source(a), platform: 'telegram:movies1' }
  expect(health(channel, ['direct']).label).toBe('Channel not checked')
  expect(health({ ...channel, channelHealth: 'unreachable' }, ['direct']).label).toBe('Channel unreachable')
  expect(health({ ...channel, channelHealth: 'reachable' }, ['direct']).label).toBe('Channel reachable')
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ id: channel.id, exit: 'direct' }))
  mount(
    <QueryClientProvider client={cache}>
      <Dialog open>
        <ManageIndexer source={channel} done={done} />
      </Dialog>
    </QueryClientProvider>,
  )
  expect(host.querySelector('#manage-probe')).toBeNull()
  await act(async () => {
    button('Check channel').click()
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce())
  })
  expect(fetcher).toHaveBeenCalledOnce()
  expect(fetcher.mock.calls[0][0]).toBe('/admin/indexer-tests')
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ id: channel.id })
  expect(host.textContent).toContain('Channel reachable')
  cache.clear()
})
