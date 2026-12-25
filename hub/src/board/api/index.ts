import { PLUGIN_PRESS } from "../../plugins/board.ts";
import type { Server } from "bun";
import { boundedBody } from "../body.ts";
import { apiCall, answerOf, errorAnswer } from "./kit.ts";
import type { Meta, Summary } from "./types.ts";

// The Board's API at /api/v1 (BD61 to BD67): a Board page as data at its own address, a press as JSON with the page's
// own fields. It is added beside the pages and changes none of them: a route on the list below is answered by the
// Board's own `answer()`, the very reads and press handlers a browser's request runs through, inside `apiCall`, where
// each point that would draw HTML answers with data. A route not on the list is not found before anything runs.

export * from "./kit.ts";
export { statusView, grafanaAsks } from "./status.ts";
export { chatsView } from "./chats.ts";
export { chatView } from "./chat.ts";
export { workersView, workerView } from "./workers.ts";
export { machinesView } from "./machines.ts";
export { fieldOf, FORM_TABS, savedLine, settingsTabView, type FormTab } from "./settings.ts";
export { agentsView } from "./agents.ts";
export { askItems, metaOf, summaryOf, type SummaryBoard } from "./summary.ts";
export type * from "./types.ts";
export type * from "./types-accounts.ts";
export { keysView, providerView } from "./accounts.ts";
export { peopleView, personView, personAddView, pluginsView } from "./people.ts";
export { searchView } from "./search.ts";
export { backupView } from "./backup.ts";
export { logsView } from "./logs.ts";
export type * from "./types-backup.ts";

export const PREFIX = "/api/v1";

/** The pages the API has (MA24): Status, Chats, Search messages, a chat's page and its attachments (BD73), Workers, a worker's page, Settings' Machines, Agents, Chats,
 * and Household tabs, Accounts, Plugins and People: Keys and logins, a provider's page, People, a person's page and
 * Add a person; Backup and Logs. */
const GETS = [/^\/$/, /^\/chats$/, /^\/chats\/search$/, /^\/chats\/\d+$/, /^\/chats\/\d+\/files\/(in|out)-\d+$/, /^\/workers$/, /^\/workers\/\d+$/, /^\/settings\/machines$/,
  /^\/settings\/(agents|chats|household)$/,
  /^\/settings\/keys$/, /^\/providers\/[a-z0-9._-]+$/i, /^\/settings\/people$/, /^\/settings\/plugins(\/[a-z0-9]+)?$/, /^\/settings\/people\/(\d+|new)$/, /^\/backup$/, /^\/logs$/];
/** The presses those pages offer, with the same fields as the Board's forms (MA24). */
const POSTS = [
  /^\/(check|sync|seen|fix)$/, /^\/grafana\/(new-version|docker)$/, /^\/machines\/(yes|remove-pending|name|update|retire|gone|gone-preview|retire-gone|slots|slots-use)$/, /^\/backup\/(setup|yandex|yandex-done|now|recovery|retry|ticks|settings|restore)$/,
  /^\/secrets\/(set|show|remove)$/, /^\/presets\/(login|person|harvest|councils|tool)$/, /^\/people\/(add|name|quiet)$/, /^\/instructions\/(save|switch)$/, /^\/tools\/(login|change|cancel|key)$/,
  /^\/councils\/\d+\/(stop|finish)$/, /^\/workers\/\d+\/stop$/, /^\/providers\/[a-z0-9._-]+\/(login|cancel|code)$/i, /^\/jobs\/\d+\/stop$/, /^\/chats\/\d+\/(reopen|rename|compact|reconnect|pause|resume|restart|stop|compaction|setup|kept|progress|harvest|harvest-limit|harvest-again)$/,
  /^\/settings$/, /^\/presets\/(edit|remove|household|machine|add)$/, /^\/engine-install$/,
];

export interface ApiBoard<T> {
  /** The Board's own answer to a request for one of its paths. */
  answer(request: Request, server: Server<T>): Promise<Response | undefined>;
  meta(): Promise<Meta>;
  summary(): Promise<Summary>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A press's fields as the Board's form posts them: one pair per value, in order. Null for a body that is not
 * `{"fields": {...}}`, which is refused rather than read as a form with nothing in it, so it never empties a setting.
 */
function formOf(bytes: Uint8Array): URLSearchParams | null {
  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; }
  if (!isObject(body) || !isObject(body.fields)) return null;
  const fields = body.fields;
  const form = new URLSearchParams();
  for (const [name, values] of Object.entries(fields)) {
    if (!Array.isArray(values) || values.some((v) => typeof v !== "string")) return null;
    for (const v of values as string[]) form.append(name, v);
  }
  return form;
}

/**
 * An API request whose caller the Board already checked (BD03 BD63). A press is taken only as JSON, which a page of
 * another website cannot send without asking first, and nothing here ever says yes to that.
 */
export async function answer<T>(request: Request, server: Server<T>, board: ApiBoard<T>): Promise<Response> {
  // A read or a press that breaks on the way answers the program with the catalog's line, never a bare server error.
  try { return await answered(request, server, board); } catch { return errorAnswer("unavailable"); }
}

async function answered<T>(request: Request, server: Server<T>, board: ApiBoard<T>): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice(PREFIX.length) || "/";
  const host = request.headers.get("host") ?? url.host;
  let inner: Request;
  if (request.method === "GET") {
    if (path === "/meta") return Response.json(await board.meta());
    if (path === "/summary") return Response.json(await board.summary());
    if (!GETS.some((r) => r.test(path))) return errorAnswer("missing");
    inner = new Request(new URL(path + url.search, url).href, { headers: { host }, signal: request.signal });
  } else if (request.method === "POST") {
    if (![...POSTS, PLUGIN_PRESS].some((r) => r.test(path)) || request.headers.get("content-type")?.split(";")[0]!.trim().toLowerCase() !== "application/json") return errorAnswer("missing");
    const bytes = await boundedBody(request);
    if (bytes === null) return errorAnswer("too-large");
    const form = formOf(bytes);
    if (!form) return errorAnswer("missing");
    // A backup's press runs its work while the press waits, as long as the Backup page's own press may (BK15 BK20 BK21).
    if (path.startsWith("/backup/")) server.timeout(request, 0);
    inner = new Request(new URL(path + url.search, url).href, { method: "POST", body: form.toString(), headers: { host, "content-type": "application/x-www-form-urlencoded" }, signal: request.signal });
  } else return errorAnswer("missing");
  const got = await apiCall.run({ refresh: url.searchParams.get("refresh") === "1" }, () => board.answer(inner, server));
  if (!got) return errorAnswer("missing");
  // The fields as a form take more room than as JSON: a press within the bound as sent can pass it as a form.
  if (got.status === 413) return errorAnswer("too-large");
  // A Board answer that sends the browser on: the program opens that path instead.
  const to = got.status === 303 ? got.headers.get("location") : null;
  return to ? answerOf({ type: "go", go: to }) : got;
}
