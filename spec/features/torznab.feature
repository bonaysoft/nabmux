Feature: Search enabled indexers from one client endpoint
  @torznab/capabilities
  Scenario: Clients discover only available searches
    Given enabled and disabled indexers with different categories
    When a client requests capabilities for all or one instance
    Then it sees the available categories, modes and supported parameters

  @torznab/filter
  Scenario: Clients can page through matching titles
    Given films and episodes from multiple instances
    When a client filters by category, title, season, episode or instance
    Then only matching releases appear in stable pages without querying incompatible sources

  @torznab/delivery
  Scenario: A client can collect authorized results
    Given public and controlled private trackers and music catalogues
    When an independent client searches both trackers and a music client requests a recording
    Then a BitTorrent client can parse the authorized releases without adding downloads
    And the recording remains downloadable separately

  @torznab/diagnostics
  Scenario: Administrators understand results and access failures
    Given a client key and multiple sources
    When one source times out
    Then the other results retain source, known quality, size, seeders and action alongside a failure report
    And failure of every source returns an error and a revoked key is refused

  @torznab/intent
  Scenario: Search only sources able to supply the requested release
    Given film, series, music tracker, recording, ebook and audiobook sources
    When a client asks for one kind or incompatible categories
    Then only compatible sources are contacted and an impossible search returns no items

  @torznab/reuse
  Scenario: Avoid repeated work on the same source
    Given repeated identical searches under unchanged credentials
    When searches overlap, return empty or repeatedly fail
    Then short-lived finished results reduce calls and a failing source gets a rest
    And overlapping searches each do their own work, because one request never waits on another's
    And changed credentials and other accounts never share results

  @torznab/batches
  Scenario: A client chooses when to ask more sources
    Given several compatible sources
    When a client requests one batch at a time
    Then it can stop before contacting later sources or continue to the end

  @torznab/automatic-order
  Scenario: Search the most suitable sources first without operator choices
    Given recording catalogues, specialist and general private trackers and public trackers added in any order
    When a client searches in batches
    Then a song starts with recording catalogues and may continue to music trackers
    And other releases start with specialist private trackers before general private and public trackers
    And a batch never mixes those groups or includes a source unable to serve the requested type

  @torznab/automatic-capabilities
  Scenario: A client can skip unsupported searches
    Given enabled sources with different capabilities
    When a client reads capabilities
    Then it can tell which of movie, series, song, album, ebook and audiobook are available
    And a client asking for a single recording without batching still receives recordings only

  @torznab/protocols
  Scenario: A client searches one protocol at a time
    Given enabled torrent, music and Telegram sources
    When a client reads capabilities and searches with one protocol parameter
    Then capabilities list only the protocols the key and enabled sources allow
    And each search returns only items of that protocol and contacts no source that cannot serve it
    And a key that does not allow a protocol receives none of its results

  @torznab/recovery
  Scenario: A failing source rests while other sources stay searchable
    Given a source has failed twice in succession
    When clients repeat searches during its cooldown
    Then no upstream request reaches it and other sources still answer
    And after cooldown only one search probes recovery, backing off longer on failure and restoring service on success including no matches

  @torznab/standard-capabilities
  Scenario: A client reading only standard capabilities reaches the same conclusion
    Given any combination of enabled film, series, recording, music tracker, ebook, audiobook and Telegram sources
    When a client reads the standard search modes and categories instead of the routing kinds
    Then movie and series searches are available exactly when movies and series are routed
    And music search is available exactly when songs or albums are routed, offering quality only for recordings
    And book search is available exactly when ebooks or audiobooks are routed, with the Audiobook category listed only for audiobooks
    And a book search in the Audiobook category reaches audiobook sources, while a book search without categories still asks for ebooks only

  @torznab/standard-feed
  Scenario: A standard client can grab every torrent result
    Given a Telegram post that shares a magnet
    When a client that downloads from the enclosure searches
    Then the magnet result carries the magnet as its enclosure, as tracker results carry their torrent
