import type { SQL } from "bun";
import { line } from "../text/catalog.ts";
import { card, esc, layout, t, time, type Page } from "./html.ts";

// Search messages (BD71): the messages every word typed appears in, wherever it stands, across every chat, in what a
// person wrote or the chat answered. It reads what the chats' pages read, so a message whose history moved to the backups, a reply that is
// no message of its own and one its turn never took are left out, as each chat's history leaves them out. A read only:
// a search starts nothing (BD65).

/** The most matches a search shows, the newest. */
export const SEARCH_MOST = 50;

export interface SearchHit { message: number; chat: number; name: string; person: string; at: Date; snippet: string; /** The chat's words, not the person's. */ answer: boolean; /** The chat holds words from outside, such as a mail's. */ outside: boolean }
/** One person's chats only, one message left out, such as the one that asks, and how much is shown of each match. */
export interface Within { person: number; except: number; before: number; after: number; most: number }

/** What a search found: its matches, the newest first, and whether there are more than shown. */
export interface Found { query: string; hits: SearchHit[]; more: boolean }

/** The words typed, as searched: one line, its spaces as typed between words. */
export const searchQuery = (q: string | null): string => (q ?? "").replace(/\s+/g, " ").trim();

/** The words around a match, cut at whole words, so it reads in its place: `at` is where it starts and `length` how long it is, in characters as the database counts them. */
export function snippetOf(text: string, at: number, length: number, before = 60, after = 120): string {
  const chars = [...text];
  const last = at + length;
  // A word too long to end near the match, such as a link, is cut inside itself, never the match.
  const open = chars.indexOf(" ", at - before) + 1, close = chars.lastIndexOf(" ", last + after);
  const start = at <= before ? 0 : open > 0 && open <= at ? open : at - before;
  const end = chars.length - last <= after ? chars.length : close >= last ? close : last + after;
  return chars.slice(start, end).join("");
}

export async function searchMessages(sql: SQL, q: string | null, within?: Within): Promise<Found> {
  const query = searchQuery(q), most = within?.most ?? SEARCH_MOST;
  if (!query) return { query, hits: [], more: false };
  // The one rule for what matches: letters in any case, and ё as е. The collation is named because the Hub's database
  // is made with the C locale, whose own lower and ilike know no letters but a to z. The database also says where the
  // match is, so the words shown are the ones it found.
  const fold = (words: SQL.Query<unknown>) => sql`replace(lower(${words} collate "und-x-icu"), 'ё', 'е')`;
  const flat = (words: SQL.Query<unknown>) => sql`btrim(regexp_replace(${words}, '\\s+', ' ', 'g'))`;
  const each = sql.array([...new Set(query.split(" "))], "text"), whole = flat(sql`concat_ws(' ', m.text, m.answer)`);
  // The words together are shown where they stand as typed, else the first of them.
  const rows = await sql`select m.id, m.chat, c.name, (c.holds_outside or m.text ~ ${`(^|\n)\\${line("agentTextMark")} `}) as outside, p.name as person, m.received_at as at, w.part, w.words, w.place, w.length
                         from messages m left join messages o on o.id = m.carry_of join chats c on c.id = m.chat join people p on p.id = c.person
                         cross join lateral (
                           select f.part, f.words, s.place, char_length(n.look) as length
                           from (values (1, ${flat(sql`m.text`)}), (2, ${flat(sql`m.answer`)})) f(part, words)
                           cross join (select ${query}::text as look, 0 as turn union all select look, turn::int from unnest(${each}) with ordinality u(look, turn)) n
                           cross join lateral strpos(${fold(sql`f.words`)}, ${fold(sql`n.look`)}) s(place)
                           where s.place > 0 order by n.turn, f.part limit 1) w
                         where ${within ? sql`c.person = ${within.person} and m.id <> ${within.except} and` : sql``} not exists (select 1 from unnest(${each}) u(look) where strpos(${fold(whole)}, ${fold(sql`u.look`)}) = 0) and m.moved_at is null and m.kind != 'replied' and reached(coalesce(o.kind, m.kind), coalesce(o.id, m.id))
                         order by m.received_at desc, m.id desc limit ${most + 1}` as
    { id: number; chat: number; name: string; person: string; at: Date; outside: boolean; part: number; words: string; place: number; length: number }[];
  const hits = rows.slice(0, most).map((r) => ({ message: Number(r.id), chat: Number(r.chat), name: r.name, person: r.person, at: new Date(r.at),
    snippet: snippetOf(r.words, r.place - 1, r.length, within?.before, within?.after), answer: r.part === 2, outside: r.outside }));
  return { query, hits, more: rows.length > most };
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
