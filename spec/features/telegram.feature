Feature: Search public Telegram channels from NabMux

  @telegram/configure
  Scenario: Configure channels
    Given an administrator enters a valid public channel username
    When they save it without a keyword, a Telegram request or a provider check
    Then the administrator can save, test, disable, enable and remove that channel independently
    And invalid and duplicate names cannot create new channels

  @telegram/clients
  Scenario: Client delivery choices
    Given the administrator creates a key with a selection of torrent, HTTP audio and cloud share results
    Then capabilities and searches respect that selection, including explicit indexer searches
    And existing keys and default new keys receive torrents and audio only

  @telegram/videos
  Scenario: Find videos
    When the administrator or a compatible client searches for a movie or series by title
    Then matching public posts yield separate results for distinct shares and magnets
    And Torznab reports the share provider, link, optional passcode and stable identity without a torrent enclosure
    And the console offers the share link and identifies its provider

  @telegram/reliability
  Scenario: Reliable results
    Given several selected channels publish the same link or one channel fails
    When a client searches
    Then duplicate links appear once in the response and healthy results survive a channel failure
    And a failed channel is reported separately from an empty search

  @telegram/verified
  Scenario: Only confirmed shares appear
    When a client or the console searches public channels
    Then a cloud share appears only after its provider confirms access to a nonempty listing
    And expired, empty, locked, unreachable and inconclusive shares are excluded even on repeated searches
    And a rejected share does not suppress a working result or magnet

  @telegram/directory
  Scenario: Refresh public channel suggestions
    When maintainers synchronize the PanSou channel list
    Then the console offers a deduplicated list of valid public usernames without contacting PanSou at runtime
    And an unavailable or malformed upstream cannot erase the working list

  @telegram/bulk
  Scenario: Add selected channels together
    When an administrator selects all suggested channels and adds them
    Then every new channel is enabled without a network probe regardless of its posts or drive types
    And already configured channels are skipped
    And progress and failures are shown separately so failed channels can be retried
    And manual channel setup stays available

  @telegram/coverage
  Scenario: Search all configured channels
    Given channels with empty posts, unfamiliar services and known providers
    When a client searches with a title
    Then every enabled channel is queried independently of the storage services it uses
    And an unavailable channel or batch cannot hide verified results from other channels
    And the console reports channel reachability separately from share availability

  @telegram/drives
  Scenario: Search all eleven drives
    Given matching Telegram posts with Tianyi, China Mobile, UC, Xunlei, PikPak and Guangya public shares
    When a client searches with cloud share delivery enabled
    Then each supported link retains its provider, stable identity, usable URL and extraction code
    And only a readable nonempty file or folder listing qualifies, including for protected shares
    And invalid codes, expired or blocked shares, unknown responses and lookalike domains are excluded
    And the original five providers and magnets keep their existing behavior

  @telegram/providers
  Scenario: Search only the drives a client wants
    Given a client sends a comma-separated provider list with a cloud share search
    When NabMux searches public channels
    Then only shares on those drives are verified and returned, and unknown names are ignored
    And each channel is asked for the title plus a keyword of a wanted drive, while posts still match on the title alone
    And a drive without a reliable keyword, or more than three searches, falls back to the plain title search
    And torrents and magnets, and a search without the list, keep their existing behavior
    And capabilities list provider among the supported parameters

  @telegram/year
  Scenario: A year in the search
    Given a client searches for "<title> <year>"
    When NabMux searches public channels
    Then each channel is asked for the title alone
    And a post matches when it carries that year in any brackets or punctuation, or carries no year at all
    And a post that carries only a different year is excluded

  @telegram/metadata
  Scenario: Report only verified share metadata
    Given readable cloud shares with full, partial or unavailable metadata
    When a client searches through Torznab or the console
    Then results keep their Telegram title, stable identity, link and optional code
    And the share name, size in bytes, file count, kind and expiry are included when established by the provider
    And a fresh verification time is included on every search without mutating cached candidates
    And unknown totals and incomplete page sizes are omitted, including for folders
    And torrents and magnets are unchanged

  @telegram/quality
  Scenario: Name a share's quality from its files
    Given a readable cloud share whose Telegram title gives no resolution, source, HDR or codec
    And its listing holds a video file whose name gives them
    When a client searches through Torznab or the console
    Then the result's title gains the quality the largest video file names, after the Telegram title
    And the result reports that file's name
    And quality the Telegram title already gives is kept, and a share whose files name no quality keeps its title

  @telegram/xunlei
  Scenario: Confirm public Xunlei shares
    When a Telegram post links to a public Xunlei share
    Then a readable active listing with a file or folder identifier is returned with its metadata
    And verification uses HTTP through the configured exit without a browser
    And incorrect codes, challenges, expired, blocked or empty shares do not qualify

  @telegram/source-page
  Scenario: Open the post a result came from
    Given a public channel post that links a cloud share or a magnet
    When a client searches through Torznab or the console
    Then each result names the public post as its source page, the same way tracker results name their details page
    And a result whose post cannot be identified names no source page
