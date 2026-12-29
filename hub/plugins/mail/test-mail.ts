// Test-only: a Hub with chats and a person whose mailbox is a fake host's, and the few steps every mail test makes.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chatHome, setting, type ChatHome } from "../../src/chat/test-chats.ts";
import { shown } from "../../src/chat/test-discord.ts";
import type { PluginSettingsView, PluginsView } from "../../src/board/api/types-accounts.ts";
import { loadPlugins } from "../../src/plugins/registry.ts";
import { onDone } from "../../src/test-home.ts";
import { connectMailbox, enter, FAKE_MAIL, HOSTS, look, mailbox, type MailDeps, type Mailbox, type MailRow } from "./boxes.ts";
import { changeLists } from "./lists.ts";
import { addRow, chatMatter } from "./takes.ts";
export { verdict } from "./test-cases.ts";
import { FakeImap, mail, type HostKind } from "./test-imap.ts";
import type { ChatRow } from "../../src/chat/posts.ts";
import { ownTurn, tool } from "../../src/chat/test-lifecycle.ts";
import type { McpContext } from "../../src/mcp/server.ts";

const hostName = (kind: HostKind): string => kind === "other" ? "imap.example.org" : HOSTS[kind];

export interface MailHome extends ChatHome {
  deps: MailDeps;
  /** Starts a host's server, for a mailbox connected later. */
  host(kind: HostKind, setUp?: (f: FakeImap) => void, name?: string): Promise<FakeImap>;
  /** Starts a host and connects a mailbox at it for a person. */
  connect(person: number, kind: HostKind, setUp?: (f: FakeImap) => void, address?: string): Promise<{ f: FakeImap; box: Mailbox }>;
  /** One look in a mailbox, on a connection of its own. */
  look(box: Mailbox): Promise<number>;
  mails(where?: string): Promise<MailRow[]>;
}

// Before any store is made, which holds the plugin's tables too.
await loadPlugins(null);

export async function mailHome(): Promise<MailHome> {
  const h = await chatHome();
  setting(h, { plugins: ["mail"] });
  const deps: MailDeps = { id: "mail", sql: h.sql, home: h.t.home, clock: h.t.clock, machine: h.t.machine, log: h.t.log };
  const ports: Record<string, number> = {};
  const host = async (kind: HostKind, setUp?: (f: FakeImap) => void, name: string = hostName(kind)) => {
    const f = await FakeImap.start(kind);
    onDone(async () => f.stop());
    // What a test puts there before the mailbox is connected came an hour before.
    f.now = () => new Date(h.t.clock.now().getTime() - 3_600_000);
    setUp?.(f);
    f.now = () => h.t.clock.now();
    ports[name] = f.at.port;
    writeFileSync(join(h.t.home.root, FAKE_MAIL), JSON.stringify(ports));
    return f;
  };
  return Object.assign(h, {
    deps, host,
    async connect(person: number, kind: HostKind, setUp?: (f: FakeImap) => void, address = "me@example.org") {
      const f = await host(kind, setUp);
      const made = await connectMailbox(deps, person, { host: hostName(kind), signIn: f.name, addresses: [address], password: f.password });
      if ("why" in made) throw new Error(made.why);
      return { f, box: (await mailbox(h.sql, made.id))! };
    },
    async look(box: Mailbox) {
      const imap = await enter(h.t.home, box);
      try { return await look(deps, box, imap); } finally { await imap.close(); }
    },
    async mails(state?: string) { return await h.sql`select * from mails where ${state ?? null}::text is null or state = ${state ?? null} order by arrived_at, id` as MailRow[]; },
  });
}

/** The mail settings of the first person, or of the one named, as the Plugins page gives them. */
export const settingsIn = (v: PluginsView, person?: number): PluginSettingsView => v.plugins.find((p) => p.id === "mail")!.people.find((p) => person === undefined || p.personId === person)!.settings;

/** Has the fake engine answer about each mail, by its subject; any other prompt gets `other`. */
export function reads(h: ChatHome, by: Record<string, string>, other = "Fine."): void {
  h.script({ cases: [{ when: "Mails of this chat that I am done with", steps: [{ text: other }] }, ...Object.entries(by).map(([subject, text]) => ({ when: `Subject: ${subject}\n`, steps: [{ text }] }))], steps: [{ text: other }] });
}

export interface MailSet {
  h: MailHome; f: FakeImap; box: Mailbox; person: number; general: ChatRow; flat: ChatRow; bank: ChatRow; log: ChatRow;
  /** Moves the clock past the next look and lets everything it starts end. */
  look(times?: number): Promise<void>;
  /** Moves the clock this many days, then looks. */
  days(n: number): Promise<void>;
  /** A new mail in the inbox, on the Hub's own clock. */
  comes(subject: string, more?: Parameters<typeof mail>[0]): void;
  /** What stands in a chat, but the pinned list. */
  said(c: ChatRow): Promise<string[]>;
  /** Every message the bot posted in a chat, as it stands now. */
  posted(c: ChatRow): string[];
  id(subject: string): Promise<number>;
  use(args: Record<string, unknown>, c?: ChatRow, ctx?: McpContext): Promise<{ text: string; refused: boolean }>;
  /** Presses a button of the chat's newest message that has it and whose text has these words. */
  presses(c: ChatRow, words: string, label: string): Promise<void>;
  prompts(): string[];
}
/** Ends what only waits to be seen, as Done does, and leaves its message as it was told. */
export const seen = async (h: MailHome): Promise<void> => { 
  await h.sql`update mails set live = null, ended = 'done', ended_at = ${h.t.clock.now()} where live = 'read' and state = 'told' and reported_at is not null`;
  await h.sql`update mails m set live = null, ended = 'done', ended_at = ${h.t.clock.now()} from mails i where m.live = 'with' and i.id = m.item and i.live is null`;
};

/** A running Hub: Kim's General, chats about the flat and the bank, the Mail chat, and a mailbox whose mail is filed unless told. Both chats are on its list, their mail in Seen, unless they are `unlisted`. Kim has seen every mail at the end of a look, unless it `waits`. */
export async function mailSet(kind: HostKind = "icloud", o: { files?: boolean; waits?: boolean; unlisted?: boolean; setUp?: (f: FakeImap) => void } = {}): Promise<MailSet> {
  const h = await mailHome();
  const { id: person, discord } = await h.person("Kim", { discord: "1" });
  const [flat, bank, log] = [await h.chat(person, "discord", "flat"), await h.chat(person, "discord", "bank"), await h.chat(person, "discord", "mail")];
  const { f, box } = await h.connect(person, kind, o.setUp);
  await h.sql`insert into mail_people (person, chat) values (${person}, ${log.id})`;
  if (o.files !== false) await h.sql`update mailboxes set approved_at = connected_at - interval '1 second'`;
  if (!o.unlisted) for (const c of [flat, bank]) await lists(h, box, c, "Seen");
  reads(h, {});
  await h.start();
  await h.run(2);
  const look = async (times = 1) => { for (let i = 0; i < times; i++) { h.t.clock.advance(301_000); await h.run(5); if (!o.waits) { await seen(h); await h.run(2); } } };
  return {
    h, f, box, person, general: discord!, flat, bank, log, look,
    days: async (n) => { h.t.clock.advance(n * 86_400_000); await h.run(5); await look(); },
    comes: (subject, more = {}) => { f.put("INBOX", mail({ subject, id: subject.replace(/\W/g, ""), lines: [kind === "gmail" ? PROVEN.replace("dmarc.icloud.com", "mx.google.com") : PROVEN], ...more }), h.t.clock.now()); },
    said: async (c) => (await h.said("discord", c.place)).filter((t) => !t.startsWith("Open now:")).map(words),
    posted: (c) => h.discord.messages.filter((m) => m.channel_id === c.place && m.author.bot).map((m) => words(shown(m))),
    id: async (subject) => Number((await h.sql`select id from mails where subject = ${subject}` as { id: number }[])[0]!.id),
    async use(args, c = log, ctx) {
      let got: { text: string; refused: boolean } | null = null;
      const asked = tool(ctx ?? await ownTurn(h, c.id, person), "mail", args).then((r) => { got = r; });
      for (let i = 0; i < 150 && !got; i++) { await h.run(1, ["turn"]); await Bun.sleep(20); }
      await asked;
      return got!;
    },
    async presses(c, about, label) {
      const all = h.discord.messages.filter((m) => m.channel_id === c.place && shown(m).includes(about) && (m.components ?? []).length);
      const has = (m: (typeof all)[number]) => m.components!.flatMap((r: any) => r.components).flatMap((p: any) => p.options ?? [p]).some((b: any) => b.label === label), at = all.filter(has).at(-1);
      const parts = at?.components!.flatMap((r: any) => r.components) ?? [], button = parts.find((b: any) => b.label === label) ?? parts.flatMap((c: any) => (c.options ?? []).map((o: any) => ({ label: o.label, custom_id: o.value }))).find((o: any) => o.label === label);
      if (!button) throw new Error(`no button ${label} on ${about}: ${JSON.stringify(h.discord.messages.filter((m) => m.channel_id === c.place).map(shown))}`);
      void h.discord.press(at!.id, "1", button.custom_id);
      await Bun.sleep(100);
      await h.run(8);
    },
    prompts: () => h.t.engines.calls().map((c) => c.stdin || c.args.join(" ")),
  };
}
/** A message without the line that says what is to do, which has a test of its own. */
const words = (t: string): string => t.replace(/^\*\*To do[^\n]*\*\*\n/, "");
/** What a mail's message says once it is over: small and grey. */
export const over = (t: string): string => t.split("\n").map((l) => l.startsWith("-# ") ? l : `-# ${l}`).join("\n");
/** Puts a folder for a chat's mail on a mailbox's list, as its person does on the Plugins page. */
export async function lists(h: ChatHome, box: Mailbox, chat: ChatRow, folder: string): Promise<void> {
  await changeLists(h.sql, [(await mailbox(h.sql, box.id))!], async (tx) => { await addRow(tx, box.id, folder, { matter: await chatMatter(tx, box.person, chat.id) }); return null; });
}
/** What a host writes when it proved the sender of the example domain. */
export const PROVEN = "Authentication-Results: dmarc.icloud.com; dmarc=pass header.from=example.com";
