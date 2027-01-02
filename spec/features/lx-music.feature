Feature: Offer compiled LX Music community sources

  @lx-music/metadata
  Scenario: Read upstream source metadata
    When maintainers synchronize the LX Music source list
    Then each source keeps its upstream name, version, author and homepage
    And archived and site-only directories are ignored

  @lx-music/templates
  Scenario: Fill rule templates from track fields and responses
    Given a compiled rule with input, response and volatile placeholders
    When the Worker renders a request for a track
    Then track fields are encoded for URLs and response values are read by path
    And quality tiers map to their LX qualities

  @lx-music/compile
  Scenario: Compile an LX source into declarative rules
    Given an LX source script that requests a token and a song URL
    When maintainers compile it against two probe tracks
    Then the rule records the HTTP steps, placeholders and response references
    And a rule whose audio is missing, preview-only or below the requested quality is rejected
    And the audio format, length and bitrate are verified before the rule is kept

  @lx-music/rules
  Scenario: Resolve a track from a compiled rule
    Given an enabled community source with a verified rule
    When a listener downloads a track at the rule's quality
    Then the Worker runs only the recorded HTTP steps and placeholders
    And it follows the audio redirect and verifies the final file before returning it
    And a preview or missing step response is refused

  @lx-music/catalogues
  Scenario: Offer community sources in the console
    Given the compiled source snapshot contains verified rules
    When an administrator opens Add indexer
    Then each community source appears without credentials and marked as a community source
    And its search combines the catalogues its rules support and prefixes track identities by platform

  @lx-music/sync
  Scenario: Refresh the source snapshot daily
    When the scheduled workflow synchronizes the pinned upstream revision
    Then only verified rules and their hosts are written to the snapshot
    And a change opens a draft pull request for review
    And an unchanged upstream or a failed run keeps the existing snapshot
