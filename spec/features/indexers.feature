Feature: Manage saved indexers
  @indexers/add
  Scenario: Start with an empty catalogue
    Given a new installation with no indexers
    When an administrator filters the directory by name or type and chooses a platform that cannot sign in through browser sync
    Then they can select an exit, optionally supply its key or token, test and save it across reloads
    And no search runs before configuration and neither cancellation nor a failed test creates an indexer

  @indexers/search
  Scenario: Retrieve from one selected indexer
    Given a tested music indexer
    When a listener selects it in the console
    Then only that indexer participates and its signed link delivers authorized full audio

  @indexers/manage
  Scenario: Manage an independent instance
    Given two indexers on one platform
    When an administrator disables, enables or confirms removal of one
    Then disabling or removing it stops its searches and revokes old links without affecting the other

  @indexers/toggle
  Scenario: Turn any indexer on or off from the list
    Given indexers added by hand and by browser sync
    When an administrator switches one off or on in the indexer list
    Then it stops or resumes searching at once without opening its settings
    And an indexer added by browser sync that was switched off stays off through later syncs while its session keeps refreshing

  @indexers/credentials
  Scenario: Enter each credential by name
    Given a platform or site that signs in with a key, token or account rather than browser sync
    When an administrator adds or reconnects it
    Then they fill in each credential the platform names and never paste raw account data

  @indexers/upgrade
  Scenario: Preserve an existing installation
    Given an installation with implicit catalogues, accounts, client keys and exits
    When the upgrade runs more than once
    Then all three platforms retain their old query semantics and private settings without revealing secrets
    And removed indexers stay removed

  @indexers/recommendations
  Scenario: Choose recommended public trackers
    Given an administrator browsing public trackers
    When they select recommendations and refine the selection across searches
    Then only selected sites are tested and enabled
    And the administrator can retry failed sites without adding successful ones again

  @indexers/unique
  Scenario: Manage a tracker already in use
    Given a saved tracker, including one that is turned off
    When the administrator finds the site in the directory
    Then they can manage or resume it without adding another copy
    And simultaneous requests cannot add a second copy on the same exit

  @indexers/accounts
  Scenario: Choose the sign-in method by music platform
    Given platforms with and without CookieCloud support
    When the administrator opens Music
    Then platforms with CookieCloud receive accounts only by sync and key-based platforms offer manual setup
    And a new account leaves other accounts on the platform independently manageable

  @indexers/public-music
  Scenario: Enable an anonymous music source once
    Given a music source that accepts no account
    When the administrator enables it
    Then it has a single entry with no account form
    And disabling it keeps that entry available for reactivation

  @indexers/named-by-platform
  Scenario: An indexer is known by its platform
    Given indexers added by hand and by browser sync
    When an administrator adds, lists, searches or manages one
    Then it is labelled by its platform's name, with its account and exit where they tell instances apart
    And nothing asks for a name or offers to change one

  @indexers/by-platform
  Scenario: Instances of one platform are listed together
    Given two accounts or two exits on one platform
    When the administrator opens the indexer list
    Then the platform appears once with each instance under it
    And each instance keeps its own state, account, exit, switch and settings
