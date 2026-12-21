Feature: Choose a music catalogue by its capabilities
  @music-1/download-only
  Scenario: Offer only sources that deliver recordings
    Given the music sources in the console
    When an administrator adds a music indexer
    Then every source offered can deliver a full recording, signed in where the source requires it
    And sources that only search or offer previews, encrypted streams or video are not offered, and saved instances of them are removed

  @music-1/mainland
  Scenario: Download full recordings from mainland China sources without an account
    Given a Migu, Qianqian or 5sing indexer on a network exit in mainland China
    When an administrator searches it
    Then only recordings the source releases in full without an account are offered
    And a download is delivered only when the file is the complete recording the source describes

  @music-1/catalogues
  Scenario: Search with one of the music platforms
    Given an administrator chooses a platform and its own network exit
    When they supply any required credentials and search
    Then results retain that instance and the platform's recording identity
    And the original three platforms retain their quality choices and sign in through browser sync

  @music-1/authorization
  Scenario: Retrieve only a full recording at an offered quality
    Given a recording found in one catalogue
    When the listener selects a quality
    Then only a download authorized by that catalogue can be retrieved
    And preview clips, web pages and restricted recordings are excluded from search results

  @music-1/evidence
  Scenario: Distinguish an upstream failure from an empty catalogue
    Given a platform requires credentials or its service fails
    When a listener searches that platform
    Then the failure is reported without querying a different catalogue
    And the verification record distinguishes live checks from fixture tests
