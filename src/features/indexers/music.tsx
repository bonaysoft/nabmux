import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, Check, ChevronRight, Plus, Search, UserRound } from 'lucide-react'
import { type Definition, type Source, saveIndexer, sourcesQuery, testIndexer, updateIndexer } from '@/shared/api'
import { list } from '@/shared/i18n'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { Monogram, RowText, Section, SyncNotice } from './directory'
import { messages } from './messages'
import { credentialFields, exitLabel } from './model'

function PublicMusic({
  platform,
  saved,
  manage,
}: {
  platform: Definition
  saved: Source[]
  manage: (source: Source) => void
}) {
  const cache = useQueryClient()
  const existing = saved.find((s) => s.enabled) ?? saved[0]
  const activate = useMutation({
    mutationFn: async () => {
      if (existing) return updateIndexer(existing.id, true)
      const { token } = await testIndexer({ platform: platform.id, exit: 'direct' })
      return saveIndexer(token)
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: sourcesQuery.queryKey })
      void cache.invalidateQueries({ queryKey: ['tracks'] })
    },
  })
  const on = !!existing?.enabled
  const m = messages()
  const community = platform.community
    ? [m.rows.community, platform.version].filter(Boolean).join(' · ')
    : undefined
  return (
    <li className="flex min-h-14 min-w-0 items-center gap-3 rounded-lg px-3 py-2">
      <Monogram name={platform.name} enabled={on} />
      <RowText
        name={platform.name}
        note={activate.error ? activate.error.message : existing && !on ? m.disabled : community}
        tone={activate.error ? 'error' : undefined}
      />
      {on ? (
        <Button variant="ghost" size="sm" className="text-success" onClick={() => manage(existing)}>
          <Check aria-hidden />
          {m.enabled}
          <ChevronRight className="text-muted-foreground" aria-hidden />
        </Button>
      ) : (
        <Button variant="outline" size="sm" disabled={activate.isPending} onClick={() => activate.mutate()}>
          {activate.isPending ? m.music.enabling : existing ? m.music.reenable : m.music.enable}
        </Button>
      )}
    </li>
  )
}

function AccountRow({ source, browser, manage }: { source: Source; browser: boolean; manage: () => void }) {
  const m = messages()
  const state = !source.enabled ? 'off' : browser && !source.connected ? 'waiting' : 'on'
  const label = { off: m.disabled, waiting: m.awaitingSignIn, on: m.enabled }[state]
  return (
    <li>
      <button
        type="button"
        onClick={manage}
        className="hover:bg-muted flex w-full min-w-0 items-center gap-2 rounded-md py-1.5 pr-2 pl-3 text-left text-xs transition-colors"
      >
        <UserRound className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{source.account ?? (browser ? m.awaitingSync : m.notConnected)}</span>
        <span className="text-muted-foreground flex shrink-0 items-center gap-1.5">
          {exitLabel(source.exit)}
          <i
            className={cn(
              'size-1.5 rounded-full',
              state === 'on' ? 'bg-success' : state === 'waiting' ? 'bg-warning' : 'bg-muted-foreground/50',
            )}
            aria-hidden
          />
          {label}
        </span>
        <ChevronRight className="text-muted-foreground size-3.5" aria-hidden />
      </button>
    </li>
  )
}

function groups() {
  const t = messages().music.groups
  return [
    { kind: 'public', title: t.public, hint: t.publicHint },
    { kind: 'sync', title: t.sync, hint: undefined },
    { kind: 'manual', title: t.manual, hint: t.manualHint },
  ] as const
}

type Props = {
  platforms: Definition[]
  sources: Source[]
  query: string
  synced: boolean
  manage: (source: Source) => void
  add: (definition: Definition) => void
}
export function MusicDirectory({ platforms, sources, query, synced, manage, add }: Props) {
  const needle = query.trim().toLowerCase()
  const m = messages()
  const rows = platforms
    .map((d) => ({
      d,
      kind: d.browserSync ? 'sync' : d.importable ? 'manual' : 'public',
      accounts: sources.filter((s) => s.platform === d.id),
    }))
    .filter(({ d, accounts }) =>
      [d.name, d.id, ...accounts.flatMap((s) => s.account ?? [])].some((name) => name?.toLowerCase().includes(needle)),
    )
  if (!rows.length)
    return (
      <div className="text-muted-foreground grid place-items-center gap-1 py-16 text-center">
        <Search className="size-5 opacity-60" aria-hidden />
        <p>{m.music.noMatch}</p>
      </div>
    )
  return (
    <div>
      {groups().map(({ kind, title, hint }) => {
        const browser = kind === 'sync'
        const group = rows.filter((row) => row.kind === kind)
        if (!group.length) return null
        return (
          <Section key={kind} title={title} count={group.length} hint={browser ? <SyncNotice synced={synced} /> : hint}>
            <ul className="grid gap-0.5">
              {group.map(({ d, accounts }) => {
                if (kind === 'public') return <PublicMusic key={d.id} platform={d} saved={accounts} manage={manage} />
                const labels = list(credentialFields(d.fields).map((f) => f.label))
                const count = accounts.filter((s) => s.connected).length
                return (
                  <li key={d.id} className="min-w-0 rounded-lg">
                    <div className="flex min-h-14 min-w-0 items-center gap-3 px-3 py-2">
                      <Monogram name={d.name} enabled={accounts.some((s) => s.enabled)} />
                      <RowText
                        name={d.name}
                        note={browser ? (count ? m.music.synced(count) : m.awaitingSync) : labels || m.noSignIn}
                      />
                      {browser ? (
                        d.signIn && (
                          <Button
                            nativeButton={false}
                            render={<a href={d.signIn} target="_blank" rel="noreferrer" />}
                            size="sm"
                            variant="outline"
                          >
                            {m.signIn}
                            <ArrowUpRight aria-hidden />
                          </Button>
                        )
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => add(d)}
                          aria-label={m.music.addManually(d.name)}
                        >
                          <Plus aria-hidden />
                          {m.music.addAccount}
                        </Button>
                      )}
                    </div>
                    {accounts.length > 0 && (
                      <ul className="mb-2 ml-[1.375rem] grid gap-0.5 border-l pl-3.5">
                        {accounts.map((s) => (
                          <AccountRow key={s.id} source={s} browser={browser} manage={() => manage(s)} />
                        ))}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>
          </Section>
        )
      })}
    </div>
  )
}
