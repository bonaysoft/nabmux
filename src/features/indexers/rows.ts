import { type Category, type Entry, platformId } from '../../../shared/catalog'
import type { Definition } from '../../shared/api'
import { languageTag } from '../../shared/i18n'
import { messages } from './messages'
import type { KindFilter } from './state'

export type Kind = 'music' | Entry['access']
type Action = { type: 'signin'; href: string } | { type: 'add'; definition: Definition } | { type: 'none' }
export type Row = {
  key: string
  name: string
  search: string
  kind: Kind
  note: string
  action: Action
  rank: number
  platform?: string
  about?: About
}
export type About = Pick<Entry, 'description' | 'home' | 'categories'> & { language?: string }

export const categoryName = (category: Category) => messages().categories[category]
export const languageName = (tag: string) =>
  new Intl.DisplayNames([languageTag()], { type: 'language' }).of(tag.split('-')[0]) ?? tag

export function facts({ categories, language }: About, shown = 3) {
  const names = categories.map(categoryName)
  return [messages().facts(names.slice(0, shown), names.length), language && languageName(language)]
    .filter(Boolean)
    .join(' · ')
}

export type Filter = KindFilter

export function siteRow(group: Entry[], routes: Record<string, string[]>): Row {
  const t = messages().rows
  const ready = (item: Entry) => item.reason === 'supported' && (!item.route || !!routes[platformId(item)]?.length)
  const { description, language, home, categories } = group[0]
  const base = {
    key: group[0].id,
    name: group[0].name,
    search: group.map((i) => `${i.name} ${i.id}`).join(' '),
    about: { description, language, home, categories },
  }
  const kind = group[0].access
  const synced = group.find((item) => ready(item) && item.browserSync && item.site)
  if (synced?.site)
    return {
      ...base,
      kind,
      note: t.sync,
      action: { type: 'signin', href: synced.site },
      rank: 0,
      platform: platformId(synced),
    }
  const item = group.find(ready)
  if (item)
    return {
      ...base,
      kind,
      note: item.action ? t.confirm(item.action) : item.privateHash ? t.magnetOnly : item.auth ? t.manual : t.noSignIn,
      action: {
        type: 'add',
        definition: {
          id: platformId(item),
          probe: item.probe,
          action: item.action,
          route: item.route,
          allowedExits: item.route ? routes[platformId(item)] : undefined,
          name: item.name,
          type: 'site',
          browserSync: false,
          importable: false,
          auth: item.auth,
          required: !!item.auth,
          fields: item.fields ?? [],
          qualities: [],
        },
      },
      rank: 0,
    }
  const routed = group.find((i) => i.reason === 'supported' && i.route)
  return {
    ...base,
    kind,
    note: routed?.route ? t.dedicatedExit(routed.route) : t.reasons[group[0].reason],
    action: { type: 'none' },
    rank: routed ? 1 : 2,
  }
}

export function definitionRow(d: Definition): Row {
  const t = messages().rows
  const base = {
    key: d.id,
    name: d.name,
    search: `${d.name} ${d.id}`,
    about: d.home && d.categories ? { home: d.home, categories: d.categories } : undefined,
  }
  const kind: Kind = d.type === 'music' ? 'music' : (d.access ?? (d.required ? 'private' : 'public'))
  if (d.browserSync && d.signIn)
    return {
      ...base,
      kind,
      note: t.sync,
      action: { type: 'signin', href: d.signIn },
      rank: 0,
      platform: d.id,
    }
  if (d.allowedExits?.length === 0) return { ...base, kind, note: t.dedicatedExit(), action: { type: 'none' }, rank: 1 }
  return {
    ...base,
    kind,
    note: d.required
      ? t.manual
      : d.importable
        ? t.optional
        : d.community
          ? [t.community, d.version].filter(Boolean).join(' · ')
          : t.noSignIn,
    action: { type: 'add', definition: d },
    rank: 0,
  }
}

export function visible<T extends Row>(rows: T[], query: string, filter: Filter, category?: Category) {
  const needle = query.trim().toLowerCase()
  return rows
    .filter(
      (row) =>
        (!filter || row.kind === filter || (filter === 'private' && row.kind === 'semi-private')) &&
        (!category || !!row.about?.categories.includes(category)) &&
        row.search.toLowerCase().includes(needle),
    )
    .sort((a, b) => a.rank - b.rank)
}
