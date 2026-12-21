import Foundation

// Search messages as the Board's API answers it (BD71): the words searched and the messages they appear in, the newest
// first, each with the chat and the message it opens.

public struct SearchHit: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var chatId: Int
  public var chat: String
  public var person: String
  public var messageId: Int
  public var at: String
  public var time: String
  public var snippet: String
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); chatId = c.value("chatId", 0); chat = c.string("chat"); person = c.string("person")
    messageId = c.value("messageId", 0); at = c.string("at"); time = c.string("time"); snippet = c.string("snippet")
  }
}

public struct ChatsSearchView: Decodable, Sendable, Hashable {
  public var base: Base
  public var query: String
  public var hits: [SearchHit]
  /// No message holds the words.
  public var empty: String?
  /// More matched than are shown.
  public var hint: String?
  public init(from decoder: Decoder) throws {
    base = try Base(from: decoder)
    let c = try decoder.container(keyedBy: AnyKey.self)
    query = c.string("query"); hits = c.list("hits"); empty = c.optional("empty"); hint = c.optional("hint")
  }
}
