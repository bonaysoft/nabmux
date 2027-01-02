# Release checks · 2026-12-16

Baseline `d23d400`. The numbers below describe specific upstream responses and pinned definitions. Site availability, permissions and search rankings can change.

## Compatibility at `2242338`

| Source | Definitions | Parsed | Compiled versions | Distinct compatible sites | Live evidence |
| --- | ---: | ---: | ---: | ---: | --- |
| Jackett/Jackett `41885e31d1bb` | 592 | 592 | 592 | 592 | LinuxTracker HTML |
| Prowlarr/Indexers `84efb4528e41` | 587 | 587 | 587 | 586 | Internet Archive v11 JSON |
| Combined | 1,179 | 1,179 | 1,179 | 594 | 2 public, 0 private |

The directory groups 594 site IDs, retaining 585 alternate versions. The compiled versions comprise 166 public, 118 semi-private and 895 private definitions for 86, 60 and 448 sites respectively. Fifteen sites require a dedicated exit and twelve need an interactive approval. One requires both. Controlled responses exercise the pinned OurBits and 0dayfiles API definitions through Torznab and HDSky POST delivery. Testing an HTTP, local or I2P site requires an explicit tunnel selection. Saving still requires a successful probe. See the [current lock](../trackers.lock.json) for updated counts.

[Music checks](#music-source-checks) cover 28 adapters against fixtures. At `3b2ad27`, 14 returned local live results and 15 returned preview results. Kugou succeeded only on preview (30). Migu, Bilibili audio and 5sing failed their preview probes (409). Ten lacked credentials. Of the 15, three refused anonymous retrieval, eight offered no authorized file and four delivered complete files. Preview playback durations were 277.80 s (Audius), 249.72 s (ccMixter), 60.696 s (Commons) and 172.02 s (OpenGameArt). Byte counts matched the local table.

## Native tracker coverage

Compared the 594 site IDs in [the pinned catalog](../trackers.lock.json) with [Jackett's C# definitions at 2781f75](https://github.com/Jackett/Jackett/tree/2781f752686cf00a6dcbe9ffdf0149ee6045b10a/src/Jackett.Common/Indexers/Definitions) and [Prowlarr's C# definitions at c7e3205](https://github.com/Prowlarr/Prowlarr/tree/c7e320583bcf035dc2ab5ea4456dd14e7d6deea9/src/NzbDrone.Core/Indexers/Definitions). The Prowlarr application and its YAML repository have separate histories.

All 1,179 pinned YAML versions compiled. Counting named torrent sites in the two applications gave 64 for Jackett and 49 for Prowlarr, with 47 in both. Matching names, site IDs and hosts across the two catalogs removed BrasilTracker, already supplied by Prowlarr YAML. NabMux implements these **65 additional sites** in [server/native](../server/native). They appear in the same picker as the 594 YAML sites. Each instance needs a successful search before it can be saved.

| Where the implementation lives | Count | Sites missing from the pinned catalog |
| --- | ---: | --- |
| Both applications | 47 | AlphaRatio, AniDUB, AnimeBytes, AnimeZ, AvistaZ, BIT-HDTV, BakaBT, Beyond-HD, BroadcasTheNet, BrokenStones, CinemaZ, DICMusic, DesiGaane, ExoticaZ, FileList, GazelleGames, GreatPosterWall, HDBits, IPTorrents, ImmortalSeed, Knaben, Libble, M-Team TP, MyAnonamouse, Nebulance, NorBits, Orpheus, PassThePopcorn, PiXELHD, PreToMe, PrivateHD, Redacted, RetroFlix, RuTracker.org, SceneHD, Secret Cinema, Shazbat, Speed.cd, SpeedApp, SubsPlease, Toloka.to, Torrent-Syndikat, TorrentBytes, TorrentDay, Torrents.csv, UniOtaku, XSpeeds |
| Jackett only | 16 | 1TamilMV, Anilibria, AudioBook Bay, BigBBS, Crumbs, DivxTotal, DonTorrent, EpubLibre, Erai-Raws, HDRTorrent, LostFilm.tv, MejorTorrent, RevoPeers, Simurg, TV Store, Torrent Network |
| Prowlarr only | 2 | Anidex, RevolutionTT |

Count one site per concrete definition, excluding classes marked obsolete, generic protocols, feeds, Usenet and the local Magnetico DHT service. Merge aliases such as FileList.io and FileList, SpeedApp.io and SpeedApp, and names with API suffixes. Keep RuTracker.org separate from RuTracker.RU.

Of these 65 sites, 18 inherit one of three [Jackett base classes](https://github.com/Jackett/Jackett/tree/2781f752686cf00a6dcbe9ffdf0149ee6045b10a/src/Jackett.Common/Indexers/Definitions/Abstract). NabMux shares search and delivery logic within each family.

- **Gazelle (11)** — AlphaRatio, BrokenStones, Crumbs, DICMusic, DesiGaane, GazelleGames, GreatPosterWall, Orpheus, Redacted, Secret Cinema and Simurg.
- **AvistaZ (5)** — AnimeZ, AvistaZ, CinemaZ, ExoticaZ and PrivateHD.
- **SpeedApp (2)** — RetroFlix and SpeedApp.

The remaining 47 use site-specific queries and parsers with shared code for common response formats. ImmortalSeed and XSpeeds share a table parser, as do TorrentBytes and RevolutionTT. Authenticated requests use the configured exit. Each operation keeps cookies scoped to their origin. Private download links are sealed and expire after 15 minutes.

**Verification scope.** Synthetic fixtures cover the inventory, request formats, parsing, credential isolation and delivery. Local metadata checks returned magnets from Torrents.csv and Knaben for `Ubuntu`, a magnet from SubsPlease for `One Piece`, and a torrent URL from Anilibria for `One Piece`. These checks stopped before download. Live availability varies. Private sites have not been tested with real accounts. Some trackers only expose recent releases, including Erai-Raws via RSS. Searches use bounded pages and detail requests. A tracker that changes domains or sends a download to an unrecognized host requires a reviewed adapter update.

## Client evidence

- Public preview at `e16f026` delivered a LinuxTracker magnet and a 2,282-byte Internet Archive torrent. Deleting the instances invalidated links (410).
- An isolated cloud check at `6ffe351` used three instances on two controlled exits with form and Cookie sessions. Expired and revoked tickets returned 410, mismatched credentials 401 and a cross-origin redirect 502 with no outbound follow. This exercised session handling without external PT credentials.
- In an independent cloud check at `0c1ab7e`, Python `torznab 0.2.1` searched Ubuntu across LinuxTracker (25 releases) and a controlled private tracker (one). `libtorrent 2.1.3` parsed the public magnet and signed private torrent without starting a transfer. Four episode matches paged consistently. Audio matched byte for byte. One timeout left other results available, total failure returned 502 and key revocation returned 401.

## Repeat the checks

1. With Node 24 and pnpm 10, run `pnpm install --frozen-lockfile`, `pnpm verify`, then `pnpm contract && git diff --exit-code -- docs/index-protocol.json`. The build checks both pinned archives. Compare the full revisions and digests in `/cardigann.json`. Run `pnpm exec vitest run -t 'delivery/|indexers/upgrade|torznab/|private-trackers/'` for the focused tests after the build.
2. Use isolated data. The Worker tests run the migrations in memory with controlled upstreams. A fresh installation starts empty. A pre-indexer database without the fresh-install marker retains the client key and the IDs `netease`, `qqmusic` and `kuwo` after migration 0003. Check the existing encrypted account and exit, repeat migration and verify that deleted entries stay deleted. New instances receive their own IDs.
3. On a test deployment, at desktop width and 375 px, check the directory, test before saving, rename and toggle an instance, and check that management and result actions fit. Use Direct for public sites. Use only authorized test accounts and controlled exits for private checks. Verify the selected account and exit after editing.
4. Create a disposable key. Follow the [Torznab interface](../README.md#torznab-api) to check caps, search Ubuntu, filter by category 4020, then search Big Buck Bunny in 2000. With a controlled private result, parse the magnet with `libtorrent.parse_magnet_uri` and the signed file with `libtorrent.torrent_info`. Keep the client out of a download session. Search OpenGameArt for love through the [Anynab interface](../README.md#anynab-api), follow the release's `file.url` without the key and compare its length and playback duration.
5. Revoke the key and expect 401 on caps. Remove only the instances created for this run, confirm old links return 410 and compare the remaining list with the starting list. Discard temporary files and callbacks. Keep credentials, signed URLs, raw torrents and upstream rules out of reports.

## Catalogue references

QQ Music uses the existing desktop client and the public song suggestion format used by [QQMusicApi](https://github.com/jsososo/QQMusicApi). Kuwo uses the public catalogue parameters used by [LX Music](https://github.com/lyswhut/lx-music-desktop). These lookups run directly in the Worker.

## Music source checks

A music source is listed only when it can deliver a full recording. Sources that could only search, or offered only previews, encrypted streams or video, were removed, and saved instances of them are deleted on upgrade. Each saved instance has its own login, network exit and recording IDs. A result whose recording the account may not retrieve is still shown in the console. These have no signed link and produce no Anynab release. For the new providers only an explicit download or licensed original is eligible. The server checks the host at every redirect, file signature, media type and byte count on the selected exit. An original is streamed unchanged with its existing tags. MP3 and Ogg use the standard tier, WAV and FLAC the lossless tier. The release title labels the actual format. NetEase and QQ Music read the account's rights during the search and list only what it may retrieve. All three original providers authorize again at retrieval time.

For an account import, supply a JSON object using the exact fields below. Tokens and cookies belong to the operator and are never shared between instances. The [musicdl source list](https://github.com/CharlesPikachu/musicdl/tree/e204b2e/musicdl/modules/sources) informed the choice of catalogues. The first-party adapters do not use third-party unlock services. Community sources compiled from [LX Music](https://github.com/lyswhut/lx-music-desktop) scripts are a separate, explicitly labelled kind of source that the administrator opts into per source. The daily sync in [ADR 0013](../docs/adr/0013-lx-music-sources.md) keeps only rules that replay against two full recordings, and the Worker executes only the compiled declarative requests.

### Local Worker with live upstreams, 2026-12-16

These are observations from a local D1 installation, not preview or production certification. Each row used the console's test endpoint, then save and search when the test passed. Queries were 晴天 for the first three, free download for Audius, piano for Commons and love elsewhere. Counts are returned recordings. A missing credential stopped the test before a live request. No paid account, region override or DRM decryption was used.

| Platform | Search and credentials | Quality and download evidence |
| --- | --- | --- |
| NetEase | 30, anonymous | Standard, exhigh, lossless and hires returned 409 on the first result |
| QQ Music | 4, anonymous | Same four refusals, account needed |
| Kuwo | 12, anonymous | Standard returned 409, account needed |
| Audius | 30, ungated downloadable tracks only | PWJAa3X, standard MP3, 11,118,676 bytes, 277.84 s vs 277 s |
| Jamendo | clientId missing, 409 | Pending [download permission](https://developer.jamendo.com/v3.0/tracks) and file check |
| ccMixter | 1 licensed file matched the detail response | 71334, standard MP3, 5,999,011 bytes, 249.76 s vs 250 s |
| Free Music Archive | 20 anonymous results, optional cookie | Public download redirects to login, signed-in download pending |
| Wikimedia Commons | 5 results, original audio and license required | 166673777, lossless WAV, 11,653,710 bytes, 60.696 s vs 60.696 s. Earlier request hit 429 |
| OpenGameArt | 5 detail pages, original files only | love-theme, standard Ogg Vorbis, 2,850,096 bytes, 172.01 s. No catalogue duration |
| SoundCloud | token missing, 409 | Pending playable and downloadable flags plus download endpoint |

### Mainland China sources

Migu, Qianqian and 5sing serve full recordings without an account, but only to a mainland China network. Give each of these instances a network exit in mainland China. From elsewhere their searches return nothing or their files are refused. Each source checks the file again at download time.

- **Migu** lists recordings that have its 128 kbps MP3. The file must match the song's length.
- **Qianqian** lists only songs that are not member-only, in 320 kbps MP3. The file must match the size Qianqian reports and the song's length.
- **5sing** lists original songs, covers and accompaniments with the best MP3 the singer uploaded. Its search is plain HTTP, so an exit allows plain HTTP for that host alone. Song files use HTTPS.

NetEase also refuses most licensed recordings to networks outside mainland China, so give it a mainland exit too. Its signed recording files come from its CDN, which serves any network quickly, so those files download directly while sign-in, search and links use the exit. Links issued to a mainland exit name mainland CDN nodes (`m704`, `m804`), which often time out from abroad, so a recording is fetched from the matching overseas edge (`m701`, `m801`), which serves the same signed path. Covers come from the same CDN directly. A connection to an exit that never completes its handshake is attempted once more through the same exit; the mainland exit failed about one handshake in ten on 2026-12-16. Measured on production on 2026-12-16 with 20 lossless recordings: on Direct 1 downloaded and 19 were refused or failed; with every byte through the mainland tunnel, transfers ran at about 200 KB/s and 4 of 19 then 5 of 12 failed with tunnel handshake timeouts. On Direct with a signed-in account, NetEase flagged the Cloudflare network as risky (`-460`) after two searches on 2026-12-17, so search lists recordings whose download it then blocks; that block answers 503 with `Retry-After`, not 409.

Kugou and Bodian are not offered. Kugou releases mainstream songs only to VIP accounts. Bodian finds nothing without its app's account. Neither path could be verified.

Preview through a mainland China tunnel, 2026-12-17. Each source was added on that exit, searched for 晴天, and the first result downloaded in full through its signed link. Sizes include the tags NabMux writes.

| Platform | Search | Download evidence |
| --- | --- | --- |
| Migu | 20 results, all with a link | 晴天 by 周杰伦, MP3, 4,317,385 bytes from a 4,317,311-byte file |
| Qianqian | 5 results that are not member-only | 晴れの日(晴天), 320 kbps MP3, 11,984,976 bytes from an 11,984,884-byte file |
| 5sing | 10 results | fc-15622111, MP3, 10,462,666 bytes from a 10,462,607-byte file |

For each successful download the local Worker returned HTTP 200 through the signed file route. The complete response length matched Content-Length and music-metadata parsed the codec and duration. Fixture tests cover all 13 source shapes and isolated exits. They do not establish live access for rows marked pending.
