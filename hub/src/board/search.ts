import type { SQL } from "bun";
import { card, esc, layout, t, time, type Page } from "./html.ts";

// Search messages (BD71): the messages a word or a phrase appears in, across every chat, in what a person wrote or the
// chat answered. It reads what the chats' pages read, so a message whose history moved to the backups, a reply that is
// no message of its own and one its turn never took are left out, as each chat's history leaves them out. A read only:
// a search starts nothing (BD65).

/** The most matches a search shows, the newest. */
export const SEARCH_MOST = 50;

export interface SearchHit { message: number; chat: number; name: string; person: string; at: Date; snippet: string }

/** What a search found: its matches, the newest first, and whether there are more than shown. */
export interface Found { query: string; hits: SearchHit[]; more: boolean }

/** The words typed, as searched: one line, its spaces as typed between words. */
export const searchQuery = (q: string | null): string => (q ?? "").replace(/\s+/g, " ").trim();

/** The words around the first match, cut at whole words, so a match reads in its place. */
export function snippetOf(text: string, query: string, before = 60, after = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = Math.max(0, flat.toLowerCase().indexOf(query.toLowerCase()));
  const start = at <= before ? 0 : flat.indexOf(" ", at - before) + 1;
  const end = flat.length - at - query.length <= after ? flat.length : flat.lastIndexOf(" ", at + query.length + after);
  return flat.slice(start, end > at ? end : flat.length);
}

export async function searchMessages(sql: SQL, q: string | null): Promise<Found> {
  const query = searchQuery(q);
  if (!query) return { query, hits: [], more: false };
  // The words as LIKE reads them: its own marks taken as they are.
  const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await sql`select m.id, m.chat, c.name, p.name as person, m.received_at as at, m.text, m.answer
                         from messages m left join messages o on o.id = m.carry_of join chats c on c.id = m.chat join people p on p.id = c.person
                         where m.moved_at is null and m.kind != 'replied' and reached(coalesce(o.kind, m.kind), coalesce(o.id, m.id))
                           and (m.text ilike ${like} or m.answer ilike ${like})
                         order by m.received_at desc, m.id desc limit ${SEARCH_MOST + 1}` as
    { id: number; chat: number; name: string; person: string; at: Date; text: string; answer: string | null }[];
  const hits = rows.slice(0, SEARCH_MOST).map((r) => {
    const inText = r.text.toLowerCase().includes(query.toLowerCase()) || !r.answer;
    return { message: Number(r.id), chat: Number(r.chat), name: r.name, person: r.person, at: new Date(r.at), snippet: snippetOf(inText ? r.text : r.answer!, query) };
  });
  return { query, hits, more: rows.length > SEARCH_MOST };
}

/** The search's own address, with the words typed. */
export const searchPath = (query: string) => `/chats/search${query ? `?q=${encodeURIComponent(query)}` : ""}`;

/** Its form: the words to find and Search, sent as a read, so the page's address holds them. */
export const searchForm = (page: Page, query: string) =>
  `<form method="get" action="/chats/search" class="row chats-search"><input type="search" name="q" value="${esc(query)}" aria-label="${t(page, "searchField")}" placeholder="${t(page, "searchField")}">` +
  `<button type="submit">${t(page, "searchButton")}</button></form>`;

/** The page: the form, then each match with its chat, person and time, and the words around it; a match opens its chat at it. */
export function searchPage(page: Page, found: Found): string {
  page.here = "/chats";
  page.crumb = `<a href="/chats">${t(page, "navChats")}</a>`;
  const hits = found.hits.map((h) => `<li><p class="row"><a href="/messages/${h.message}"><strong>${esc(h.name)}</strong></a><span class="soft">${esc(h.person)}</span>` +
    `<time class="soft">${esc(time(page, h.at))}</time></p><p>${esc(h.snippet)}</p></li>`).join("");
  const none = found.query && !found.hits.length ? `<p class="empty">${t(page, "searchNone", { query: found.query })}</p>` : "";
  const more = found.more ? `<p class="hint">${t(page, "searchMore", { n: SEARCH_MOST })}</p>` : "";
  return layout(page, "searchTitle", searchForm(page, found.query) + (hits ? card(`<ul class="rows">${hits}</ul>`) : "") + none + more);
}
