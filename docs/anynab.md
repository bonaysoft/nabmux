# Anynab

Anynab is an HTTP and JSON protocol through which a media client searches a release source. A source that speaks it is an **addon**: anyone can write one for a site, and a site can serve one itself. A client adds an addon by its URL and needs no other setup unless the addon's manifest asks for it.

Torznab and Newznab describe a release by the categories and text of a search and answer with a torrent or an NZB. Anynab carries what they cannot: a search for a known work by its public identifiers, and releases of any protocol, including a file on a web server and a share on a cloud drive, in one typed answer. Torrents are among them, so an addon need not also speak Torznab. NabMux answers both: Torznab with its torrents, for the clients of that ecosystem, and Anynab with all its releases ([ADR 0012](adr/0012-anynab.md)).

## Requests

The addon URL is the base of every path below, without a trailing slash, such as `https://nabmux.example.com/anynab`. It uses HTTPS unless it names a loopback or private host. Every response is JSON in UTF-8, and a client ignores fields it does not know, so an addon adds fields without breaking a client.

A client names the protocol version it speaks in `API-Version`, such as `API-Version: 2026-12-20`. The addon answers in that version if it lists it in its manifest, and with `400` otherwise. A request without the header is answered in the addon's latest version. This document defines version `2026-12-20`.

An addon that issues its own keys, as NabMux does, reads one from `Authorization: Bearer <key>`. An addon that keeps no accounts receives what its user configured in `Anynab-Config`, a base64url-encoded JSON object whose properties are the manifest's `config` fields, on every request. Both are headers so that a key or a password never appears in a URL, where proxies and access logs keep it. A client that sends a secret value uses HTTPS whatever the host.

An error is RFC 9457 `application/problem+json`, and a client acts on its status:

| Status | Meaning | The client |
| --- | --- | --- |
| `400` | A parameter or version the addon does not support | Does not repeat the request |
| `401` | No key, or one the addon does not accept | Asks its user to reconfigure the addon |
| `404` | A release that no longer exists | Searches again |
| `429` | Too many requests | Waits for `Retry-After` |
| `502`, `503` | Every source the search needed failed | Treats the addon as unavailable for this search |

## Manifest

`GET /manifest` describes the addon. It needs no key, so that a client can show the addon's name and settings before its user enters any.

```json
{
  "id": "com.github.bonaysoft.nabmux.3f9a1c2b7d",
  "name": "NabMux",
  "version": "1.0.0",
  "description": "Music platforms, trackers and Telegram channels",
  "homepage": "https://github.com/bonaysoft/nabmux",
  "apiVersions": ["2026-12-20"],
  "auth": "bearer",
  "config": [],
  "protocols": ["torrent", "http", "cloudshare"],
  "shares": {
    "providers": [
      { "id": "quark", "name": "Quark" },
      { "id": "aliyundrive", "name": "Aliyun Drive" }
    ]
  },
  "searches": {
    "movie": ["q", "title", "year", "provider"],
    "tv": ["q", "title", "season", "episode", "provider"],
    "album": ["q", "artist", "album"],
    "song": ["q", "artist", "track"],
    "ebook": ["q", "title", "author"],
    "audiobook": ["q", "title", "author"]
  },
  "reach": "aggregator",
  "releaseLookup": true
}
```

| Field | Meaning |
| --- | --- |
| `id` | A stable reverse-domain identifier. A client that is given the same `id` twice is looking at the same addon, whatever its URL. |
| `version` | The addon's own version, for display. |
| `apiVersions` | The protocol versions the addon answers in. |
| `auth` | `bearer` when the addon issues keys, `none` otherwise. |
| `config` | The settings a user enters, each `{ "key", "label", "type", "required", "secret", "options" }`. `type` is `string`, `number`, `boolean` or `select`. A `secret` field is stored encrypted and shown masked by the client. |
| `protocols` | The protocols of the releases the addon can return, for this key. |
| `shares` | Present only when `protocols` includes `cloudshare`. `providers` lists the cloud drives its shares can be on, each `{ "id", "name" }`: an identifier the addon chooses and keeps, and a name to show a person. The protocol lists no drives and puts no rule on an identifier's form, so two addons may name the same drive differently. |
| `searches` | For each kind the addon serves, the search parameters it honours. A kind absent from it is not served. |
| `reach` | `specialist` for a source of one kind of media, `aggregator` for one that searches many sources, `public` for a single public site. A client uses it to order its addons. |
| `releaseLookup` | Whether `GET /releases/{releaseId}` is served. |

The manifest depends on the key when the addon gives keys different access, as NabMux does with protocols. A client that keeps a manifest reads it again when its key changes and when the addon fails its checks.

## Searching

`GET /releases` searches, with these parameters:

| Parameter | Meaning |
| --- | --- |
| `kind` | `movie`, `tv`, `album`, `song`, `ebook` or `audiobook`. Required with any identifier or descriptive field. |
| `q` | Free text, as a person types it. A search may give `q` alone, without `kind`. |
| `imdbId`, `tmdbId`, `tvdbId` | The film or series. `imdbId` keeps its `tt` prefix. |
| `musicbrainzReleaseGroupId`, `musicbrainzRecordingId` | The album or the recording. |
| `isbn` | The book, as ISBN-13. |
| `title`, `year`, `season`, `episode`, `artist`, `album`, `track`, `author` | The work described in words, for an addon that cannot search by identifier. |
| `protocol` | Comma-separated protocols. The answer holds only releases of these. Without it, every protocol the key allows. |
| `provider` | Comma-separated cloud drive providers, by the `id`s the manifest declares under `shares.providers`. The answer's `cloudshare` releases are only those on these drives, and releases of other protocols are unaffected, so a client that wants shares alone also sends `protocol=cloudshare`. An addon honours it for the kinds whose `searches` list it, and a client filters shares itself where they do not. |
| `cursor` | The `pagination.nextCursor` of the previous page. |

A client sends every identifier and descriptive field it knows that the manifest lists for the kind, and the addon uses the most precise it can. The kind is part of the search because the same words name an album and a song, a film and its series, and only the client knows which it wants. An addon never guesses it from the text.

A work often has several names, such as a film's original and English titles, and a source may list it under only one of them. So wherever the manifest lists `title`, `album` or `track`, a client may give it more than once, every value a name of the same work and the client's preferred name first. The addon searches with as many of the names as it can, in that order, and answers one set of releases in which each release appears once; NabMux uses the first three distinct names. `artist` and `author` name a person rather than the work, and like the other fields take one value, so an addon reads the first of a repeated one.

```json
{
  "items": [],
  "pagination": { "nextCursor": "c2Vjb25k" },
  "failedSources": ["Example Tracker"]
}
```

The first page holds the releases of the sources the addon expects to serve the search best, and each next page those of the following sources. A client fetches the next page only while it has not found a release it accepts, so an addon that searches many sources searches only as many as the client needs. A page without `nextCursor` is the last. `failedSources` names, for display, the sources that failed for this page while others answered, by the same names as their releases' `source.name`. Each page is a new search of its sources, and a cursor stays valid for at most fifteen minutes.

## Releases

Every release has these fields, and the fields of its protocol in an object named after it:

| Field | Meaning |
| --- | --- |
| `id` | An opaque string of at most 512 characters, which a client stores and sends back but does not parse. It is the same across searches and pages for the same release, even when the release's links or details change, so a client deduplicates by it. |
| `protocol` | `torrent`, `http`, `cloudshare` or `usenet`. A client skips a release whose protocol it does not know. |
| `title` | The release's own name, such as a torrent name or a file name. |
| `kind` | The kind the addon found it for. |
| `size` | Total bytes, when known. |
| `publishedAt` | ISO 8601 UTC. |
| `source` | The place the release was published, which a person can recognise and visit, such as a tracker site, a Telegram channel, a music platform or a web site: `{ "id", "name", "url" }`. It is neither the addon nor the drive a share is on, which is `share.provider`. `id` is stable within the addon. `name` is the place's own name, with no platform prefix: a channel's title, or its `@handle` when the addon does not know the title. `url`, when known, is the place's home page, such as `https://t.me/<handle>` for a channel. An addon that is a single site may omit `source`. |
| `infoUrl` | A page about the release, for a person. |
| `subject` | The identifiers and fields of the work the addon matched it to, with the names of the search parameters, such as `{ "imdbId": "tt0944947", "season": 1, "episode": 2 }`. Absent when the addon matched it only by text. |
| `expiresAt` | When its links stop working. A client that needs them later calls `GET /releases/{releaseId}`, or searches again when `releaseLookup` is false. |
| `requiresAction` | `thanks`, `comment` or `login` when the site requires that of a person before it serves the release. |

| Protocol | Object | Fields |
| --- | --- | --- |
| `torrent` | `torrent` | `magnetUri` or `torrentUrl` (at least one), `infoHash`, `seeders`, `leechers`, `grabs`, `files`, `downloadFactor`, `uploadFactor`, `minimumRatio`, `minimumSeedSeconds`, `selection` |
| `http` | `file` | `url`, `contentType`, `fileName`, `quality` (`lossless`, `high` or `standard`), `bitrate`, `durationMs` |
| `cloudshare` | `share` | `provider`, `url`, `passcode`, `name`, `shareKind` (`file`, `folder` or `collection`), `files`, `verifiedAt` |
| `usenet` | `nzb` | `url`, `grabs`, `group`, `poster`, `files` |

A `downloadFactor` of `0` is freeleech, and an `uploadFactor` of `2` double upload credit. A `file.url` is fetched without the addon's key: it carries its own authorization, expires at `expiresAt`, and names the file in `Content-Disposition`. A share's `provider` is the drive it lives on, as one of the `id`s the manifest declares under `shares.providers`, and the addon has confirmed at search time that the share's root listing is readable and not empty.

A torrent release may also carry `selection`, naming the part of the torrent that holds the work: `{ "type": "file", "fileIndex", "md5", "fileName" }` is one file of the torrent, and `{ "type": "range", "offset", "length", "offsetBase", "archive", "headerLength", "fileIndex", "filePath", "fileName", "md5" }` is a byte range of an archive the torrent holds, where `offsetBase` is `file` or `torrent` and says what `offset` counts from. A field a client does not need may be absent, and a client that does not know `selection` treats the release as the whole torrent, so an addon gives a work it can only reach inside an archive a release only when it can state the range.

`GET /releases/{releaseId}` takes a release's `id`, so `{releaseId}` is at most 512 characters before percent-encoding, and returns that release as `GET /releases` would return it now: every field, with fresh links and current values such as seeders and leechers, read again from its source when the addon does not hold them. It answers `404` when the source no longer has the release.

## What a client trusts

A client treats an addon's answers as input from a stranger, because anyone can publish an addon. It validates them against this document and caps their size and time. It fetches a `torrentUrl`, `file.url` or `nzb.url` only when it resolves to a public address, unless its user marked the addon as trusted, so that an addon cannot reach into the network the client runs in. It keeps a `passcode` out of logs and shows it only to a person who may take the share, and it does the same with every `secret` config value.
