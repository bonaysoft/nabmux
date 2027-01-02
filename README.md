<div align="center">

# NabMux

### One indexer for music platforms, BitTorrent trackers and Telegram channels.

Connect each source once. Search its torrents from Lidarr, Sonarr, Radarr, or Prowlarr, and every release from an Anynab client.<br>
Run your own indexer on Cloudflare Workers with a GitHub fork.

[![Check](https://github.com/bonaysoft/nabmux/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/bonaysoft/nabmux/actions/workflows/check.yml)
[![License](https://img.shields.io/badge/license-GPL--3.0--only-blue)](LICENSE)
[![Runs on Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)

[Self-hosting](#self-hosting) · [First search](#first-search) · [Torznab API](#torznab-api) · [Anynab API](#anynab-api) · [Advanced setup](#advanced-setup) · [Contributing](#contributing)

</div>

## Why NabMux?

If you use several media apps, adding a new tracker or renewing a session can mean updating each app separately. NabMux keeps those settings in one place. Give each app its own API key and point it at the same URL. You can replace a source or revoke a client without reconfiguring the others.

| Source | What clients receive |
| --- | --- |
| Music platforms including NetEase Cloud Music, QQ Music, and Kuwo | Full recordings at the qualities your account can access, through Anynab. See the [provider checks](spec/delivery.md#music-source-checks). |
| Public Telegram channels | Magnet links and, for opted-in Anynab clients, cloud share pages and access codes. |
| Public trackers | Torrent files or magnet links from built-in tracker definitions and adapters. |
| Private and semi-private trackers | Short-lived download links and traffic multipliers when supplied by the tracker. |

NabMux searches enabled trackers in parallel and combines the results in one feed. It runs 594 sites from the pinned YAML catalog and includes [65 additional direct adapters](spec/delivery.md#native-tracker-coverage). You can point media apps directly at NabMux without running Jackett or Prowlarr.

To add a tracker, select it by name and enter the credentials it requests. Use a test keyword you know exists on that site. Saving requires at least one usable result. Site availability, account permissions and regional restrictions can affect the test.

NabMux has one administrator. Media apps only need client keys. Your downloader still manages transfers and queues.

## Self-hosting

You need a GitHub account and a Cloudflare account with Workers and D1 enabled. Cloudflare builds your fork. You can use the provided `workers.dev` address without a custom domain, a local checkout, or an identity provider.

### 1. Deploy your fork

1. [Fork NabMux](https://github.com/bonaysoft/nabmux/fork) into your GitHub account.
2. Open [Create a Worker](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create), choose **Connect GitHub**, and select your fork.
3. Use the settings below. Disable builds for non-production branches on your fork.
4. Select **Deploy**. The first build downloads and verifies the pinned tracker catalog, creates the D1 database, applies migrations, generates the `MASTER_KEY` Worker secret, and publishes the console.

| Workers Builds setting | Value |
| --- | --- |
| Worker name | `nabmux` |
| Production branch | `main` |
| Root directory | Repository root |
| Build command | Leave empty |
| Deploy command | `pnpm run deploy` |

Use an account where the Worker and database name `nabmux` are available. The deploy token needs permission to edit Workers scripts and D1 databases. Everyone uses the same [wrangler.toml](wrangler.toml). No database IDs or domain edits are needed.

### 2. Set up the administrator

Open **Workers & Pages → nabmux → Settings → Variables and Secrets**. Add the values below as runtime variables and deploy the changes. Choose **Secret** for the password. The username, issuer, and public client ID can be text or secrets. For a password-only setup you need just two values, `ADMIN_USERNAME` and `ADMIN_PASSWORD`.

| Variable | When to set it | Value |
| --- | --- | --- |
| `ADMIN_USERNAME` | Required | The sole administrator's username. With OIDC, use the exact `sub` claim from the provider's ID token. |
| `ADMIN_PASSWORD` | Optional | A strong, unique password to enable password sign-in. |
| `OIDC_ISSUER` | Optional, paired with `OIDC_CLIENT_ID` | Issuer URL matching the provider's discovery document. |
| `OIDC_CLIENT_ID` | Optional, paired with `OIDC_ISSUER` | Public client ID for this instance. |

Open the Worker's HTTPS address. The console shows each configured sign-in method. You can use a password, OIDC, or both. The console stays locked until a username and at least one method are configured. There is no public registration. The console currently uses Simplified Chinese.

For **OIDC**, register a public client with authorization code flow and PKCE (S256). Set the callback to `https://YOUR-WORKER/auth/callback`. NabMux compares the signed ID token's `sub` with `ADMIN_USERNAME` exactly. If you also enable password login, enter that same subject as the username.

To reset a password, replace `ADMIN_PASSWORD` in Cloudflare. This invalidates existing password sessions. Keep the automatically generated `MASTER_KEY` unchanged so stored credentials remain readable. Media clients use separate API keys.

### 3. Update your instance

On GitHub, select **Sync fork → Update branch**. Workers Builds redeploys `main`, applies pending migrations, and keeps the existing database and secrets. No GitHub Actions workflow is required for this path.

## First search

1. Open **Indexers** and select **Add indexer**. Pick a public HTTPS tracker and keep the **Direct** exit.
2. Test with a title the tracker carries, such as an Ubuntu release on a Linux tracker. Save the indexer, then repeat the query in **Search**.
3. Open **Clients**. Create a separate key for each app, copy its connection settings, and run the app's Torznab connection test.

| Client | URL | API path | Categories |
| --- | --- | --- | --- |
| Lidarr | Your Worker origin | `/api` | `3000` Audio |
| Sonarr | Your Worker origin | `/api` | `5000` TV |
| Radarr | Your Worker origin | `/api` | `2000` Movies |
| Prowlarr | Your Worker origin | `/api` | All |

Use only accounts and content you have permission to access. Treat private torrent files as credentials. They can contain personal tracker passkeys.

## Public Telegram channels

Open **Indexers → Add indexer → Telegram**. Select individual channels or choose **Select all**, then **Add selected**. NabMux saves and enables new usernames together, preserving existing settings. **Add manually** accepts a public username. Saving requires no Telegram access, example query or supported drive. A search or **Test** updates the channel’s reachability. An empty result still counts as reachable. Unavailable channels stay configured and retry with backoff.

The suggestions come from [PanSou's default configuration](https://github.com/fish2018/pansou/blob/main/config/config.go) and [deployment example](https://github.com/fish2018/pansou/blob/main/README.md). A weekly job proposes changes for review. Run `node scripts/sync/telegram.mjs` to refresh the bundled list in a fork. No Telegram account or external search service is required. Updating suggestions leaves configured channels alone.

NabMux searches the public web results page for each channel. It rechecks share access on every search, including cached posts. A provider must return a nonempty root listing with a file or folder identifier. Expired links, missing or rejected codes, challenges, timeouts and unverified candidates are omitted. A busy provider or a slow network can reduce coverage. A readable folder does not guarantee that a specific file is present or that your account can save it.

PikPak needs a file listing in the public share page. Xunlei uses two HTTP requests through the channel’s configured exit to obtain a guest token and read the share directory. An interactive challenge stops verification. All providers share a 12-second verification budget per search after channel retrieval.

Magnets from channels reach both Torznab and Anynab. Cloud shares reach only [Anynab](#anynab-api), as `cloudshare` releases whose title and publication date come from Telegram and whose share details come from the provider's listing. A folder can have a name without a known total size or file count. Each release names the Telegram post it came from when the channel page identifies it.

In **Clients**, create a dedicated key and select **Cloud shares** only for applications that understand share pages. Existing keys and default new keys allow torrents and HTTP audio. To change a client's selection, issue a new key and revoke its previous one. Keep access codes out of logs. The client checks file selection and transfer permissions again at import time.

## Torznab API

Torznab returns torrents and magnets only. Set `NABMUX_URL` to the HTTPS origin without a trailing slash and `NABMUX_KEY` to a client key. Check capabilities before running a search.

```sh
curl -fsS -H "Authorization: Bearer $NABMUX_KEY" "$NABMUX_URL/api?t=caps"
curl -fsS -G -H "Authorization: Bearer $NABMUX_KEY" "$NABMUX_URL/api" \
  --data-urlencode 't=search' --data-urlencode 'q=Ubuntu'
```

Clients can also send `apikey` in the query string. Redact it from logs. Never forward a client key to a download URL.

- Use `t=music`, `t=movie`, `t=tvsearch` or `t=book` for a specific media type. TV searches accept `season` and `ep`. Book searches return ebooks, or audiobooks with `cat=3030`. The standard search modes and categories in capabilities agree with the routing `kinds`.
- With `<routing version="1" .../>` in capabilities, use `t=music&artist=Radiohead&album=OK+Computer` for whole releases on music trackers or `t=music&artist=Radiohead&track=Airbag` for a song. Use `t=book` for ebooks and `t=search&cat=3030` for audiobooks.
- For automatic selection start at `batch=0` and follow `X-Next-Batch` only while more results are needed. The routing element lists enabled release kinds in `kinds` and the batch size in `batchSize`. Each batch searches at most three peers. Batches search specialist private trackers, general private trackers and finally public trackers. Creation order breaks ties. Batched searches reuse results for 15 seconds within a Worker isolate. After two consecutive failures all searches skip that source for 30 seconds. One request tests recovery when due. Repeated failures double the wait up to 30 minutes. Omit `batch` for a fresh search of every compatible source.
- Filter by `indexer` or comma-separated `cat` IDs. Pagination uses `offset` and `limit` (100 by default, up to 300). Results alternate between sources while preserving each source's order.
- A key that does not allow torrents receives no results.
- Check `X-Failed-Sources` for partial failures. If every source fails, the request fails.
- Follow the enclosure URL for torrents. Signed links expire after 15 minutes and can be revoked sooner. Search again for a new link. Public results may also include `magneturl`.

See the [OpenAPI contract](docs/index-protocol.json) for request parameters, response types, and error codes.

## Anynab API

[Anynab](docs/anynab.md) is a JSON protocol for any release source. NabMux serves it at `$NABMUX_URL/anynab`, over the same sources and keys as Torznab, with every release a key allows: torrents and magnets, recordings as signed HTTP files, and verified cloud shares. A client that speaks Anynab adds NabMux once, there.

```sh
curl -fsS "$NABMUX_URL/anynab/manifest"
curl -fsS -G -H "Authorization: Bearer $NABMUX_KEY" "$NABMUX_URL/anynab/releases" \
  --data-urlencode 'kind=song' --data-urlencode 'artist=Radiohead' --data-urlencode 'track=Airbag'
```

- The manifest needs no key. With a key, its `protocols` are the ones that key allows, and `searches` lists, for each kind the enabled sources supply, the parameters NabMux honours. NabMux searches by title, year, season, episode, artist, album, track and author, not by IMDb, TMDB, TVDB, MusicBrainz or ISBN identifiers.
- Searches and lookups take the key only in `Authorization: Bearer`. `protocol=torrent,http` narrows a search to those protocols within the key's, and `provider=quark,115` keeps only the cloud shares on those drives.
- Pages follow the source order of Torznab batches. Fetch `pagination.nextCursor` only while more results are needed. A cursor lasts 15 minutes. `failedSources` names the sources that failed for that page.
- Signed links expire at `expiresAt`. `GET /anynab/releases/{id}` reads the release again from its source and returns it with fresh links and current seeders and leechers, or `404` once the source no longer lists it, is switched off or is not allowed by the key.

## Advanced setup

### Music sources

Enable each public music source once. NabMux searches these catalogs anonymously. Only tracks with an available full file can be downloaded. Jamendo and SoundCloud require developer credentials. NetEase Cloud Music, QQ Music, Kuwo and Free Music Archive use CookieCloud.

**Community sources.** A daily workflow compiles the source scripts published in [pdone/lx-music-source](https://github.com/pdone/lx-music-source) into declarative rules. Each script is replayed against two full recordings in a sandbox, and only rules whose steps produce a complete audio file at the requested quality are kept. The console lists the resulting sources as community sources; they need no credentials and are opt-in. Run `node scripts/sync/lx.mjs` to refresh the snapshot in a fork. A change opens a draft pull request for review. Community sources rely on third-party services outside NabMux's control; see [ADR 0013](docs/adr/0013-lx-music-sources.md).

### Browser sync

For trackers and music platforms that use browser sessions, open **Settings → Browser sync**. Create a sync key, choose an exit, and copy the server address, UUID, and password into [CookieCloud](https://github.com/easychen/CookieCloud). Sign in on the provider's own website. Keep the browser signed in and syncing. NabMux checks each session on the selected exit and cannot renew expired sessions on its own.

### Network exits

Direct uses the Worker's network. A [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/) lets a source use a network you control. If the tunnel goes offline, that source fails without switching to Direct.

<details>
<summary>Connect a tunnel</summary>

1. Run `cloudflared` on a host in the target network and verify its connection in Cloudflare. No public hostname is required.
2. On the production Worker, add a [VPC Network binding](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/) to that tunnel and deploy the change. Name it `EXIT_HOME` for an exit called `home`. Use `EXIT_` followed by 1–32 uppercase letters, digits or underscores, starting with a letter. `EXIT_DIRECT` is reserved.
3. Refresh **Settings → Network exits** and test **home**. Select it on the indexer, then test a search and an authorized download. For IP-bound sessions, use the same network as the browser.

HTTP, local services such as a self-hosted Bitmagnet instance, and I2P require a tunnel. Choose one that can resolve and reach the site. Testing sends requests through the selected tunnel. Plain HTTP remains unencrypted beyond it.

Production upgrades through `pnpm deploy` retain existing exit bindings. No build variables are required. Previews do not copy production tunnels. Switch affected sources away from an exit before removing it. Only deploy trusted code with access to your network.

</details>

### Tracker catalog

The build verifies the archives pinned in [trackers.lock.json](trackers.lock.json). Inspect `/cardigann.json` for site IDs, source revisions, and compatibility details. A supported definition can still point to an offline site or require an account. A tracker that requests a comment, thanks, or another login requires administrator approval for each download.

<details>
<summary>Maintain a custom site definition</summary>

Add `trackers/<id>.json` using the original first URL as `origin`. For example, restrict a changed selector to one source and version.

```json
{
  "origin": "https://example.org/",
  "patches": [
    {
      "source": "Prowlarr/Indexers",
      "version": 11,
      "path": "search.rows.selector",
      "value": "table.results > tbody > tr.release"
    }
  ]
}
```

Omitting a source or version broadens the patch. Jackett uses version 0. Paths use zero-based array indexes and `null` removes a field. Use `probe` for a test query, `route` for restricted exits, `action` for approval, and `privateHash` for authenticated hash-only results. Rebuild with `node scripts/catalog.mjs` and test with synthetic fixtures.

The upstream **Tracker sync** workflow checks for changes daily. It opens a review for sensitive changes such as credential routing or new download actions. Personal forks receive the pinned catalog through **Sync fork**. To roll back, restore the previous lock file and rebuild.

</details>

## Contributing

Use Node.js 24 and pnpm 10. Create a local `.dev.vars` with `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and a separate random `MASTER_KEY` of at least 32 characters. Keep this file private.

```sh
pnpm install --frozen-lockfile
pnpm exec wrangler d1 migrations apply DB --local
pnpm build
pnpm dev
```

Run `pnpm verify` before submitting changes. Run `pnpm contract` after a Torznab or Anynab change and review the generated OpenAPI diff. Report bugs with a source ID, steps to reproduce, and expected results. Remove cookies, keys, signed URLs, and private torrents from reports.

[Product scope](spec/README.md) · [Behavior scenarios](spec/features/) · [Architecture decisions](docs/adr/) · [Release checks](spec/delivery.md)

## License and credits

NabMux is licensed under [GPL-3.0-only](LICENSE). It includes code from `saas-web-starter` and music adapters from [AirTrove](https://github.com/bonaysoft/airtrove). Thanks to [Jackett](https://github.com/Jackett/Jackett) and [Prowlarr](https://github.com/Prowlarr/Indexers) for maintaining the tracker definitions.

### PanSou

The Xunlei guest request in `server/share-xunlei.ts` adapts [PanSou’s share checker](https://github.com/fish2018/pansou/blob/221665fb2c9279f22af4684ea2d8c0c331eac1cc/service/check_service.go).

<details>
<summary>MIT License</summary>


Copyright (c) 2025 fish2018

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

</details>
