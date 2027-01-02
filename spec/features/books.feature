Feature: Search ebooks from book indexers

  @books/search
  Scenario: A book indexer is searched like a tracker
    Given an administrator tests and saves a book indexer
    When a client searches for ebooks
    Then the indexer answers with the books it can deliver
    And a search for another kind does not contact it

  @books/manycopies
  Scenario: A Many Copies book becomes an http link and a file selection
    Given Many Copies holds a book as an independent file of a torrent
    When the indexer searches for the book
    Then the release carries the record's direct download link
    And the torrent release names the file index and checksum the source reports
    And a record the source holds only inside an archive gives no torrent

  @books/lastshelf-file
  Scenario: A loose file is selected by its checksum
    Given The Last Shelf reports a book as a loose file of a torrent
    When the indexer resolves the record
    Then the release names the torrent and the checksum that selects the file

  @books/lastshelf-range
  Scenario: An archive member carries its byte range
    Given The Last Shelf reports a book inside an archive of a torrent
    When the indexer resolves the record
    Then the release carries the offset, length, archive type and header length the source reports
    And a book whose position the source cannot give is left out

  @books/selection
  Scenario: Torznab names the part of a torrent a release stands for
    Given a book release with a file or a range selection
    When a Torznab client reads the feed
    Then the item names the selection type and the fields that identify its part

  @books/lastshelf-failure
  Scenario: A plan the source refuses does not hide its other books
    Given The Last Shelf refuses the plan request for an archive member
    When the indexer resolves a search that also has a loose file
    Then the loose file is still offered
    And a search whose only book is refused fails with the source named
    And a later search that the source answers returns the archive member

  @books/book-types
  Scenario: Only books are offered from a source that also holds papers
    Given The Last Shelf returns books and journal articles for the same search
    When the indexer searches for the title
    Then only the records its catalog types as books become releases
    And a journal article is not returned
