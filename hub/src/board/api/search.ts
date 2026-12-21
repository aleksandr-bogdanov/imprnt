import type { Page } from "../html.ts";
import { SEARCH_MOST, searchPath, type Found } from "../search.ts";
import { ln, when } from "./kit.ts";
import type { ChatsSearchView } from "./types.ts";

// Search messages as data (BD71): the page's own matches and lines, each match with the chat and the message it opens.

export function searchView(page: Page, found: Found): ChatsSearchView {
  return {
    type: "chats-search", path: searchPath(found.query), title: ln(page, "searchTitle"), zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true,
    query: found.query,
    hits: found.hits.map((h) => {
      const at = when(page, h.at);
      return { id: `msg:${h.message}`, chatId: h.chat, chat: h.name, person: h.person, messageId: h.message, at: at.at, time: at.line, snippet: h.snippet };
    }),
    ...(found.query && !found.hits.length ? { empty: ln(page, "searchNone", { query: found.query }) } : {}),
    ...(found.more ? { hint: ln(page, "searchMore", { n: SEARCH_MOST }) } : {}),
  };
}
