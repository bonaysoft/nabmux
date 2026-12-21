# 0012 Torznab carries torrents, Anynab carries every release

Status: Accepted. It supersedes the delivery of recordings on Torznab in [0002](0002-torznab.md), the `protocols` declaration of [0009](0009-search-routing.md) and the share items of [0011](0011-telegram.md).

## Context

NabMux delivered recordings and cloud shares as Torznab items with attributes of its own. No Torznab client but AirTrove reads them: Lidarr hands an enclosure to a torrent client, and a share item reaches only a key that opted into it. Each new release type and each search detail Torznab cannot express, such as which of an album and a song is wanted, became another attribute that only one client understood. Reaching a music platform or a Telegram channel also meant deploying NabMux, when a site could serve its own releases.

## Decision

NabMux serves two protocols over the same sources and keys. Its Torznab feed returns torrents only, for the clients of that ecosystem. [Anynab](../anynab.md) returns every release, torrents included, and is the protocol NabMux's own extensions move to. Anynab is defined apart from NabMux's code, so that a site or a community member can serve it as an addon without running NabMux.

## Consequences

Recordings and shares leave the Torznab feed, and the routing element keeps only what torrent clients use, its kinds and batches. A client of either kind reads the same sources through one key, so a client that speaks Anynab adds NabMux once, through Anynab. A change to Anynab is a change to a public protocol: it adds fields, and a field that changes meaning needs a new `API-Version`.
