// Test-only: the real Board over HTTP on the machine itself, on a free port, in an installed test home.
import { startBoard, type Board, type BoardDeps } from "./server.ts";
import { readSettings, saveSettings } from "../settings/settings.ts";
import { freePort, onDone, type TestHome } from "../test-home.ts";

export interface TestBoard {
  board: Board;
  port: number;
  /** A GET as a browser sends it when a person opens the page. */
  get(path: string, headers?: Record<string, string>): Promise<{ status: number; html: string; text: string }>;
  /** A press: a form posted from the Board's own page, unless the headers say otherwise. */
  post(path: string, form: Record<string, string>, headers?: Record<string, string>): Promise<{ status: number; html: string; text: string }>;
  /** Every Settings page read as one: the seven tabs and each person's own page, for a test that looks for a setting wherever it lives. */
  settings(): Promise<{ status: number; html: string; text: string }>;
  /** Waits for a scheduled tick and the check now running, if any. */
  settle(): Promise<void>;
  stop(): Promise<void>;
}

/** A page's words, as a person reads them: tags out, entities back. */
export function textOf(html: string): string {
  return html.replace(/<style>[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

export async function testBoard(t: TestHome, more: Partial<BoardDeps> = {}): Promise<TestBoard> {
  const port = freePort();
  const r = readSettings(t.home.settings);
  const saved = saveSettings(t.home.settings, { port: String(port) }, r.version);
  if (!saved.ok) throw new Error(saved.line);
  const board = await startBoard({ home: t.home, tailscale: t.tailscale, clock: t.clock, machine: t.machine, log: t.log, programs: t.programs, models: async () => [], ...more });
  onDone(() => board.stop());
  const base = `http://127.0.0.1:${port}`;
  const answer = async (res: Response) => { const html = await res.text(); return { status: res.status, html, text: textOf(html) }; };
  const get = async (path: string, headers: Record<string, string> = {}) => answer(await fetch(base + path, { headers: { "sec-fetch-site": "none", ...headers } }));
  const settings = async () => {
    const tabs = await Promise.all(["agents", "people", "chats", "machines", "keys", "household", "advanced"].map((tab) => get(`/settings/${tab}`)));
    const people = [...new Set([...tabs[1]!.html.matchAll(/href="\/settings\/people\/(\d+)"/g)].map((m) => m[1]!))];
    const pages = [...tabs, ...await Promise.all(people.map((id) => get(`/settings/people/${id}`)))];
    return { status: Math.max(...pages.map((p) => p.status)), html: pages.map((p) => p.html).join("\n"), text: pages.map((p) => p.text).join("\n") };
  };
  return {
    board, port,
    get, settings,
    post: async (path, form, headers = {}) => answer(await fetch(base + path, {
      method: "POST", body: new URLSearchParams(form),
      headers: { "content-type": "application/x-www-form-urlencoded", origin: base, "sec-fetch-site": "same-origin", ...headers },
    })),
    settle: () => board.pending(),
    stop: () => board.stop(),
  };
}
