Feature: Find music and retrieve an authorized full recording
  @music/private
  Scenario: Private installation
    Given a fresh installation
    When an unauthenticated visitor asks for sources or search results
    Then no private records or media links are returned

  @music/connect
  Scenario: Connect a provider
    Given an authorized administrator
    When a provider account arrives through browser sync or a provider key is supplied
    Then its connection state is visible without exposing credentials

  @music/search
  Scenario: Search music
    Given a configured music source
    When a client searches by title or known source track
    Then it receives Anynab releases with stable identities and signed file links
    And each recording is offered once per quality as an HTTP release whose title names its format

  @music/search-retrievable
  Scenario: Offer only what the connected account can retrieve
    Given a connected account that cannot retrieve some recordings in full
    When a client searches for music
    Then only the recordings that account can retrieve in full are offered as releases
    And each is offered only at the qualities it can be retrieved in

  @music/retrieve
  Scenario: Retrieve music
    Given an available full track
    When a client follows its signed download link
    Then it receives the authorized audio without provider credentials
    And the file carries the recording's title, artists, album, position and cover in its tags
    And any standards-conforming client saves it under the recording's exact title, whatever characters the title holds
    And invalid grants and preview-only tracks are refused
    And a platform that blocks access only for a while gets a retryable answer rather than a refusal

  @music/federated
  Scenario: Search across independent catalogues
    Given NetEase, QQ Music and Kuwo share some titles and track numbers
    When a client searches for a title
    Then the results identify the provider and preserve each provider's ranking
    And the console's source filter narrows the results to one provider
    And a failed provider leaves the other results available

  @music/boundary
  Scenario: Index clients can search and download only
    Given an index access key
    When a client tries to import accounts or list private playlists
    Then no such public operation is available

  @music/admin
  Scenario: Admin console
    Given an authorized administrator
    When they search the catalogue and inspect a source
    Then they can download a result and configure the client connection

  @music/selection
  Scenario: Resolve a recording at the selected quality
    Given a listener has found a recording
    When they choose its quality and request a download
    Then a fresh link opens for that recording or the reason it cannot be retrieved is shown

  @music/egress
  Scenario: Route a source through a chosen network
    Given a Cloudflare Tunnel bound as EXIT_HOME without build variables
    And home appears automatically in Network exits
    When the administrator tests that exit and assigns it to an audio source
    Then the provider's login, search, authorization and file checks use that exit, and so does its download, except a provider whose signed recording files are served to any network, such as NetEase, which downloads them and its covers directly and says so beside its exit
    And simultaneous searches of other providers keep their own routes
    And a refreshed sign-in preserves the chosen network
    And a missing or failed tunnel never falls back to a direct connection
    And a connection to the exit that never completes its handshake is attempted once more through the same exit
    And only the administrator can change routing or probe a configured exit
