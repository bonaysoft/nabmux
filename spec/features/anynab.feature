Feature: Search every release type through Anynab
  @anynab/manifest
  Scenario: A client learns what NabMux serves before it enters a key
    Given enabled trackers, music platforms and Telegram channels
    When a client reads the manifest without a key or with a key
    Then it sees NabMux's identity, the protocols the key allows and the enabled sources serve, and the search parameters NabMux honours for each kind
    And a kind that no enabled source can supply is absent
    And without a key it sees every protocol the enabled sources serve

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
