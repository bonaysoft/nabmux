# 0013 Compiled LX Music community sources

Status: accepted

## Context

The [LX Music](https://github.com/lyswhut/lx-music-desktop) community publishes custom source scripts that resolve playback URLs for NetEase, QQ Music, Kuwo, Kugou and Migu. The [pdone/lx-music-source](https://github.com/pdone/lx-music-source) repository collects them and checks their hosts daily. These scripts are JavaScript programs written for the Electron client's `globalThis.lx` host. They call third-party HTTP APIs, often with server-issued tokens, and change frequently.

Cloudflare Workers cannot evaluate arbitrary JavaScript at runtime, and executing unreviewed community code in the Worker would expose its network and credentials. NabMux previously promised in [delivery](../delivery.md#music-source-checks) not to use third-party unlock services, and only lists sources that deliver a full recording.

## Decision

NabMux offers community LX sources as a separate, explicitly labelled kind of music source, behind an opt-in indexer. The administrator adds a community source like any other indexer; it has no credentials and is not enabled by default.

A scheduled workflow pins the `pdone/lx-music-source` revision, downloads each `latest.js`, and compiles it offline in a Node `vm` host that mimics the LX API. It runs every declared platform and quality with two known full recordings, observes the HTTP requests and the returned audio URL, and derives a declarative rule made of URL templates, placeholders, response references and an audio template. A rule is kept only when replaying it with fresh random values and both probe tracks yields an audio file whose magic bytes, media type, byte length and bitrate match the requested quality. Rules that cannot be expressed declaratively, or whose verification fails, are dropped. The compiled snapshot records the upstream revision, script digests, request hosts and rules in `shared/lx-sources.json`.

The Worker executes only the recorded declarative steps. Templates fill track fields (`songmid`, `name`, `singer`, `albumName`, `interval`, `source` and the platform's quality hash) and values read from earlier step responses such as a token. Each rule records the hosts it uses, and `musicFetch` allows them only for community rules; the existing exit routing still applies. Audio is probed with a byte range, following redirects to the final file, and returned as a signed recording through the normal delivery path. Kugou has no standalone NabMux catalogue; the community definition searches Kugou directly and resolves its per-quality hashes from the song detail endpoint.

The daily workflow writes the snapshot and the updated protocol contract and opens a draft pull request when they change. A pending draft blocks new automation. Verification runs on the candidate revision through the existing check workflow. A person reviews the compiled hosts and rules before merging.

## Consequences

Community sources add coverage for tracks and qualities the direct platform adapters cannot offer, at the cost of relying on third-party services whose availability, quality and legality are outside NabMux's control. A change to a source script or its upstream API can drop rules on the next sync; previously compiled rules remain in the snapshot until a new snapshot replaces them. The compiled rules pin request hosts and HTTP origins, so review is required before deployment. The delivery policy exception is limited to these labelled community sources; first-party adapters remain unchanged.
