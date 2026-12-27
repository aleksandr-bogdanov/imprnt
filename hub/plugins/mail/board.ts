import type { SQL } from "bun";
import { entryChat, findPreset, freeName, line, ln, nameKey, personServer, presetFor, presetId, presetName, press, readSettings, STEPS, type ChatRow, type Form, type Input, type Line, type Page, type Pressed, type SettingsView } from "imprnt-hub/plugin";
import { boxName, changePassword, connectMailbox, HOSTS, MAIL_PORT, mailbox, mailboxes, removeMailbox, setFiling, setMarkRead, setOldFolders, type MailDeps, type Mailbox } from "./boxes.ts";
import { mailLine, statusOf } from "./check.ts";
import { goesByView, pressGoesBy } from "./goes-by.ts";
import { listView, pressList } from "./lists.ts";

// A person's mailboxes on the Plugins page (ML02 ML05 ML08): connect, pause and remove them, say what is done to mail that is done,
// and pick the chat that lists the mail and the preset that reads it. The Hub draws what this declares.

const OTHER = "other";
/** The chat choice that makes one. */
const NEW = "new";
const HOST_NAMES = { icloud: "mailHostIcloud", gmail: "mailHostGmail", yandex: "mailHostYandex" } as const;
type Known = keyof typeof HOSTS;
const KNOWN = Object.keys(HOSTS) as Known[];
/** What each host calls its things, and its page where an app password is made. */
const HOST_WORDS = {
  icloud: { address: "mailSignInIcloud", such: "name@icloud.com", help: "mailSignInIcloudAbout", password: "mailPasswordIcloud", about: "mailPasswordIcloudAbout", like: "abcd-efgh-ijkl-mnop", url: "https://account.apple.com/account/manage" },
  gmail: { address: "mailSignInGmail", such: "name@gmail.com", help: undefined, password: "mailPasswordLabel", about: "mailPasswordGmailAbout", like: "abcd efgh ijkl mnop", url: "https://myaccount.google.com/apppasswords" },
  yandex: { address: "mailSignInYandex", such: "name@yandex.com", help: undefined, password: "mailPasswordLabel", about: "mailPasswordYandexAbout", like: undefined, url: "https://id.yandex.com/security" },
} as const;

const onDiscord = async (sql: SQL, person: number): Promise<boolean> => (await sql`select 1 from accounts where person = ${person} and platform = 'discord'`).length > 0;
/** The chats a person may have their mail listed in: any open chat of theirs but General (ML21). */
const mayList = async (sql: SQL, person: number): Promise<ChatRow[]> =>
  await sql`select * from chats where person = ${person} and state in ('open', 'making') and gone_at is null and not general order by name` as ChatRow[];

/** A person's mailboxes as data. */
export async function mailView(d: Pick<MailDeps, "sql" | "home" | "clock">, page: Page, person: number, pressed?: Pressed): Promise<SettingsView> {
  const { sql } = d;
  const agents = readSettings(d.home.settings).agents;
  const [mine] = await sql`select chat, preset, debug, old_folders, mark_read from mail_people where person = ${person}` as { chat: string | null; preset: string | null; debug: boolean; old_folders: boolean; mark_read: boolean }[];
  const discord = await onDiscord(sql, person);
  const chats = (await mayList(sql, person)).map((c) => ({ value: String(c.id), label: c.name }));
  const own = presetFor(agents, String(person))?.preset;
  const typed = pressed?.typed;
  const text = (name: string, label: Line, help?: Line, kind: Input["kind"] = "text"): Input => ({ id: name, name, label, kind, value: [kind === "secret" ? "" : typed?.[name] ?? ""], ...(help ? { help } : {}) });
  // On Discord the Hub can make the chat; on Telegram a person adds the bot to a group and picks it (ML05).
  const chat = (value: string): Input => ({ id: "chat", name: "chat", label: line("mailChatLabel"), kind: "choice", value: [value], help: line(discord ? "mailChatAbout" : "mailChatAboutTelegram"),
    choices: [...(discord ? [{ value: NEW, label: line("mailChatNew") }] : [{ value: "", label: line("mailChatNone") }]), ...chats] });
  const secret = (name: string, host: Known | undefined): Input => {
    const w = host && HOST_WORDS[host];
    return { ...text(name, line(w?.password ?? "mailPasswordLabel"), line(w?.about ?? "mailPasswordAbout"), "secret"), ...(w ? { placeholder: w.like, link: { label: line("mailPasswordMake", { password: String(line(w.password)).toLowerCase() }), url: w.url } } : {}) };
  };
  const boxes = await mailboxes(sql, person);
  const kept = chats.some((c) => c.value === String(mine?.chat));
  return {
    items: await Promise.all(boxes.map(async (b) => {
      const fields = { person, box: b.id };
      return {
        id: `mailbox:${b.id}`, title: boxName(b), subtitle: ln(page, "mailBoxServer", { host: b.host, name: b.sign_in }), state: b.away_since ? "bad" as const : b.state === "paused" ? "idle" as const : "on" as const,
        lines: [mailLine(page, statusOf(b)), ...(b.away_why ? [ln(page, "mailAwayNow", { reason: b.away_why })] : []), line(b.approved_at === null ? mine?.mark_read ? "mailBoxRead" : "mailBoxLeft" : mine?.mark_read ? "mailBoxBoth" : "mailBoxMoves")],
        controls: [
          b.state === "paused" ? press("resume", ln(page, "buttonMailResume"), "/plugins/mail/resume", fields) : press("pause", ln(page, "buttonMailPause"), "/plugins/mail/pause", fields),
          press("remove", ln(page, "settingRemove"), "/plugins/mail/remove", fields, "danger", { confirm: await leaves(sql, page, b) }),
        ],
        forms: [{ id: `mail-password:${b.id}`, title: ln(page, "mailPasswordChange"), inputs: [secret("password", KNOWN.find((h) => HOSTS[h] === b.host))], submit: press("password", ln(page, "settingsSave"), "/plugins/mail/password", fields) }],
      };
    })),
    ...(boxes.length ? {
      forms: [{ id: `mail-choose:${person}`, title: ln(page, "mailChooseHeading"),
        inputs: [
          { ...chat(kept ? String(mine!.chat) : ""), choices: [...(kept ? [] : [{ value: "", label: line("mailChatNone") }]), ...(discord ? [{ value: NEW, label: line("mailChatNew") }] : []), ...chats] },
          { id: "preset", name: "preset", label: line("mailPresetLabel"), kind: "choice", value: [mine?.preset && findPreset(agents, mine.preset) ? mine.preset : ""], help: line("mailPresetAbout"),
            choices: [{ value: "", label: own ? line("mailPresetOwn", { setup: presetName(own) }) : line("personHouseholdNone") }, ...agents.presets.map((p) => ({ value: presetId(p), label: presetName(p) }))] },
          { id: "read", name: "read", label: line("mailReadLabel"), kind: "switch", value: mine?.mark_read ? ["on"] : [], help: line("mailReadAbout") },
          { id: "move", name: "move", label: line("mailMoveLabel"), kind: "switch", value: boxes.some((b) => b.approved_at !== null) ? ["on"] : [], help: line("mailMoveAbout") },
          { id: "old", name: "old", label: line("mailMoveOldLabel"), kind: "switch", value: mine?.old_folders ? ["on"] : [], help: line("mailMoveOldAbout"), when: { input: "move", values: ["on"] } },
          { id: "debug", name: "debug", label: line("mailDebugLabel"), kind: "switch", value: mine?.debug ? ["on"] : [], help: line("mailDebugAbout") },
        ],
        submit: press("choose", ln(page, "settingsSave"), "/plugins/mail/choose", { person }) } satisfies Form],
      tables: [{ title: line("mailListHeading"), symbol: "folder", lists: await Promise.all(boxes.map((b) => listView(sql, page, b, pressed))) }, await goesByView(sql, page, person, pressed)],
    } : { empty: ln(page, "mailNoneYet") }),
    add: [{ id: `mail-connect:${person}`, title: ln(page, "mailConnectHeading"),
      inputs: [
        { id: "host", name: "host", label: line("mailHostLabel"), kind: "choice", value: [typed?.host ?? KNOWN.find((h) => !boxes.some((b) => b.host === HOSTS[h])) ?? KNOWN[0]!], choices: [...KNOWN.map((h) => ({ value: h, label: line(HOST_NAMES[h]) })), { value: OTHER, label: line("mailHostOther") }] },
        { ...text("server", line("mailServerLabel"), line("mailServerAbout")), when: { input: "host", values: [OTHER] } },
        // Each host has fields of its own, in its own words; what is typed for one is not sent as another's.
        ...KNOWN.flatMap((h): Input[] => { const w = HOST_WORDS[h], when = { input: "host", values: [h] }; return [
          { ...text(`signIn-${h}`, line(w.address), w.help && line(w.help)), placeholder: w.such, explained: true, when }, { ...secret(`password-${h}`, h), when }]; }),
        { ...text(`signIn-${OTHER}`, line("mailSignInLabel")), when: { input: "host", values: [OTHER] } },
        { ...secret(`password-${OTHER}`, undefined), when: { input: "host", values: [OTHER] } },
        text("addresses", line("mailAddressesLabel"), line("mailAddressesAbout")),
        ...(boxes.length || kept ? [] : [chat(typed?.chat ?? (discord ? NEW : ""))]),
      ],
      submit: press("connect", ln(page, "buttonMailConnect"), "/plugins/mail/connect", { person }, "primary") }],
  };
}

/** What Remove asks: with what would be forgotten while it is still open or untold. */
async function leaves(sql: SQL, page: Page, b: Mailbox): Promise<string> {
  const [n] = await sql`select count(*) filter (where live in ('act', 'hand'))::int as open, count(*) filter (where reported_at is null and state in ('new', 'unread', 'judged', 'told'))::int as untold from mails where mailbox = ${b.id} and gone_at is null` as { open: number; untold: number }[];
  return n!.open || n!.untold ? ln(page, "confirmRemoveMailboxOpen", { mailbox: boxName(b), open: n!.open, untold: n!.untold }) : ln(page, "confirmRemoveMailbox", { mailbox: boxName(b) });
}

/** Makes the Mail chat: a chat like any other, through the steps of one, that starts out knowing what it is for (ML05). */
async function makeMailChat(d: MailDeps, person: number): Promise<void> {
  const agents = readSettings(d.home.settings).agents;
  const setup = presetFor(agents, String(person));
  const general = await entryChat(d.sql, person);
  const server = await personServer(d.sql, person);
  const at = d.clock.now();
  await d.sql.begin(async (tx) => {
    const name = await freeName(tx, line("mailChatName"));
    const [chat] = await tx`insert into chats (person, platform, place, server, name, name_key, machine, preset, preset_follows, model, engine, state, added_at)
                            values (${person}, 'discord', null, ${server}, ${name}, ${nameKey(name)}, ${setup?.machine ?? agents.householdMachine ?? d.machine}, ${setup?.id ?? null}, true, null, ${setup?.preset.engine ?? null}, 'making', ${at}) returning id` as { id: number }[];
    for (const [i, step] of STEPS.entries()) await tx`insert into chat_steps (chat, step, ordinal, asked_from, result) values (${chat!.id}, ${step}, ${i}, ${general?.id ?? null}, ${step === "brief" ? { brief: line("mailChatBrief") } : null})`;
    await listIn(tx, person, Number(chat!.id));
  });
}

/** Lists a person's mail in a chat. */
async function listIn(sql: SQL, person: number, chat: number): Promise<void> {
  await sql`insert into mail_people (person, chat) values (${person}, ${chat}) on conflict (person) do update set chat = excluded.chat`;
}

/** Gives the mail the chat a person picked; false when it is none of theirs. */
async function pickChat(d: MailDeps, person: number, chat: string): Promise<boolean> {
  if (chat === NEW && await onDiscord(d.sql, person)) { await makeMailChat(d, person); return true; }
  if (!(await mayList(d.sql, person)).some((c) => String(c.id) === chat)) return false;
  await listIn(d.sql, person, Number(chat));
  return true;
}

/** Carries out a press; null when its mailbox is not there. */
export async function pressMail(d: MailDeps, act: string, person: number, text: (name: string) => string, all: (name: string) => string[]): Promise<Pressed | null> {
  const { sql } = d;
  const done = (notice: Line): Pressed => ({ notice, refused: false });
  if (act === "connect") {
    const typed = Object.fromEntries(["host", "server", "addresses", "chat", ...[...KNOWN, OTHER].map((h) => `signIn-${h}`)].map((k) => [k, text(k)]));
    const refused = (notice: Line): Pressed => ({ notice, refused: true, typed });
    const [mine] = await sql`select 1 from mail_people where person = ${person} and chat is not null`;
    if (!mine && !text("chat")) return refused(line("mailPickChat"));
    const [server, port] = text("server").split(":");
    const host = text("host"), known = HOSTS[host as Known];
    const signIn = text(`signIn-${host}`), more = text("addresses").split(/[\s,;]+/).filter(Boolean), own = signIn.includes("@") && !more.includes(signIn) ? [signIn] : [];
    // The first address names the mailbox: on iCloud one of the person's own domain, elsewhere the one they sign in with.
    const addresses = host === "icloud" ? [...more, ...own] : [...own, ...more];
    const made = await connectMailbox(d, person, { host: known ?? server ?? "", port: known || port === undefined ? MAIL_PORT : Number(port), signIn, addresses, password: text(`password-${host}`) });
    if ("why" in made) return refused(line("mailNotConnected", { reason: made.why }));
    const name = boxName((await mailbox(sql, made.id))!);
    // Its list of folders comes next, so it opens by itself.
    return !mine && !(await pickChat(d, person, text("chat"))) ? { notice: line("mailPickChat"), refused: true } : { ...done(line(known === HOSTS.gmail ? "mailConnectedGmail" : "mailConnected", { mailbox: name })), at: `mail-list:${made.id}` };
  }
  if (act === "choose") {
    const preset = text("preset");
    const [mine] = await sql`select chat from mail_people where person = ${person}` as { chat: string | null }[];
    if (preset && !findPreset(readSettings(d.home.settings).agents, preset)) return { notice: line("presetGone"), refused: true };
    if (text("chat") !== String(mine?.chat ?? "") && !(await pickChat(d, person, text("chat")))) return { notice: line("mailPickChat"), refused: true };
    await sql`insert into mail_people (person, preset, debug) values (${person}, ${preset || null}, ${text("debug") === "on"}) on conflict (person) do update set preset = excluded.preset, debug = excluded.debug`;
    await setMarkRead(d, person, text("read") === "on");
    await setFiling(d, person, text("move") === "on");
    await setOldFolders(d, person, text("move") === "on" && text("old") === "on");
    return done(line("settingsSaved"));
  }
  const own = await pressGoesBy(d, act, person, text);
  if (own) return own;
  const box = await mailbox(sql, Number(text("box")));
  if (!box || box.person !== person) return null;
  const said = { mailbox: boxName(box) };
  switch (act) {
    case "password": {
      const why = await changePassword(d, box, text("password"));
      return why ? { notice: line("mailPasswordNot", { reason: why }), refused: true } : done(line("mailPasswordSet", said));
    }
    case "pause": await sql`update mailboxes set state = 'paused' where id = ${box.id}`; return done(line("mailPaused", said));
    case "resume": await sql`update mailboxes set state = 'on', tried_at = null, away_since = null, away_why = null where id = ${box.id}`; return done(line("mailResumed", said));
    case "remove": await removeMailbox(d, box); return done(line("mailRemoved", said));
    default: return await pressList(d, act, box, text, all);
  }
}
