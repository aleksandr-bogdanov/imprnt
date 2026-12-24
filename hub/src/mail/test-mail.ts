// Test-only: a Hub with chats and a person whose mailbox is a fake host's, and the few steps every mail test makes.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chatHome, type ChatHome } from "../chat/test-chats.ts";
import { onDone } from "../test-home.ts";
import { connectMailbox, enter, FAKE_MAIL, HOSTS, look, mailbox, type MailDeps, type Mailbox, type MailRow } from "./boxes.ts";
import { FakeImap, type HostKind } from "./test-imap.ts";

const hostName = (kind: HostKind): string => kind === "other" ? "imap.example.org" : HOSTS[kind];

export interface MailHome extends ChatHome {
  deps: MailDeps;
  /** Starts a host's server, for a mailbox connected later. */
  host(kind: HostKind, setUp?: (f: FakeImap) => void, name?: string): Promise<FakeImap>;
  /** Starts a host and connects a mailbox at it for a person. */
  connect(person: number, kind: HostKind, setUp?: (f: FakeImap) => void): Promise<{ f: FakeImap; box: Mailbox }>;
  /** One look in a mailbox, on a connection of its own. */
  look(box: Mailbox): Promise<number>;
  mails(where?: string): Promise<MailRow[]>;
}

export async function mailHome(): Promise<MailHome> {
  const h = await chatHome();
  const deps: MailDeps = { sql: h.sql, home: h.t.home, clock: h.t.clock, machine: h.t.machine, log: h.t.log };
  const ports: Record<string, number> = {};
  const host = async (kind: HostKind, setUp?: (f: FakeImap) => void, name: string = hostName(kind)) => {
    const f = await FakeImap.start(kind);
    onDone(async () => f.stop());
    setUp?.(f);
    ports[name] = f.at.port;
    writeFileSync(join(h.t.home.root, FAKE_MAIL), JSON.stringify(ports));
    return f;
  };
  return Object.assign(h, {
    deps, host,
    async connect(person: number, kind: HostKind, setUp?: (f: FakeImap) => void) {
      const f = await host(kind, setUp);
      const made = await connectMailbox(deps, person, { host: hostName(kind), signIn: f.name, addresses: ["me@example.org"], password: f.password });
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

/** What the reader answers about a mail when a test names no more: a mail that goes to the first folder and no chat. */
export const verdict = (more: Partial<Record<"who" | "want" | "deadline" | "recommendation" | "chat" | "folder" | "need" | "spam" | "unsure", unknown>> = {}): string =>
  JSON.stringify({ who: "The office", want: "They want an answer", deadline: null, recommendation: "Answer them", chat: null, folder: 1, need: "no", spam: false, unsure: "no", ...more });

/** Has the fake engine answer about each mail, by its subject; any other prompt gets `other`. */
export function reads(h: ChatHome, by: Record<string, string>, other = "Fine."): void {
  h.script({ cases: Object.entries(by).map(([subject, text]) => ({ when: `Subject: ${subject}\n`, steps: [{ text }] })), steps: [{ text: other }] });
}
