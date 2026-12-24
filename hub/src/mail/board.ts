import type { SQL } from "bun";
import { entryChat, type ChatRow } from "../chat/posts.ts";
import { personServer } from "../chat/servers.ts";
import { STEPS } from "../chat/lifecycle.ts";
import { freeName, nameKey } from "../chat/names.ts";
import { findPreset, presetFor, presetId, presetName } from "../engines/presets.ts";
import { ln, press } from "../board/api/parts.ts";
import type { Form, Input } from "../board/api/types.ts";
import type { MailView } from "../board/api/types-accounts.ts";
import { controlHtml, esc, t, type Page } from "../board/html.ts";
import { when } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { boxName, changePassword, connectMailbox, HOSTS, MAIL_PORT, mailbox, mailboxes, removeMailbox, type MailDeps, type Mailbox } from "./boxes.ts";
import { mailLine, statusOf } from "./check.ts";
import { sizeWords } from "./content.ts";
import { startTrial, trialCost } from "./trial.ts";
import { deleteSave, savesOf } from "./save.ts";

// A person's mailboxes on their page in Settings (ML02 ML05 ML07): connect, pause and remove them, start the trial run,
// and pick the chat that lists the mail and the presets that read it. The page is drawn from the same data the API gives.

/** What a press on this part of the page did, and what was typed when it did not. The password is never among it. */
export interface MailPress { notice: Line; refused: boolean; typed?: Record<string, string> }

const OTHER = "other";
/** The chat choice that makes one. */
const NEW = "new";
const HOST_NAMES = { icloud: "mailHostIcloud", gmail: "mailHostGmail", yandex: "mailHostYandex" } as const;

const onDiscord = async (sql: SQL, person: number): Promise<boolean> => (await sql`select 1 from accounts where person = ${person} and platform = 'discord'`).length > 0;
/** The chats a person may have their mail listed in: any open chat of theirs but General (ML21). */
const mayList = async (sql: SQL, person: number): Promise<ChatRow[]> =>
  await sql`select * from chats where person = ${person} and state in ('open', 'making') and gone_at is null and not general order by name` as ChatRow[];

/** A person's mailboxes as data. */
export async function mailView(d: Pick<MailDeps, "sql" | "home" | "clock">, page: Page, person: number, pressed?: MailPress): Promise<MailView> {
  const { sql } = d;
  const agents = readSettings(d.home.settings).agents;
  const [mine] = await sql`select chat, preset, second from mail_people where person = ${person}` as { chat: string | null; preset: string | null; second: string | null }[];
  const discord = await onDiscord(sql, person);
  const chats = (await mayList(sql, person)).map((c) => ({ value: String(c.id), label: c.name }));
  const own = presetFor(agents, String(person))?.preset;
  const reads = (mine?.preset ? findPreset(agents, mine.preset) : undefined) ?? own ?? null;
  const typed = pressed?.typed;
  const text = (name: string, label: Line, help?: Line, kind: Input["kind"] = "text"): Input => ({ id: name, name, label, kind, value: [kind === "secret" ? "" : typed?.[name] ?? ""], ...(help ? { help } : {}) });
  // On Discord the Hub can make the chat; on Telegram a person adds the bot to a group and picks it (ML05).
  const chat = (value: string): Input => ({ id: "chat", name: "chat", label: line("mailChatLabel"), kind: "choice", value: [value], help: line(discord ? "mailChatAbout" : "mailChatAboutTelegram"),
    choices: [...(discord ? [{ value: NEW, label: line("mailChatNew") }] : [{ value: "", label: line("mailChatNone") }]), ...chats] });
  const boxes = await mailboxes(sql, person);
  // One still being made is told with its mailbox.
  const saves = (await savesOf(sql, person)).filter((s) => s.done_at || s.mailbox === null);
  const kept = chats.some((c) => c.value === String(mine?.chat));
  return {
    title: ln(page, "mailHeading"), about: ln(page, "mailAbout"),
    boxes: await Promise.all(boxes.map(async (b) => {
      const fields = { person, box: b.id };
      const first = await firstOf(d, b, reads);
      return {
        id: `mailbox:${b.id}`, title: boxName(b), subtitle: ln(page, "mailBoxServer", { host: b.host, name: b.sign_in }), state: b.away_since ? "bad" as const : b.state === "paused" ? "idle" as const : "on" as const,
        lines: [mailLine(page, statusOf(b)), ...(b.away_why ? [ln(page, "mailAwayNow", { reason: b.away_why })] : []), first.line],
        controls: [
          ...(first.start ? [press("read", ln(page, "buttonReadMailbox"), "/mail/read", fields, "primary")] : []),
          b.state === "paused" ? press("resume", ln(page, "buttonMailResume"), "/mail/resume", fields) : press("pause", ln(page, "buttonMailPause"), "/mail/pause", fields),
          press("remove", ln(page, "settingRemove"), "/mail/remove", fields, "danger", { confirm: await leaves(sql, page, b) }),
        ],
        password: { id: `mail-password:${b.id}`, title: ln(page, "mailPasswordChange"), inputs: [text("password", line("mailPasswordLabel"), line("mailPasswordAbout"), "secret")], submit: press("password", ln(page, "settingsSave"), "/mail/password", fields) },
      };
    })),
    ...(boxes.length ? {
      choose: { id: `mail-choose:${person}`, title: ln(page, "mailChooseHeading"),
        inputs: [
          { ...chat(kept ? String(mine!.chat) : ""), choices: [...(kept ? [] : [{ value: "", label: line("mailChatNone") }]), ...(discord ? [{ value: NEW, label: line("mailChatNew") }] : []), ...chats] },
          { id: "preset", name: "preset", label: line("mailPresetLabel"), kind: "choice", value: [mine?.preset && findPreset(agents, mine.preset) ? mine.preset : ""], help: line("mailPresetAbout"),
            choices: [{ value: "", label: own ? line("mailPresetOwn", { setup: presetName(own) }) : line("personHouseholdNone") }, ...agents.presets.map((p) => ({ value: presetId(p), label: presetName(p) }))] },
          { id: "second", name: "second", label: line("mailSecondLabel"), kind: "choice", value: [mine?.second && findPreset(agents, mine.second) ? mine.second : ""], help: line("mailSecondAbout"),
            choices: [{ value: "", label: line("mailSecondNone") }, ...agents.presets.map((p) => ({ value: presetId(p), label: presetName(p) }))] },
        ],
        submit: press("choose", ln(page, "settingsSave"), "/mail/choose", { person }) } satisfies Form,
    } : { empty: ln(page, "mailNoneYet") }),
    ...(saves.length ? { saves: saves.map((s) => ({
      id: `mail-save:${s.id}`, title: ln(page, "mailSaveTitle", { mailbox: s.name }), state: s.done_at ? "on" as const : "idle" as const,
      lines: [s.done_at ? line("mailSaveIs", { n: s.mails, size: sizeWords(s.bytes) }) : line("mailSaveStopped"), line("mailSaveWhere", { folder: s.folder })],
      controls: [press("unsave", ln(page, "buttonMailUnsave"), "/mail/unsave", { person, save: s.id }, "danger", { confirm: ln(page, "confirmMailUnsave", { mailbox: s.name }) })],
    })) } : {}),
    connect: { id: `mail-connect:${person}`, title: ln(page, "mailConnectHeading"),
      inputs: [
        { id: "host", name: "host", label: line("mailHostLabel"), kind: "choice", value: [typed?.host ?? "icloud"], choices: [...(Object.keys(HOSTS) as (keyof typeof HOSTS)[]).map((h) => ({ value: h, label: line(HOST_NAMES[h]) })), { value: OTHER, label: line("mailHostOther") }] },
        { ...text("server", line("mailServerLabel"), line("mailServerAbout")), when: { input: "host", values: [OTHER] } },
        text("signIn", line("mailSignInLabel"), line("mailSignInAbout")),
        text("addresses", line("mailAddressesLabel"), line("mailAddressesAbout")),
        text("password", line("mailPasswordLabel"), line("mailPasswordAbout"), "secret"),
        ...(boxes.length || kept ? [] : [chat(typed?.chat ?? (discord ? NEW : ""))]),
      ],
      submit: press("connect", ln(page, "buttonMailConnect"), "/mail/connect", { person }, "primary") },
  };
}

/** What Remove asks: with what would be forgotten while it is still open or untold. */
async function leaves(sql: SQL, page: Page, b: Mailbox): Promise<string> {
  const [n] = await sql`select count(*) filter (where live is not null and live <> 'with')::int as open, count(*) filter (where reported_at is null and state in ('new', 'unread', 'judged', 'told'))::int as untold from mails where mailbox = ${b.id} and gone_at is null` as { open: number; untold: number }[];
  return n!.open || n!.untold ? ln(page, "confirmRemoveMailboxOpen", { mailbox: boxName(b), open: n!.open, untold: n!.untold }) : ln(page, "confirmRemoveMailbox", { mailbox: boxName(b) });
}

/** Where a mailbox's trial run is, with what it would cost before it starts (ML07). */
async function firstOf(d: Pick<MailDeps, "sql" | "home" | "clock">, b: Mailbox, reads: Parameters<typeof trialCost>[2]): Promise<{ line: Line; start?: true }> {
  if (b.trial === "asked") {
    const [n] = await d.sql`select count(*)::int as n from mails where mailbox = ${b.id} and trial is not null` as { n: number }[];
    return { line: line("mailReadGoing", { n: n!.n, all: (await trialCost(d, b, reads)).mails }) };
  }
  if (b.trial === "proposed") {
    const [q] = await d.sql`select 1 from questions where id = ${b.question} and state = 'open'`;
    if (!q && b.wait_until && new Date(b.wait_until) > d.clock.now()) return { line: line("mailSaveWaits", { time: when(new Date(b.wait_until), readSettings(d.home.settings).settings.timeZone) }) };
    return { line: line(q || b.saves !== "first" ? "mailReadProposed" : "mailSaveGoing") };
  }
  if (b.trial === "answered") return { line: line("mailReadDone") };
  if (!b.looked_at) return { line: line("mailReadLater") };
  const { mails, cost } = await trialCost(d, b, reads);
  if (!mails) return { line: line("mailReadEmpty"), start: true };
  return { line: line("mailReadCost", { mailbox: boxName(b), n: mails, cost }), start: true };
}

/** The same as the page draws it. */
export function mailHtml(page: Page, v: MailView, pressed?: MailPress): string {
  const input = (form: Form, i: Input): string => {
    const id = `${esc(form.id)}-${esc(i.id)}`;
    const control = i.kind === "choice" ? `<select id="${id}" name="${esc(i.name)}">${i.choices!.map((c) => `<option value="${esc(c.value)}"${c.value === i.value[0] ? " selected" : ""}>${esc(c.label)}</option>`).join("")}</select>`
      : `<input id="${id}" name="${esc(i.name)}"${i.kind === "secret" ? ` type="password"` : ""} value="${esc(i.value[0] ?? "")}" autocomplete="off" autocapitalize="off" spellcheck="false">`;
    const drawn = `<div class="f"><label for="${id}">${esc(i.label)}</label>${control}${i.help ? `<p class="hint">${esc(i.help)}</p>` : ""}</div>`;
    return i.when ? `<div class="sub" data-when="${esc(i.when.input)}=${esc(i.when.values[0]!)}">${drawn}</div>` : drawn;
  };
  const form = (f: Form) => `<form method="post" action="${esc(f.submit.path)}" class="form">${Object.entries(f.submit.fields).flatMap(([k, all]) => all.map((x) => `<input type="hidden" name="${esc(k)}" value="${esc(x)}">`)).join("")}` +
    `${f.inputs.map((i) => input(f, i)).join("")}<div class="actions"><button type="submit"${f.submit.style === "primary" ? ` class="pri"` : ""} formaction="${esc(f.submit.path)}#mail">${esc(f.submit.label)}</button></div></form>`;
  const fold = (f: Form, open: boolean) => `<details class="more"${open ? " open" : ""}><summary>${esc(f.title)}</summary><div class="more-body">${form(f)}</div></details>`;
  const boxes = v.boxes.map((b) => `<li><p><strong>${esc(b.title)}</strong></p><p class="hint">${esc(b.subtitle ?? "")}</p>${b.lines!.map((l) => `<p>${esc(l)}</p>`).join("")}<div class="actions">${b.controls.map(controlHtml).join("")}</div>${fold(b.password, false)}</li>`).join("");
  return (pressed ? `<div class="note${pressed.refused ? " strong" : ""}" role="${pressed.refused ? "alert" : "status"}"><p>${esc(pressed.notice)}</p></div>` : "") +
    `<p class="hint">${t(page, "mailAbout")}</p>${boxes ? `<ul class="cards">${boxes}</ul>` : `<p class="empty">${esc(v.empty!)}</p>`}` +
    (v.saves ? `<ul class="cards">${v.saves.map((s) => `<li><p><strong>${esc(s.title)}</strong></p>${s.lines!.map((l) => `<p>${esc(l)}</p>`).join("")}<div class="actions">${s.controls!.map(controlHtml).join("")}</div></li>`).join("")}</ul>` : "") +
    (v.choose ? form(v.choose) : "") + fold(v.connect, !v.boxes.length || pressed?.typed !== undefined);
}

/** The Mail chat the Hub makes: a chat like any other, through the steps of one, that starts out knowing what it is for (ML05). */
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

const listIn = (sql: SQL, person: number, chat: number) => sql`insert into mail_people (person, chat) values (${person}, ${chat}) on conflict (person) do update set chat = excluded.chat`;

/** Gives the mail the chat a person picked; false when it is none of theirs. */
async function pickChat(d: MailDeps, person: number, chat: string): Promise<boolean> {
  if (chat === NEW && await onDiscord(d.sql, person)) { await makeMailChat(d, person); return true; }
  if (!(await mayList(d.sql, person)).some((c) => String(c.id) === chat)) return false;
  await listIn(d.sql, person, Number(chat));
  return true;
}

/** Whether the Board has this press, by its path. */
export const MAIL_PRESS = /^\/mail\/(connect|password|pause|resume|remove|read|choose|unsave)$/;

/** Carries out a press; null when its person or mailbox is not there. */
export async function pressMail(d: MailDeps, path: string, text: (name: string) => string): Promise<MailPress | null> {
  const { sql } = d;
  const act = MAIL_PRESS.exec(path)![1]!;
  const person = Number(text("person"));
  if (!Number.isInteger(person) || !(await sql`select 1 from people where id = ${person}`).length) return null;
  const done = (notice: Line): MailPress => ({ notice, refused: false });
  if (act === "connect") {
    const typed = Object.fromEntries(["host", "server", "signIn", "addresses", "chat"].map((k) => [k, text(k)]));
    const refused = (notice: Line): MailPress => ({ notice, refused: true, typed });
    const [mine] = await sql`select 1 from mail_people where person = ${person} and chat is not null`;
    if (!mine && !text("chat")) return refused(line("mailPickChat"));
    const [server, port] = text("server").split(":");
    const known = HOSTS[text("host") as keyof typeof HOSTS];
    const made = await connectMailbox(d, person, { host: known ?? server ?? "", port: known || port === undefined ? MAIL_PORT : Number(port), signIn: text("signIn"), addresses: text("addresses").split(/[\s,;]+/), password: text("password") });
    if ("why" in made) return refused(line("mailNotConnected", { reason: made.why }));
    const name = boxName((await mailbox(sql, made.id))!);
    return !mine && !(await pickChat(d, person, text("chat"))) ? { notice: line("mailPickChat"), refused: true } : done(line(known === HOSTS.gmail ? "mailConnectedGmail" : "mailConnected", { mailbox: name }));
  }
  if (act === "choose") {
    const preset = text("preset"), second = text("second");
    const [mine] = await sql`select chat from mail_people where person = ${person}` as { chat: string | null }[];
    if ([preset, second].some((p) => p && !findPreset(readSettings(d.home.settings).agents, p))) return { notice: line("presetGone"), refused: true };
    if (text("chat") !== String(mine?.chat ?? "") && !(await pickChat(d, person, text("chat")))) return { notice: line("mailPickChat"), refused: true };
    await sql`insert into mail_people (person, preset, second) values (${person}, ${preset || null}, ${second || null}) on conflict (person) do update set preset = excluded.preset, second = excluded.second`;
    return done(line("settingsSaved"));
  }
  if (act === "unsave") {
    const save = (await savesOf(sql, person)).find((s) => s.id === Number(text("save")) && (s.done_at || s.mailbox === null));
    if (!save) return null;
    await deleteSave(d, save);
    return done(line("mailUnsaved", { mailbox: save.name }));
  }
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
    default: return await startTrial(sql, box) ? done(line("mailReadStarted", said)) : { notice: line("mailReadNot"), refused: true };
  }
}
