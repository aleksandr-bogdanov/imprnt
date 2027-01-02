import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import type { Machine } from "../prerequisites.ts";
import { machineSlots, parseSlot, readSettings, saveMachineSlots, saveSettings, SETTINGS, underSettingsLock, type SettingKey } from "../settings/settings.ts";
import { recommend } from "../slots/memory.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { LIMITS, type Button, type ChatApp, type Platform, type Shape } from "./app.ts";
import { discordContent } from "./discord.ts";
import { blocked, retryAt, send, type SendDeps } from "./posts.ts";
import { shaped } from "./telegram.ts";
import { shownTime } from "./turns.ts";
import type { PluginDeps } from "../plugins/plugin.ts";
import { pluginOfKind } from "../plugins/registry.ts";

// A question (page 212): one message with its buttons, one store row with its state. Only the person who asked can
// answer it (AP04), the first press decides it in one transaction and removes the buttons (AP15), a press on an older
// version approves nothing (AP07), and Approve runs nothing when what it would change changed since (AP19). Each flow
// that acts on a yes owns its kind: it builds the question from its proposal, what it shows and what it keeps of its
// subject from one reading, reads the subject again at the press, and runs on a yes by claiming the approved row
// itself, once (AP12 AP21). An action never runs on an agent's word.

/** `look` shows more and decides nothing, so the question keeps its buttons, such as a save's Show changes (X32). */
export type Role = "approve" | "withdraw" | "choice" | "look";
export interface Choice { label: string; role: Role; /** The words of the menu it stands in, on a platform that has menus. */ menu?: string; /** A look that opens a box to write in first. */ box?: true; /** A yes drawn as a plain button, such as an Undo beside what was just done. */ plain?: true }
export type QuestionState = "open" | "approved" | "chosen" | "withdrawn" | "expired" | "stale" | "failed";

/** What a question would change, as its flow names it: `what` in a person's words, the rest the flow's own. */
export type Subject = { what: string } & Record<string, unknown>;

export interface KindDeps { sql: SQL; settingsFile: string; clock: Clock; programs?: Machine; /** What a plugin's own button works with, on the main machine where presses arrive. */ main?: Omit<PluginDeps, "id"> }

/** A flow's question, as its kind builds it from one reading of its subject: the preview and the snapshot agree (AP12 AP19). */
export interface Built {
  shows: string; details?: string | null; subject: Subject; snapshot: string;
  /** The flow's own buttons, such as Share (AP20), when it names them. */
  buttons?: Choice[];
  /** A delete preview and a move's handoff expire, with the flow's own expired line (AP05 AP18). */
  expiresAt?: Date | null; expiredLine?: LineKey | null;
}

/** A flow that asks: the kind of its questions. */
export interface Kind {
  /**
   * The question for a proposal, such as a setting and its new value: what it shows and the subject as it is now (a
   * setting's value, a note's last commit, a chat's setup), both from the one value read (AP12 AP19). A proposal the
   * flow cannot act on throws QuestionRefused.
   */
  build?(deps: KindDeps, proposal: Record<string, unknown>, person: number): Promise<Built> | Built;
  /** The subject as it is now, read when Approve is pressed and held against the snapshot (AP19). */
  current?(deps: KindDeps, subject: Subject): Promise<string> | string;
  /** What runs once Approve decided a question of this kind: the work on a yes, after `claim` gives it the row (AP21). */
  run?(deps: KindDeps, row: QuestionRow): Promise<void>;
  /**
   * The work on a yes that commits with the yes itself, in the transaction that decides it: when it throws, neither is
   * kept; when it says false, the yes is unspent and the question asks again (AP21).
   */
  yes?(deps: KindDeps, row: QuestionRow): Promise<boolean>;
  /**
   * Asked only by its own tool or by the Hub itself, never through Ask: a chat's making and delete take their person
   * and their chat from the turn the Hub runs, never from an agent's arguments (CH02 CH16).
   */
  ownTool?: true;
  /** It tells what was done and asks nothing: plain buttons, and no Withdraw, which could take nothing back (AP16). */
  tells?: true;
  /** It waits past the day every other question has: an Undo, a mail still to be dealt with, or work that is stuck without the press (AP05). */
  stays?: true;
  /** What a `look` button shows, such as Show changes (X32): it runs on each press and decides nothing. */
  look?(deps: KindDeps, row: QuestionRow, index: number, said?: string): Promise<void>;
  /**
   * The words its line leads with when Approved would not say what happens, such as an Undo's (AP15): while its yes
   * is carried out, once it is done, and when it could not be done. The kind's run moves the question's version on as
   * it is done, so its line is edited again; one it could not do is `failed`, with its reason in the subject.
   */
  /** Decisions consumed later by this kind's lifecycle, after the press has committed. */
  pendingStates?: QuestionState[];
  leads?: { pending: LineKey; done: LineKey; failed: LineKey };
  /** The one line its message becomes once decided, in place of the whole question, for a kind whose question is long. */
  settled?(q: QuestionRow): Line | null;
  /** That line is small and grey, so full size means it still waits. */
  small?: true;
}

const KINDS = new Map<string, Kind>();

/** A flow's kind, which it registers once; a question of a kind no flow registered is never asked. */
export function registerKind(name: string, kind: Kind): void { KINDS.set(name, kind); }

/** Whether a kind is asked only by its own tool or the Hub, never through Ask (CH02 CH16). */
export const ownTool = (kind: string): boolean => !!KINDS.get(kind)?.ownTool;

/** Whether a kind acts on a yes, so a press must wait for its run before it is told (AP21). */
export const actsOnYes = (kind: string): boolean => !!KINDS.get(kind)?.run;

/** X25: actions and lifecycle choices stay live until their consumer commits completion.
 * Unknown approved actions remain pending. Lifecycle choice states require the owner to register
 * pendingStates before history selection; chat/runtime loads those owners.
 */
export function questionWorkPending(q: string): string {
  const noRun = [...KINDS].filter(([, kind]) => !kind.run).map(([name]) => `'${name.replaceAll("'", "''")}'`);
  const deferred = [...KINDS].flatMap(([name, kind]) => kind.pendingStates?.map((state) =>
    `(${q}.kind = '${name.replaceAll("'", "''")}' and ${q}.state = '${state}')`) ?? []);
  return `(${deferred.length ? `(${q}.done_at is null and (${deferred.join(" or ")})) or ` : ""}${q}.state = 'open' or (${q}.state = 'approved' and ${q}.done_at is null${noRun.length ? ` and ${q}.kind not in (${noRun.join(",")})` : ""}))`;
}

/** AP15: a successful final edit, not just a decision, releases the delivery reader. */
export const questionDeliveryPending = (q: string): string => `${q}.shown is distinct from ${q}.state || ':' || ${q}.version`;

export interface Asking {
  chat: number;
  /** The person who asked: only they can answer (AP04). */
  person: number;
  /** The flow that asks, a registered kind. */
  kind: string;
  /** Exactly what will be done (AP12), for a kind that builds no question of its own. */
  shows?: string;
  /** More, folded under it (X24). */
  details?: string | null;
  /** What a kind that builds its question is asked to do, such as a setting and its new value (AP12 AP21). */
  proposal?: Record<string, unknown> | null;
  /** A flow's own buttons, such as Share, or Yes and No (AP20); Approve and Withdraw when none. */
  buttons?: Choice[];
  /** A delete preview and a move's handoff expire; every other question waits (AP05). */
  expiresAt?: Date | null;
  /** The flow's own expired line (AP18). */
  expiredLine?: LineKey | null;
  /** The worker that asks, by its name, which every question it asks opens with, an action's too (WK34). */
  asks?: string;
}

export interface QuestionRow {
  id: number; chat: number; person: number; kind: string; shows: string; details: string | null; subject: Subject | null; snapshot: string | null;
  buttons: Choice[]; version: number; state: QuestionState; answer: string | null; by_person: number | null; decided_at: Date | null;
  asked_at: Date; expires_at: Date | null; expired_line: LineKey | null; done_at: Date | null; platform_id: string | null; shown: string | null;
  tries: number; next_try_at: Date | null;
}

export const YES_OR_WITHDRAW = (): Choice[] => [{ label: line("buttonApprove"), role: "approve" }, { label: line("buttonWithdraw"), role: "withdraw" }];

/** A question that cannot be asked as it is, with the line that says why. */
export class QuestionRefused extends Error {
  constructor(readonly said: Line) { super(said); this.name = "QuestionRefused"; }
}

/** A question's buttons: every one that asks has Withdraw, a choice question too, the default one when its flow names none (AP16). */
function buttonsOf(named: Choice[] | undefined, kind: string): Choice[] {
  const buttons = named ?? YES_OR_WITHDRAW();
  return KINDS.get(kind)?.tells || buttons.some((b) => b.role === "withdraw") ? buttons : [...buttons, { label: line("buttonWithdraw"), role: "withdraw" }];
}

/** How a message reads on each platform, as its adapter formats it. */
const SHOWN: Record<Platform, (text: string, opts: Shape) => string> = { discord: discordContent, telegram: (text, opts) => shaped(text, opts).text };

/**
 * Whether a question fits its platform in every state it can come to show, its result line above it included, and
 * each of its buttons too (AP15 AP21): a question that fits now and not once decided could never lose its buttons.
 */
function fits(platform: Platform, q: Pick<QuestionRow, "shows" | "details" | "subject" | "buttons" | "expired_line">, asker: string): boolean {
  const limit = LIMITS[platform];
  if (q.buttons.some((b) => b.label.length > limit.label)) return false;
  const at = new Date(0);
  const base = { ...q, id: 0, version: 1, by_name: asker, decided_at: at };
  const states: Partial<QuestionRow>[] = [{ state: "open" }, { state: "approved" }, { state: "withdrawn" }, { state: "expired" }, { state: "stale" }, { state: "failed" },
    ...q.buttons.map((b) => ({ state: "chosen" as const, answer: b.label }))];
  return states.every((s) => {
    const v = questionView({ ...base, ...s } as QuestionRow & { by_name: string }, "UTC");
    return SHOWN[platform](v.text, v).length <= limit.text;
  });
}

/** A question as its kind makes it: built from the proposal by a kind that builds, else shown as the flow words it. */
async function made(deps: KindDeps, kind: string, q: { shows?: string; details?: string | null; proposal?: Record<string, unknown> | null }, person: number): Promise<Built | { shows: string; details: string | null; subject: null; snapshot: null }> {
  const k = KINDS.get(kind);
  if (!k || !!q.proposal !== !!k.build || (!k.build && !q.shows)) throw new QuestionRefused(line("questionUnknownKind", { kind }));
  if (k.build) return await k.build(deps, q.proposal!, person);
  return { shows: q.shows!, details: q.details ?? null, subject: null, snapshot: null };
}

/** Refuses a question that would not fit its chat's platform, before anything is stored. */
async function mustFit(sql: SQL, chat: number, person: number, q: Pick<QuestionRow, "shows" | "details" | "subject" | "buttons" | "expired_line">): Promise<void> {
  const rows = await sql`select c.platform, p.name from chats c, people p where c.id = ${chat} and p.id = ${person}` as { platform: Platform; name: string }[];
  if (!rows[0]) throw new QuestionRefused(line("mcpNoChat"));
  if (!fits(rows[0].platform, q, rows[0].name)) throw new QuestionRefused(line("questionTooLong", { most: LIMITS[rows[0].platform].text, label: LIMITS.discord.label }));
}

/** Asks: one row, which the posting side shows as one message with its buttons (AP01 X24). Two actions are two questions. */
export async function ask(deps: KindDeps, q: Asking, at: Date): Promise<number> {
  const built: Omit<Partial<Built>, "subject" | "snapshot"> & { shows: string; subject: Subject | null; snapshot: string | null } = await made(deps, q.kind, q, q.person);
  const b = q.asks === undefined ? built : { ...built, shows: line("workerAsks", { name: q.asks, question: built.shows }) };
  // What the flow built wins over what the asker passed: its buttons and its time limit are the flow's (AP05 AP20).
  const buttons = buttonsOf(b.buttons ?? q.buttons, q.kind);
  const expiresAt = b.expiresAt ?? q.expiresAt ?? null;
  const expiredLine = b.expiredLine ?? q.expiredLine ?? null;
  await mustFit(deps.sql, q.chat, q.person, { shows: b.shows, details: b.details ?? null, subject: b.subject, buttons, expired_line: expiredLine });
  const rows = await deps.sql`insert into questions (chat, person, kind, plugin, shows, details, subject, snapshot, buttons, asked_at, expires_at, expired_line)
                              values (${q.chat}, ${q.person}, ${q.kind}, ${pluginOfKind(q.kind)}, ${b.shows}, ${b.details ?? null}, ${b.subject}, ${b.snapshot}, ${JSON.stringify(buttons)}::text::jsonb,
                                      ${at}, ${expiresAt}, ${expiredLine}) returning id` as { id: number }[];
  return Number(rows[0]!.id);
}

/**
 * A request corrected before anyone answered: the same question, a newer version, so the same message is edited and
 * a press on the older one approves nothing (AP14 AP07). Its kind builds it again from the one value it reads now.
 */
export async function correct(deps: KindDeps, id: number, change: { shows?: string; details?: string | null; proposal?: Record<string, unknown> | null }): Promise<boolean> {
  const row = (await deps.sql`select * from questions where id = ${id}` as QuestionRow[])[0];
  if (!row) return false;
  const b = await made(deps, row.kind, change, Number(row.person));
  // Its buttons may say how much they do, so they are the newer version's too.
  const buttons = "buttons" in b && b.buttons ? buttonsOf(b.buttons, row.kind) : row.buttons;
  await mustFit(deps.sql, Number(row.chat), Number(row.person), { ...row, shows: b.shows, details: b.details ?? null, subject: b.subject, buttons });
  const rows = await deps.sql`update questions set shows = ${b.shows}, details = ${b.details ?? null}, subject = ${b.subject}, snapshot = ${b.snapshot}, buttons = ${JSON.stringify(buttons)}::text::jsonb, version = version + 1
                              where id = ${id} and state = 'open' returning id`;
  return rows.length > 0;
}

/** The person an agent's own question is for, when no person's message started the work: the last person who wrote in that chat (AP04). */
export async function askerOf(sql: SQL, chat: number): Promise<number | null> {
  const rows = await sql`select person from messages where chat = ${chat} and kind = 'person' and person is not null order by id desc limit 1` as { person: number }[];
  if (rows[0]) return Number(rows[0].person);
  const own = await sql`select person from chats where id = ${chat}` as { person: number }[];
  return own[0] ? Number(own[0].person) : null;
}

export type Outcome = { decided: false; look?: QuestionRow; index?: number } | { decided: true; row: QuestionRow; approve: boolean };

/**
 * One press on a question, decided in one transaction with the row held. A decided question, and one past its time,
 * change nothing whichever button (AP15 AP18); someone else's press changes nothing (AP04); Withdraw by the person who
 * asked withdraws it (AP16); a press on an older version changes nothing (AP07); Approve on what changed since is stale
 * and runs nothing (AP19); else it is approved, or the choice made.
 */
export async function decide(deps: KindDeps, id: number, version: number, index: number, person: number | null, at: Date): Promise<Outcome> {
  return await deps.sql.begin(async (tx) => {
    const row = (await tx`select * from questions where id = ${id} for update` as QuestionRow[])[0];
    const button = row?.buttons[index];
    if (!row || !button || row.state !== "open" || (row.expires_at && at >= new Date(row.expires_at))) return { decided: false };
    if (!row.expires_at && dayLong().includes(row.kind) && at.getTime() - new Date(row.asked_at).getTime() >= QUESTION_LIFE_MS) return { decided: false };
    if (person !== Number(row.person)) return { decided: false };
    // A look decides nothing, whatever the version: the question stays open with its buttons (X32).
    if (button.role === "look") return { decided: false, look: row, index };
    const set = async (state: QuestionState, answer: string | null) =>
      (await tx`update questions set state = ${state}, answer = ${answer}, by_person = ${person}, decided_at = ${at} where id = ${id} returning *` as QuestionRow[])[0]!;
    if (button.role === "withdraw") return { decided: true, row: await set("withdrawn", null), approve: false };
    if (version !== Number(row.version)) return { decided: false };
    const kind = KINDS.get(row.kind);
    if (row.snapshot !== null && row.subject && kind?.current && (await kind.current({ ...deps, sql: tx }, row.subject)) !== row.snapshot) {
      return { decided: true, row: await set("stale", null), approve: true };
    }
    const decided = await set(button.role === "approve" ? "approved" : "chosen", button.label);
    if (button.role !== "approve" || !kind?.yes) return { decided: true, row: decided, approve: button.role === "approve" };
    if (!(await kind.yes({ ...deps, sql: tx }, decided))) {
      await tx`update questions set state = 'open', answer = null, by_person = null, decided_at = null where id = ${id}`;
      return { decided: false };
    }
    return { decided: true, row: (await tx`update questions set done_at = ${at} where id = ${id} returning *` as QuestionRow[])[0]!, approve: true };
  });
}

/** Runs what a question's own kind shows on a look press (X32). */
export async function lookAt(deps: KindDeps, row: QuestionRow, index = 0, said?: string): Promise<void> {
  await KINDS.get(row.kind)?.look?.(deps, row, index, said);
}

/** Runs what a question's own kind runs once Approve decided it (AP21): never another kind's. */
export async function follow(deps: KindDeps, row: QuestionRow): Promise<void> {
  await KINDS.get(row.kind)?.run?.(deps, row);
}

/**
 * The one door to a yes: the row, claimed once and only by its own kind, only while it is approved and not yet used
 * (AP21). Two claims at once get it once. A kind that runs nothing on a yes, such as an agent's free question, has no
 * yes to give.
 */
export async function claim(sql: SQL, id: number, kind: string, at: Date): Promise<QuestionRow | null> {
  if (!actsOnYes(kind)) return null;
  const rows = await sql`update questions set done_at = ${at} where id = ${id} and kind = ${kind} and state = 'approved' and done_at is null returning *` as QuestionRow[];
  return rows[0] ?? null;
}

/** How long a question waits for its press: no press in a day is a no (AP05). */
export const QUESTION_LIFE_MS = 24 * 60 * 60_000;

/** The kinds that wait a day. One no flow registered, such as a switched-off plugin's, is left alone. */
const dayLong = (): string[] => [...KINDS].filter(([, k]) => !k.tells && !k.stays).map(([name]) => name);

/** A question whose time passed loses its buttons and says it expired; a later press does nothing (AP05 AP18). */
export async function expire(sql: SQL, at: Date): Promise<void> {
  await sql`update questions set state = 'expired', decided_at = ${at} where state = 'open' and (expires_at <= ${at}
              or (expires_at is null and asked_at <= ${new Date(at.getTime() - QUESTION_LIFE_MS)} and kind = any(${sql.array(dayLong(), "text")})))`;
}

// ---- A setting changed by a question, the one kind built so far (AP13) ----

type SettingSubject = Subject & { name: SettingKey; to: string };

const settingNow = (deps: KindDeps, name: SettingKey): string =>
  (SETTINGS[name].text as (v: unknown) => string)(readSettings(deps.settingsFile).settings[name]);

/** A setting change, asked as a question (AP13): the setting and the value Approve sets. */
export const settingQuestion = (chat: number, person: number, name: SettingKey, to: string): Asking => ({ chat, person, kind: "setting", proposal: { name, to } });

registerKind("setting", {
  /**
   * The setting's value is read once: the question shows it and keeps it (AP12 AP19). A setting the Board does not
   * change, such as its own address (X16), or a value that is none, is refused.
   */
  build(deps, p) {
    const name = p.name as SettingKey;
    const to = typeof p.to === "string" ? p.to : "";
    if (!Object.hasOwn(SETTINGS, String(name)) || SETTINGS[name].where !== "board" || "reason" in SETTINGS[name].parse(to)) throw new QuestionRefused(line("questionBadSetting", { setting: String(p.name ?? ""), value: to }));
    const was = settingNow(deps, name);
    const subject: SettingSubject = { what: line(SETTINGS[name].label), name, to };
    return { shows: line("questionSetting", { setting: subject.what, from: was, to }), subject, snapshot: was };
  },
  current: (deps, s) => settingNow(deps, (s as SettingSubject).name),
  /**
   * The setting is set under the settings' one lock, and only while it is still what the question showed: a save that
   * came first makes the yes stale, and it runs nothing; whoever asked asks again with what is there now (AP19). A
   * save the file refuses (one that does not read, or a copy) changes nothing, and the question says so the same way.
   */
  async run(deps, row) {
    await underSettingsLock(deps.sql, async (tx) => {
      const mine = await claim(tx, row.id, "setting", deps.clock.now());
      if (!mine) return;
      const s = mine.subject as SettingSubject;
      if (settingNow(deps, s.name) !== mine.snapshot) { await tx`update questions set state = 'stale' where id = ${row.id}`; return; }
      if (!saveSettings(deps.settingsFile, { [s.name]: s.to }, readSettings(deps.settingsFile).version).ok) await tx`update questions set state = 'stale' where id = ${row.id}`;
    });
  },
});

// ---- A machine’s approved slot limit (SL10) ----

type MachineSubject = Subject & { machine: string; to: string };
const maximumNow = (deps: KindDeps, machine: string) => String(machineSlots(readSettings(deps.settingsFile), machine).maxWorking);

registerKind("machine-setting", {
  async build(deps, p) {
    const to = typeof p.to === "string" ? p.to : "";
    if (p.name !== "maxWorking" || "reason" in parseSlot("maxWorking", to)) throw new QuestionRefused(line("questionBadSetting", { setting: String(p.name ?? ""), value: to }));
    const machines = await deps.sql`select machine, name from machines where (machine = ${String(p.machine ?? "")} or name = ${String(p.machine ?? "")}) and state = 'joined'` as { machine: string; name: string }[];
    if (machines.length !== 1) throw new QuestionRefused(line("chatNoMachine", { machine: String(p.machine ?? "") }));
    const m = machines[0]!;
    const was = maximumNow(deps, m.machine);
    const what = line("questionMachineMaximum", { machine: m.name });
    const rec = await recommend(deps.sql, readSettings(deps.settingsFile), m.machine, deps.clock.now());
    return { shows: line("questionSetting", { setting: what, from: was, to }),
      details: rec && Number(to) > rec.fits ? line("slotsAbove", { fits: rec.fits }) : null,
      subject: { what, machine: m.machine, to }, snapshot: was };
  },
  current: (deps, s) => maximumNow(deps, (s as MachineSubject).machine),
  async run(deps, row) {
    await underSettingsLock(deps.sql, async (tx) => {
      const mine = await claim(tx, row.id, "machine-setting", deps.clock.now());
      if (!mine) return;
      const s = mine.subject as MachineSubject;
      if (maximumNow(deps, s.machine) !== mine.snapshot || !(await tx`select 1 from machines where machine = ${s.machine} and state = 'joined'`).length
        || !saveMachineSlots(deps.settingsFile, readSettings(deps.settingsFile).version, s.machine, { maxWorking: s.to }).ok) {
        await tx`update questions set state = 'stale' where id = ${row.id}`;
      }
    });
  },
});

/** The whole answer of an agent whose preview already says it all: it posts nothing. */
export const QUIET = "NO_REPLY";

// ---- Showing questions ----

/** What a question's message shows now: the question, its result above it once decided, its buttons only while open (AP15). */
export function questionView(q: QuestionRow & { by_name: string | null }, zone: string): { text: string; lead?: string; folded?: string; quoted?: string; strip?: boolean; card?: boolean; buttons: Button[] } {
  // What a look put in the message's box goes with its buttons.
  const waits = typeof q.subject?.step === "string";
  const box = { ...(typeof q.subject?.quoted === "string" ? { quoted: q.state === "open" ? q.subject.quoted : "" } : {}), ...(waits ? { strip: q.state === "open" } : {}) };
  const folded = q.details ? { folded: q.details } : {};
  const when = q.decided_at ? shownTime(new Date(q.decided_at), zone) : "";
  const by = q.by_name ?? "";
  // Its small last line says what to press, which a decided question no longer has.
  const shows = q.shows.replace(/\n+-# [^\n]*$/, "");
  const above = (text: string, lead?: string) => ({ text: `${text}\n${shows}`, ...(lead ? { lead } : {}), ...folded, buttons: [] as Button[] });
  const settled = q.state === "open" ? null : KINDS.get(q.kind)?.settled?.(q);
  if (settled) return { text: settled, ...(KINDS.get(q.kind)?.small ? { card: true } : {}), ...box, buttons: [] };
  switch (q.state) {
    case "open": return { text: q.shows, ...folded, ...box, buttons: q.buttons.map((b, i) => ({ id: `q:${q.id}:${q.version}:${i}`, label: b.label, kind: waits || KINDS.get(q.kind)?.tells || b.plain ? "plain" : b.role === "approve" ? "yes" : b.role === "withdraw" ? "no" : "plain", ...(b.menu ? { menu: b.menu } : {}), ...(b.box ? { box: b.box } : {}) })) };
    case "approved": {
      const leads = KINDS.get(q.kind)?.leads;
      return above(line("questionApproved", { person: by, time: when }), line(!leads ? "leadApproved" : q.done_at ? leads.done : leads.pending));
    }
    case "chosen": return above(line("questionChose", { choice: q.answer ?? "", person: by, time: when }));
    case "withdrawn": return above(line("questionWithdrawn", { person: by, time: when }), line("leadQuestionWithdrawn"));
    // A flow's own expired line may name what the question was about, such as the chat a delete preview named (CH60).
    case "expired": return above(line(q.expired_line ?? "questionExpired", { chat: q.subject?.what ?? "" }));
    case "stale": return above(line("questionChanged", { what: q.subject?.what ?? q.shows }));
    // What could not be done, and why, in the flow's own words: never that something changed when nothing did (AP15).
    case "failed": return above(line("questionFailed", { reason: String(q.subject?.failed ?? "") }), line(KINDS.get(q.kind)?.leads?.failed ?? "leadUndoFailed"));
  }
}

export interface QuestionDeps extends SendDeps { sql: SQL; apps: Partial<Record<Platform, ChatApp>> }

/** The chats with a question to post or to edit. */
export async function chatsWithQuestions(sql: SQL): Promise<number[]> {
  return (await sql.unsafe(`select distinct q.chat from questions q where ${questionDeliveryPending("q")} order by q.chat`) as { chat: number }[]).map((r) => Number(r.chat));
}

/** Posts each new question of a chat and edits each whose state or version changed, through the store (AP01 AP14 AP15). */
export async function keepQuestions(deps: QuestionDeps, chatId: number): Promise<void> {
  const { sql, clock } = deps;
  const chat = (await sql`select * from chats where id = ${chatId}` as { id: number; name: string; platform: Platform; place: string | null; gone_at: Date | null }[])[0];
  const app = chat && deps.apps[chat.platform];
  // Where the bot lacks a right, nothing is posted there, a question neither (IH15); nor where the channel is gone (CH37).
  if (!chat || !app || !chat.place || chat.gone_at || (await blocked(sql, chat.platform, chat.place))) return;
  const place = chat.place;
  const zone = readSettings(deps.settingsFile).settings.timeZone;
  // One a person pressed comes first: its buttons are off until it is edited, and many others may wait to be. Then what
  // is new, in its order, and then the edits from the newest up, since a platform takes few and the newest is what is on screen.
  const rows = await sql.unsafe(`select q.*, p.name as by_name from questions q left join people p on p.id = q.by_person
                         where q.chat = $1 and ${questionDeliveryPending("q")}
                         order by q.platform_id is not null and (q.shown is null or q.by_person is not null) desc, q.platform_id is null desc,
                                  case when q.platform_id is null then q.id else -q.id end`, [chatId]) as (QuestionRow & { by_name: string | null })[];
  for (const q of rows) {
    // The buttons of a long write report wait for every preceding part (MS22).
    if (q.kind === "zone-undo" && typeof q.subject?.after === "number" && (await sql`select 1 from posts where chat = ${chatId} and id <= ${q.subject.after} and delivered_at is null and refused_at is null limit 1`).length) continue;
    if (q.next_try_at && new Date(q.next_try_at) > clock.now()) continue;
    const v = questionView(q, zone);
    // What the message shows is its state and version: each changes it once, and nothing else does.
    const want = `${q.state}:${q.version}`;
    // One a plugin took away: gone from the chat, or never posted. One the platform keeps for good stays as it was (PG05).
    if (q.subject?.away === true) {
      const gone = q.platform_id ? await app.remove(place, q.platform_id) : "done";
      if (gone === "done" || gone === "refused") await sql`update questions set shown = ${want}, tries = 0, next_try_at = null where id = ${q.id}`;
      else await sql`update questions set tries = tries + 1, next_try_at = ${typeof gone === "object" && gone.retryAt ? gone.retryAt : retryAt(readSettings(deps.settingsFile).settings, Number(q.tries) + 1, clock.now())} where id = ${q.id}`;
      continue;
    }
    await send(deps, chat, Number(q.tries), () => (q.platform_id ? app.edit(place, q.platform_id, v.text, v) : app.post(place, v.text, q.subject?.silent === true ? { ...v, silent: true } : v)), async (r) => {
      if (r.ok) await sql`update questions set platform_id = ${r.id}, shown = ${want}, tries = 0, next_try_at = null where id = ${q.id}`;
      // A message somebody deleted has nothing left to change: another try would only hold up the chat's other messages.
      else if (r.gone) { await sql`update questions set shown = ${want}, tries = 0, next_try_at = null where id = ${q.id}`; return "settled"; }
      else await sql`update questions set tries = ${r.tries}, next_try_at = ${r.next} where id = ${q.id}`;
    }, !q.platform_id);
  }
}
