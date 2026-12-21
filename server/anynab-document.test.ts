import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { driveNames } from '../shared/drives'

const document = readFileSync(new URL('../docs/anynab.md', import.meta.url), 'utf8')

test('[spec: anynab/protocol-text] the protocol names no drive and has each addon declare its drives and sources', () => {
  const text = document.replace(/```json\n[\s\S]*?```/g, '')
  for (const id of Object.keys(driveNames.en)) expect(text, id).not.toContain('`' + id + '`')
  const manifest = JSON.parse(/```json\n([\s\S]*?)```/.exec(document)?.[1] ?? '{}')
  expect(manifest.shares.providers.length).toBeGreaterThan(0)
  for (const provider of manifest.shares.providers) expect(Object.keys(provider)).toEqual(['id', 'name'])
  expect(text).toMatch(/\| `shares` \| Present only when `protocols` includes `cloudshare`/)
  expect(text).toMatch(/\| `provider` \|[^\n]*`shares\.providers`/)
  expect(text).toMatch(/A share's `provider` is[^\n]*`shares\.providers`/)
  expect(text).toMatch(
    /\| `source` \| The place the release was published, which a person can recognise and visit[^\n]*`\{ "id", "name", "url" \}`[^\n]*no platform prefix/,
  )
})

test('[spec: anynab/release-id] the protocol caps a release id and the lookup path at 512 characters', () => {
  expect(document).toMatch(/\| `id` \| An opaque string of at most 512 characters/)
  expect(document).toMatch(
    /`GET \/releases\/\{releaseId\}` takes a release's `id`, so `\{releaseId\}` is at most 512 characters/,
  )
})
