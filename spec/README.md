# Product scope

NabMux is a self-hosted, unified indexer for people who run their own media services. It searches music platforms, public BitTorrent trackers, private trackers and public Telegram channels together, and answers in two protocols over the same sources and client keys ([ADR 0012](../docs/adr/0012-anynab.md)). Its Torznab endpoint gives Lidarr, Sonarr, Radarr, Prowlarr and other Torznab clients the torrents and magnets the administrator's accounts may retrieve. Its [Anynab](../docs/anynab.md) endpoint gives a client that speaks it every release, including recordings as signed HTTP files and verified cloud shares. It runs on Cloudflare Workers and works independently of AirTrove and AirMeta.

Music platforms and trackers are the same thing to the administrator: an indexer. Each indexer has a name, an on/off switch, a network exit and, where its site needs one, an account. The administrator adds indexers, signs in to sites through browser sync or by entering the credentials a site names, turns indexers on and off, chooses exits and issues one key per client. The console opens on an overview of what is left to set up and which enabled indexers cannot search right now.

## What clients can collect

- **Music.** 13 first-party providers, plus compiled community sources from LX Music scripts, each able to deliver a full recording, through Anynab. Migu, Qianqian, 5sing and NetEase need a network exit in mainland China; NetEase recordings then download straight from its CDN. A result the account may not retrieve is never offered. NetEase and QQ Music offer a recording only at the qualities the connected account may retrieve, and NetEase, QQ Music and Kuwo check the account's rights again at retrieval. Community sources are labelled, opt-in, need no credentials and are refreshed by a daily workflow. See the [individual access checks](delivery.md#music-source-checks).
- **Public trackers.** The pinned Jackett and Prowlarr definitions cover the public sites in the [current inventory](../trackers.lock.json). Public HTTPS trackers use Direct. HTTP, local and I2P origins require a site-specific exit.
- **Private trackers.** The same inventory counts private and semi-private sites. Sessions and credentials stay on the server.
- **Telegram channels.** Public channels supply magnets to both protocols and verified cloud shares to Anynab.
- **Client handoff.** Torznab search supports category filters, movies, TV episodes, music and books. Anynab searches by the kind of work and pages through sources in the order Torznab batches use. A client can compare size, date and peer counts when the site supplies them.

## What it does not do

- It does not download. Transfers and queues belong to the client's downloader.
- It does not manage a library or match metadata.
- It does not keep sessions alive on its own. A site signed in through browser sync stays signed in only while the browser keeps syncing.
- It serves one administrator. The administrator username identifies the only operator. Password and OIDC sign-in are independent options. The OIDC subject must exactly match that username. Until configured, the console is locked. Other accounts cannot manage it, and clients can only search and collect.

See the [release checks](delivery.md) for versions, migration behavior, client evidence and reproduction steps.
