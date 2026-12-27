import type { SQL } from "bun";
import { line, ln, nameKey, press, type Form, type Input, type Line, type Page, type Pressed, type SettingsList } from "imprnt-hub/plugin";
import { boxName, mailboxes, type MailDeps, type Mailbox } from "./boxes.ts";
import { oneLine, overtaken, tooLong } from "./goes-by.ts";
import { mailChat } from "./reader.ts";
import { resort } from "./tell.ts";
import { addRow, chatMatter, dropAlone, giveRow, hostsOwn, listOf, mattersOf, mayList, type Goes, type Kind, type ListRow, type Matter } from "./takes.ts";

// Each mailbox's list of folders with what goes in each, as its person sets it on the Plugins page (ML73 ML74).

const KIND_WORDS = { receipts: "mailGoesReceipts", newsletters: "mailGoesNewsletters", seen: "mailGoesRest" } as const satisfies Record<Kind, string>;
/** The choice of a folder with no chat, whose mail its text or its name says. */
const ALONE = "alone";

class Undo extends Error {}
/** Changes a person's lists in 1 step and has the mail that waits follow them; what `work` refuses changes nothing. */
export async function changeLists(sql: SQL, boxes: Mailbox[], work: (tx: SQL) => Promise<Line | null>): Promise<Line | null> {
  let why: Line | null = null;
  try {
    await sql.begin(async (tx) => {
      why = await work(tx);
      if (why) throw new Undo();
      for (const b of boxes) await resort(tx, b);
    });
  } catch (e) { if (!(e instanceof Undo)) throw e; }
  return why;
}

const listId = (box: Mailbox): string => `mail-list:${box.id}`;
const valueOf = (m: Matter): string => m.chat === null ? `matter:${m.id}` : `chat:${m.chat}`;

/** What a row holds, as its menu names it. */
const valueIn = (row: ListRow, own?: Matter): string => own ? valueOf(own) : row.matter !== null ? `matter:${row.matter}` : row.kind ? `kind:${row.kind}` : "";

interface Offer { /** What a tick of it sends. */ value: string; folder: string; matter?: Matter; /** The mailbox whose list has it so. */ from?: Mailbox }
/**
 * What a person may add to a mailbox's list: first the folders on the lists of their other mailboxes, each with what goes
 * in it there, then those this mailbox has, each with the chat that is called the same. What has a folder here is in none.
 */
async function offered(sql: SQL, box: Mailbox, rows: ListRow[], matters: Matter[]): Promise<Offer[]> {
  const own = await hostsOwn(sql, box.id), on = new Set(rows.map((r) => r.folder.toLowerCase())), copies: Offer[] = [];
  for (const from of (await mailboxes(sql, box.person)).filter((b) => b.id !== box.id)) for (const r of await listOf(sql, from.id)) {
    const matter = r.matter === null ? undefined : matters.find((m) => m.id === r.matter && m.folder === null), folder = matter && await mayList(sql, box.id, r.folder);
    if (folder && !copies.some((c) => c.matter === matter)) copies.push({ value: valueOf(matter), folder, matter, from });
  }
  const taken = new Set(copies.map((c) => c.folder.toLowerCase()));
  return [...copies, ...(await sql`select name from mail_folders where mailbox = ${box.id} and role is null order by lower(name)` as { name: string }[])
    .filter((f) => !own(f.name) && !on.has(f.name.toLowerCase()) && !taken.has(f.name.toLowerCase()))
    .map((f) => ({ value: f.name, folder: f.name, matter: matters.find((m) => m.chat !== null && m.folder === null && nameKey(m.name) === nameKey(f.name) && !copies.some((c) => c.matter === m)) }))];
}

/** A mailbox's list as data. */
export async function listView(sql: SQL, page: Page, box: Mailbox, pressed?: Pressed): Promise<SettingsList> {
  const id = listId(box), fields = { person: box.person, box: box.id };
  const rows = await listOf(sql, box.id), matters = await mattersOf(sql, box.person, box.id);
  // A chat that was put away keeps its folder, and its name here.
  const away = new Map((await sql`select t.id, c.name from mail_lists l join mail_matters t on t.id = l.matter join chats c on c.id = t.chat where l.mailbox = ${box.id}` as { id: number; name: string }[]).map((r) => [Number(r.id), r.name]));
  const byName = [...matters].sort((a, b) => a.name.localeCompare(b.name)), now = (words: string, folder: string): string => line("mailGoesNow", { what: words, folder });
  const typed = pressed?.at === id ? pressed.typed : undefined;
  /** What may go in a row, or in a new one, by what is in it now. */
  const goes = (name: string, row?: ListRow): Input => {
    const own = row && row.matter !== null ? matters.find((m) => m.id === row.matter) : undefined, chats = byName.filter((m) => m.chat !== null && m !== own);
    const value = row ? valueIn(row, own) : "";
    const rest = line("mailGoesOther");
    return { id: name, name, label: line("mailListGoes"), kind: "choice", value: [typed?.[name] ?? value], choices: [
      { value: "", label: line("mailGoesNothing") },
      ...(own ? [{ value, label: own.chat === null ? line("mailGoesAlone") : own.name }] : row?.matter != null ? [{ value, label: away.get(row.matter)! }] : []),
      ...chats.filter((m) => m.folder === null).map((m) => ({ value: valueOf(m), label: m.name, group: line("mailGoesFree") })),
      ...chats.filter((m) => m.folder !== null).map((m) => ({ value: valueOf(m), label: now(m.name, m.folder!), group: line("mailGoesTaken") })),
      ...rows.flatMap((r) => r.kind ? [{ value: `kind:${r.kind}`, label: r === row ? line(KIND_WORDS[r.kind]) : now(line(KIND_WORDS[r.kind]), r.folder), group: rest }] : []),
      ...(["newsletters", "receipts"] as const).filter((k) => !rows.some((r) => r.kind === k)).map((k) => ({ value: `kind:${k}`, label: line(KIND_WORDS[k]), group: rest })),
      // One that has a folder in another mailbox alone.
      ...byName.filter((m) => m.chat === null && m.folder === null).map((m) => ({ value: valueOf(m), label: m.name, group: rest })),
      ...(own?.chat === null ? [] : [{ value: ALONE, label: line("mailGoesAlone"), group: rest }]),
    ] };
  };
  // A list that holds nothing of its person's yet comes with ticks; later, what is off it may be off on purpose.
  const add = await offered(sql, box, rows, matters), like = add.find((f) => f.from)?.from, fresh = rows.every((r) => r.kind), told = await mailChat(sql, box.person), several = (await mailboxes(sql, box.person)).length > 1;
  const shown = rows.map((row) => {
    const own = row.matter === null ? undefined : matters.find((m) => m.id === row.matter), menu = goes(`row-${row.id}`, row), was = valueIn(row, own), name = `takes-${row.id}`;
    // The text belongs to what the row holds, so it goes with that as another is picked.
    const text: Input[] = own ? [{ id: name, name, label: line("mailListWhich"), kind: "textarea", value: [typed?.[name] ?? own.takes], placeholder: line(own.chat === null ? "mailWhichFolder" : "mailWhichChat"), when: { input: menu.name, values: [was] } }] : [];
    return { row, menu, was, own, text };
  });
  const free = shown.filter((r) => r.row.kind !== "seen");
  return {
    id, tab: boxName(box), item: `mailbox:${box.id}`, button: ln(page, "buttonMailFolders"), ...(pressed?.at === id ? { open: true } : {}),
    columns: [line("mailListFolder"), line("mailListGoes"), line("mailListWhich")],
    ...(add.length && fresh ? { lead: like ? line("mailListLike", { mailbox: boxName(like) }) : line(add.length === 1 ? "mailListOffer1" : "mailListOffer", { n: add.length }) } : {}),
    rows: shown.map(({ row: r, menu, text }) => ({ id: `folder:${r.id}`, name: r.folder, ...(r.kind === "seen" ? { words: line("mailGoesRest") } : {
      input: menu.name, ...(text[0] ? { text: text[0].name } : {}), remove: press("folder-remove", line("mailListOff", { folder: r.folder }), "/plugins/mail/folder-remove", { ...fields, row: r.id }) }) })),
    // What each row had when it was read goes with the form, so a press changes only what its person changed.
    form: { id, title: line("mailListHeading"), inputs: free.flatMap((r) => [r.menu, ...r.text]), submit: press("folders", ln(page, "settingsSave"), "/plugins/mail/folders", { ...fields, ...Object.fromEntries(free.flatMap((r) => [[`was-${r.row.id}`, r.was], ...(r.own ? [[`was-takes-${r.row.id}`, r.own.takes]] : [])])) }) },
    lines: [line("mailListOnly", { chat: told?.name ?? line("mailChatName") }), ...(several ? [line("mailListSame")] : [])],
    add: { id: `${id}:add`, title: ln(page, "mailListAdd"), about: line("mailListAddAbout"), inputs: [{ id: "folder", name: "folder", label: line("mailListName"), kind: "text", value: [typed?.folder ?? ""] }, goes("goes")],
      submit: press("folder-add", ln(page, "buttonMailFolderAdd"), "/plugins/mail/folder-add", fields) },
    ...(add.length ? { pick: { id: `${id}:pick`, title: ln(page, "mailListPick"), about: line(like ? "mailListLikeAbout" : "mailListPickAbout"),
      inputs: [{ id: "folders", name: "folders", label: line("mailListFolder"), kind: "checks", value: fresh ? add.filter((f) => f.matter).map((f) => f.value) : [],
        choices: add.map((f) => ({ value: f.value, label: f.folder, line: f.from ? line("mailListFrom", { what: f.matter!.chat === null ? line("mailGoesAlone") : f.matter!.name, mailbox: boxName(f.from) }) : f.matter?.name ?? line("mailGoesNothing") })) }],
      submit: press("folder-pick", ln(page, "buttonMailFoldersAdd"), "/plugins/mail/folder-pick", fields) } satisfies Form } : {}),
  };
}

/** What a pick in a menu puts in a row, or why it cannot. */
async function goesOf(tx: SQL, box: Mailbox, value: string): Promise<{ goes: Goes } | { why: Line }> {
  if (!value) return { goes: null };
  if (value === ALONE) return { goes: { matter: Number((await tx`insert into mail_matters (person) values (${box.person}) returning id` as { id: number }[])[0]!.id) } };
  const [what, of] = value.split(":"), matters = await mattersOf(tx, box.person, box.id);
  if (what === "kind" && of! in KIND_WORDS) return { goes: { kind: of as Kind } };
  const matter = matters.find((m) => valueOf(m) === value);
  return matter ? { goes: { matter: matter.id ?? await chatMatter(tx, box.person, matter.chat!) } } : { why: line("mailListGone") };
}

/** Carries out a press on a mailbox's list; null when it is none. */
export async function pressList(d: MailDeps, act: string, box: Mailbox, text: (name: string) => string, all: (name: string) => string[]): Promise<Pressed | null> {
  const at = listId(box);
  const change = async (done: () => Line, work: (tx: SQL) => Promise<Line | null>, typed?: Record<string, string>): Promise<Pressed> => {
    const why = await changeLists(d.sql, [box], work);
    return why ? { notice: why, refused: true, at, ...(typed ? { typed } : {}) } : { notice: done(), at };
  };
  switch (act) {
    case "folders": {
      const rows = (await listOf(d.sql, box.id)).filter((r) => r.kind !== "seen").map((row) => ({ row, goes: text(`row-${row.id}`), was: text(`was-${row.id}`), takes: oneLine(text(`takes-${row.id}`)), had: text(`was-takes-${row.id}`) }));
      const moved = rows.filter((r) => r.goes !== r.was), said = rows.filter((r) => r.goes === r.was && r.takes !== r.had);
      return await change(() => line("settingsSaved"), async (tx) => {
        const matters = await mattersOf(tx, box.person, box.id);
        for (const { row, takes, had } of said) {
          const own = matters.find((m) => m.id !== null && m.id === row.matter), why = !own ? line("mailListGone") : overtaken(own.takes, had, takes) ? line("settingsStale") : tooLong(takes);
          if (why) return why;
          await tx`update mail_matters set takes = ${takes} where id = ${own!.id}`;
        }
        for (const { row, goes } of moved) {
          const got = await goesOf(tx, box, goes);
          if ("why" in got) return got.why;
          await giveRow(tx, box.id, row.id, got.goes);
        }
        await dropAlone(tx, box.person);
        return null;
      }, Object.fromEntries([...moved.map((r) => [`row-${r.row.id}`, r.goes]), ...said.map((r) => [`takes-${r.row.id}`, r.takes])]));
    }
    case "folder-add": {
      const typed = { folder: text("folder"), goes: text("goes") };
      return await change(() => line("mailListAdded", { folder: typed.folder }), async (tx) => {
        const folder = await mayList(tx, box.id, typed.folder), got = await goesOf(tx, box, typed.goes);
        if (!folder) return line("mailBadFolder");
        if ("why" in got) return got.why;
        return await addRow(tx, box.id, folder, got.goes) ? null : line("mailListThere", { folder });
      }, typed);
    }
    case "folder-pick": {
      const names = all("folders").filter(Boolean);
      return await change(() => line(names.length === 1 ? "mailListPicked1" : "mailListPicked", { n: names.length }), async (tx) => {
        if (!names.length) return line("mailListPickNone");
        for (const f of (await offered(tx, box, await listOf(tx, box.id), await mattersOf(tx, box.person, box.id))).filter((f) => names.includes(f.value)))
          await addRow(tx, box.id, f.folder, f.matter ? { matter: f.matter.id ?? await chatMatter(tx, box.person, f.matter.chat!) } : null);
        return null;
      });
    }
    case "folder-remove": {
      const row = (await listOf(d.sql, box.id)).find((r) => r.id === Number(text("row")) && r.kind !== "seen");
      return row ? await change(() => line("mailListTaken", { folder: row.folder }), async (tx) => {
        await tx`delete from mail_lists where id = ${row.id}`;
        await dropAlone(tx, box.person);
        return null;
      }) : { notice: line("mailListGone"), refused: true, at };
    }
    default: return null;
  }
}
