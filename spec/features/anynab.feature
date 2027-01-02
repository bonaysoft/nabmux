Feature: Search every release type through Anynab
  @anynab/manifest
  Scenario: A client learns what NabMux serves before it enters a key
    Given enabled trackers, music platforms and Telegram channels
    When a client reads the manifest without a key or with a key
    Then it sees NabMux's identity, the protocols the key allows and the enabled sources serve, and the search parameters NabMux honours for each kind
    And a kind that no enabled source can supply is absent
    And without a key it sees every protocol the enabled sources serve

  @anynab/drives
  Scenario: The manifest names the drives its shares can be on
    Given enabled sources that can return shares on cloud drives
    When a client reads the manifest
    Then it lists each drive those sources can return a share on, by the identifier NabMux uses for it and a display name
    And every share's provider and every provider a client may ask for is one of those identifiers
    And a manifest whose protocols leave out cloud shares lists no drives

  @anynab/protocol-text
  Scenario: The protocol leaves drives and sources to the addon
    When an author reads the Anynab document
    Then it names no cloud drive, and has each addon declare its drives in the manifest with an identifier and a display name, which shares and the provider parameter use
    And it defines a release's source as the place it was published, which a person can recognise and visit, named without a platform prefix and with that place's home page when known
    And its manifest example shows the declared drives

  @anynab/search-by-kind
  Scenario: Search for a work by its kind
    Given sources for films, series, music, ebooks and audiobooks
    When a client searches one kind with the title, year, season, episode, artist, album, track or author the manifest lists for it
    Then only sources able to supply that kind are contacted and each release reports the kind it was found for
    And free text without a kind searches every media kind
    And an identifier NabMux cannot search by is ignored, and a search with nothing to search for is refused

  @anynab/names
  Scenario: A client names a work by every title it knows
    Given a film that one source lists under its English title and another under its Chinese title
    When a client searches with several titles of the work, its preferred first
    Then each source is searched with each distinct title, up to three, and every release found comes back once
    And several names of an album or a song are searched the same way, while an artist or author is taken once
    And a channel asked for named drives makes at most three searches across all the titles, using the plain titles when the drive keywords would take more

  @anynab/releases
  Scenario: Every protocol in one typed answer
    Given a key that allows torrents, HTTP audio and cloud shares
    When a client searches
    Then torrents carry their magnet or torrent link with the seeders, leechers, grabs and traffic factors the site gives
    And recordings carry a signed file link with its quality, duration and expiry
    And verified cloud shares carry their provider, link, passcode, name, kind, file count and verification time
    And each release names its source and keeps the same identity when the search is repeated

  @anynab/release-id
  Scenario: A release keeps one short identity
    Given a tracker release with a long title and a magnet that lists many trackers
    When a client searches for it twice, and the tracker changes the magnet's trackers and the release's page in between
    Then every release id is at most 512 characters, and both searches give the release the same id
    And looking it up by that id returns it under the same id with the links and title the source gives now
    And the protocol document states that limit for a release's id and for the id a lookup takes

  @anynab/sources
  Scenario: Each release names the place it was published
    Given releases found in a Telegram channel, on a tracker and on a music platform
    When a client searches
    Then a channel's release names the channel by its handle with no platform prefix and links to the channel's page on t.me
    And a tracker's release names the tracker and links to its site, and a music platform's release names the platform and links to its site
    And a source that failed is named exactly as its releases name it

  @anynab/protocols
  Scenario: A key's protocols limit what Anynab returns
    Given keys that allow different protocols
    When clients search, with or without naming protocols
    Then each receives only releases of protocols its key allows and it asked for
    And no source that cannot serve those protocols is contacted

  @anynab/pages
  Scenario: A client asks more sources only while it needs them
    Given several compatible sources
    When a client follows the next cursor page by page
    Then each page searches the next sources in the order Torznab batches use, and the last page has no cursor
    And sources that failed for a page are named while the other results survive
    And a cursor from another search, or an expired one, is refused

  @anynab/providers
  Scenario: A client takes shares only from the drives it names
    Given Telegram posts that link shares on several drives and a magnet
    When a client searches with a comma-separated list of drive providers
    Then only shares on those drives are verified and returned, and a name NabMux does not know matches no share
    And magnets and other protocols come back as they would without the list
    And each channel is asked for the title plus a keyword of each named drive, and also the plain title when a drive has no keyword or torrents are wanted, falling back to the plain title beyond three searches
    And the manifest lists provider among the search parameters of the kinds that return cloud shares for the key

  @anynab/lookup
  Scenario: Refresh a release
    Given a release found by an earlier search
    When a client looks it up by its identity
    Then it receives every field the search returned, with fresh links and current values such as seeders and leechers read again from the source
    And a release its source no longer lists, or whose source is gone, switched off or not allowed by the key, is not found

  @anynab/access
  Scenario: Only client keys search
    When a request carries no key, a revoked key, a key in the URL or an unsupported protocol version
    Then searches and lookups are refused
    And the manifest stays readable without a key

  @anynab/books
  Scenario: A book source serves ebooks over http and torrent
    Given enabled book indexers that hold a work as a direct file and as a part of a torrent
    When a client searches ebooks
    Then the work comes back once per protocol, each release naming its source and kind
    And a torrent release states the file or byte range that holds the work
    And looking the release up by its id returns it with the same id and a fresh selection
    And asking for one protocol returns only that protocol
