import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Plus } from 'lucide-react'
import { useState } from 'react'
import { issueKey, keysQuery, type Protocol, protocol, removeKey } from '@/shared/api'
import { formatDateTime } from '@/shared/i18n'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { CopyField, Empty, Loading, PageHeader, Problem } from '@/shared/ui/feedback'
import { guides } from './guides'
import { messages } from './messages'

export function Clients({ endpoint }: { endpoint: string }) {
  const t = messages()
  const [issuing, setIssuing] = useState(false)
  const [allowed, setAllowed] = useState<Protocol[]>(['torrent', 'http'])
  const [revoking, setRevoking] = useState('')
  const cache = useQueryClient()
  const refresh = () => void cache.invalidateQueries({ queryKey: keysQuery.queryKey })
  const list = useQuery(keysQuery)
  const create = useMutation({ mutationFn: issueKey, gcTime: 0, onSuccess: refresh })
  const revoke = useMutation({
    mutationFn: removeKey,
    onSuccess: () => {
      setRevoking('')
      refresh()
    },
  })
  function close() {
    if (create.isPending) return
    setIssuing(false)
    create.reset()
  }
  return (
    <div className="grid gap-6">
      <PageHeader title={t.title} description={t.description} />
      <Card>
        <CardHeader>
          <CardTitle>{t.torznab}</CardTitle>
          <CardDescription>{t.delivery}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <CopyField label={t.torznab} value={endpoint} />
          <CopyField label={t.anynab} value={new URL('/anynab', endpoint).href} />
          <p className="text-muted-foreground text-xs">{t.anynabHint}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-muted-foreground text-xs">
                <tr>
                  <th className="py-2 pr-4 font-medium">{t.client}</th>
                  <th className="py-2 pr-4 font-medium">URL</th>
                  <th className="py-2 pr-4 font-medium">API Path</th>
                  <th className="py-2 font-medium">Categories</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {guides(endpoint).map((g) => (
                  <tr key={g.client}>
                    <td className="py-2 pr-4">
                      <strong className="font-medium">{g.client}</strong>
                      <span className="text-muted-foreground ml-2 text-xs">{g.use}</span>
                    </td>
                    <td className="py-2 pr-4 font-mono text-xs">{g.url}</td>
                    <td className="py-2 pr-4 font-mono text-xs">{g.path}</td>
                    <td className="py-2 font-mono text-xs">{g.categories}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-muted-foreground text-xs">{t.apiKeyHint}</p>
        </CardContent>
      </Card>
      <section className="grid gap-3">
        <header className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t.keys}</h2>
          <Button
            onClick={() => {
              setAllowed(['torrent', 'http'])
              setIssuing(true)
            }}
          >
            <Plus aria-hidden />
            {t.create}
          </Button>
        </header>
        {list.error ? (
          <Problem error={list.error} retry={list.refetch} />
        ) : !list.data ? (
          <Loading />
        ) : !list.data.keys.length ? (
          <Empty title={t.empty}>
            <p className="text-muted-foreground">{t.emptyHint}</p>
          </Empty>
        ) : (
          <ul className="bg-card divide-y rounded-xl border">
            {list.data.keys.map((key) => (
              <li className="flex items-center gap-3 px-4 py-3" key={key.id}>
                <KeyRound className="text-muted-foreground size-4" aria-hidden />
                <div className="min-w-0 flex-1">
                  <strong className="font-mono text-sm font-medium">{key.id}…</strong>
                  <p className="text-xs">{key.protocols.map((p) => t.protocols[p]).join(' · ')}</p>
                  <p className="text-muted-foreground text-xs">{t.created(formatDateTime(key.createdAt))}</p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    revoke.reset()
                    setRevoking(key.id)
                  }}
                >
                  {t.revoke}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Dialog open={issuing} onOpenChange={(open) => !open && close()}>
        <DialogContent showCloseButton={!create.isPending}>
          <DialogHeader>
            <DialogTitle>{create.data ? t.createdTitle : t.create}</DialogTitle>
            <DialogDescription>{create.data ? t.createdHint : t.protocolHint}</DialogDescription>
          </DialogHeader>
          {create.data ? (
            <CopyField label={t.accessKey} value={create.data.key} />
          ) : (
            <fieldset disabled={create.isPending} className="grid gap-3">
              {protocol.options.map((p) => (
                <label key={p} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="accent-primary size-4"
                    checked={allowed.includes(p)}
                    onChange={(e) => setAllowed(e.target.checked ? [...allowed, p] : allowed.filter((v) => v !== p))}
                  />
                  {t.protocols[p]}
                </label>
              ))}
              {create.error && <Problem error={create.error} />}
            </fieldset>
          )}
          <DialogFooter>
            {create.data ? (
              <Button onClick={close}>{t.done}</Button>
            ) : (
              <>
                <Button variant="ghost" disabled={create.isPending} onClick={close}>
                  {t.cancel}
                </Button>
                <Button disabled={create.isPending || !allowed.length} onClick={() => create.mutate(allowed)}>
                  {create.isPending ? t.creating : t.create}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!revoking} onOpenChange={(open) => !open && !revoke.isPending && setRevoking('')}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.revokeTitle(revoking)}</DialogTitle>
            <DialogDescription>{t.revokeHint}</DialogDescription>
          </DialogHeader>
          {revoke.error && <Problem error={revoke.error} />}
          <DialogFooter>
            <Button variant="ghost" disabled={revoke.isPending} onClick={() => setRevoking('')}>
              {t.cancel}
            </Button>
            <Button variant="destructive" disabled={revoke.isPending} onClick={() => revoke.mutate(revoking)}>
              {revoke.isPending ? t.revoking : t.revoke}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
