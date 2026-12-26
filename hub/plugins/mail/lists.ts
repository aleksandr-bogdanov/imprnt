import type { SQL } from "bun";
import { line, ln, nameKey, press, type Form, type Input, type Line, type Page, type Pressed, type SettingsList } from "imprnt-hub/plugin";
import { boxName, type MailDeps, type Mailbox } from "./boxes.ts";
import { resort } from "./tell.ts";
import { addRow, chatMatter, dropAlone, giveRow, hostsOwn, listOf, mattersOf, mayList, type Goes, type Kind, type ListRow, type Matter } from "./takes.ts";

// Each mailbox's list of folders with what goes in each, as its person sets it on the Plugins page (ML73 ML74).

const KIND_WORDS = { receipts: "mailGoesReceipts", newsletters: "mailGoesNewsletters", seen: "mailGoesRest" } as const satisfies Record<Kind, string>;
/** The choice that asks for words about the mail, for a folder with no chat. */
const DESCRIBE = "describe";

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
const wordsOf = (m: Matter): string => m.chat !== null ? m.name : m.takes.length > 60 ? `${m.takes.slice(0, 57)}...` : m.takes;

/** The folders of a mailbox that its person may add to its list, each with the chat that is called the same and has none there. */
async function offered(sql: SQL, box: Mailbox, rows: ListRow[], matters: Matter[]): Promise<{ folder: string; matter?: Matter }[]> {
  const own = await hostsOwn(sql, box.id), on = new Set(rows.map((r) => r.folder.toLowerCase()));
  return (await sql`select name from mail_folders where mailbox = ${box.id} and role is null order by lower(name)` as { name: string }[])
    .filter((f) => !own(f.name) && !on.has(f.name.toLowerCase()))
    .map((f) => ({ folder: f.name, matter: matters.find((m) => m.chat !== null && m.folder === null && nameKey(m.name) === nameKey(f.name)) }));
}

/** A mailbox's list as data. */
export async function listView(sql: SQL, page: Page, box: Mailbox, pressed?: Pressed): Promise<SettingsList> {
  const id = listId(box), fields = { person: box.person, box: box.id };
  const rows = await listOf(sql, box.id), matters = await mattersOf(sql, box.person, box.id);
  // A chat that was put away keeps its folder, and its name here.
  const away = new Map((await sql`select t.id, c.name from mail_lists l join mail_matters t on t.id = l.matter join chats c on c.id = t.chat where l.mailbox = ${box.id}` as { id: number; name: string }[]).map((r) => [Number(r.id), r.name]));
  const byName = [...matters].sort((a, b) => wordsOf(a).localeCompare(wordsOf(b))), now = (words: string, folder: string): string => line("mailGoesNow", { what: words, folder });
  const typed = pressed?.at === id ? pressed.typed : undefined;
  /** What may go in a row, or in a new one, by what is in it now. */
  const goes = (name: string, row?: ListRow): Input[] => {
    const own = row && row.matter !== null ? matters.find((m) => m.id === row.matter) : undefined, chats = byName.filter((m) => m.chat !== null && m !== own);
    const value = own ? valueOf(own) : row?.matter != null ? `matter:${row.matter}` : row?.kind ? `kind:${row.kind}` : typed?.[name] ?? "";
    const rest = line("mailGoesOther");
    return [{ id: name, name, label: line("mailListGoes"), kind: "choice", value: [value], choices: [
      { value: "", label: line("mailGoesNothing") },
      ...(own ? [{ value, label: wordsOf(own) }] : row?.matter != null ? [{ value, label: away.get(row.matter)! }] : []),
      ...chats.filter((m) => m.folder === null).map((m) => ({ value: valueOf(m), label: m.name, group: line("mailGoesFree") })),
      ...chats.filter((m) => m.folder !== null).map((m) => ({ value: valueOf(m), label: now(m.name, m.folder!), group: line("mailGoesTaken") })),
      ...rows.flatMap((r) => r.kind ? [{ value: `kind:${r.kind}`, label: r === row ? line(KIND_WORDS[r.kind]) : now(line(KIND_WORDS[r.kind]), r.folder), group: rest }] : []),
      ...(["newsletters", "receipts"] as const).filter((k) => !rows.some((r) => r.kind === k)).map((k) => ({ value: `kind:${k}`, label: line(KIND_WORDS[k]), group: rest })),
      ...byName.filter((m) => m.chat === null && m !== own).map((m) => ({ value: valueOf(m), label: m.folder ? now(wordsOf(m), m.folder) : wordsOf(m), group: rest })),
      { value: DESCRIBE, label: line("mailGoesDescribe"), group: rest },
    ] },
    { id: `says-${name}`, name: `says-${name}`, label: line("mailGoesSays"), kind: "text", value: [typed?.[`says-${name}`] ?? (own?.chat === null ? own.takes : "")], when: { input: name, values: [DESCRIBE] } }];
  };
  const menus = rows.filter((r) => r.kind !== "seen").map((r) => ({ row: r, inputs: goes(`row-${r.id}`, r) }));
  const add = await offered(sql, box, rows, matters), n = matters.filter((m) => m.chat !== null && m.folder === null).length;
  return {
    id, tab: boxName(box), item: `mailbox:${box.id}`, button: ln(page, "buttonMailFolders"), ...(pressed?.at === id ? { open: true } : {}),
    // A mailbox whose list holds nothing of its person's yet.
    ...(add.length && rows.every((r) => r.kind) ? { lead: line(add.length === 1 ? "mailListOffer1" : "mailListOffer", { n: add.length }) } : {}),
    rows: rows.map((r) => {
      const takes = matters.find((m) => m.id !== null && m.id === r.matter && m.chat !== null)?.takes;
      return { id: `folder:${r.id}`, name: r.folder, ...(r.kind === "seen" ? { words: line("mailGoesRest") } : {
        input: `row-${r.id}`, ...(takes ? { line: takes } : {}),
        remove: press("folder-remove", line("mailListOff", { folder: r.folder }), "/plugins/mail/folder-remove", { ...fields, row: r.id }) }) };
    }),
    // What each row had when it was read goes with the form, so a press changes only what its person changed.
    form: { id, title: line("mailListHeading"), inputs: menus.flatMap((m) => m.inputs), submit: press("folders", ln(page, "settingsSave"), "/plugins/mail/folders", { ...fields, ...Object.fromEntries(menus.map((m) => [`was-${m.row.id}`, m.inputs[0]!.value[0]])) }) },
    lines: n ? [line(n === 1 ? "mailListNone1" : "mailListNone", { n, folder: rows.find((r) => r.kind === "seen")!.folder })] : [],
    add: { id: `${id}:add`, title: ln(page, "mailListAdd"), about: line("mailListAddAbout"), inputs: [{ id: "folder", name: "folder", label: line("mailListName"), kind: "text", value: [typed?.folder ?? ""] }, ...goes("goes")],
      submit: press("folder-add", ln(page, "buttonMailFolderAdd"), "/plugins/mail/folder-add", fields) },
    ...(add.length ? { pick: { id: `${id}:pick`, title: ln(page, "mailListPick"), about: line("mailListPickAbout"),
      inputs: [{ id: "folders", name: "folders", label: line("mailListFolder"), kind: "checks", value: add.filter((f) => f.matter).map((f) => f.folder), choices: add.map((f) => ({ value: f.folder, label: f.folder, line: f.matter?.name ?? line("mailGoesNothing") })) }],
      submit: press("folder-pick", ln(page, "buttonMailFoldersAdd"), "/plugins/mail/folder-pick", fields) } satisfies Form } : {}),
  };
}

/** What a pick in a menu puts in a row, or why it cannot. */
async function goesOf(tx: SQL, box: Mailbox, value: string, says: string, row?: ListRow): Promise<{ goes: Goes } | { why: Line }> {
  if (!value) return { goes: null };
  const [what, of] = value.split(":"), matters = await mattersOf(tx, box.person, box.id);
  if (what === DESCRIBE) {
    if (!says) return { why: line("mailGoesWords") };
    const own = matters.find((m) => m.chat === null && m.id === row?.matter && row);
    if (own) await tx`update mail_matters set takes = ${says} where id = ${own.id}`;
    return { goes: { matter: own?.id ?? Number((await tx`insert into mail_matters (person, takes) values (${box.person}, ${says}) returning id` as { id: number }[])[0]!.id) } };
  }
  if (what === "kind" && of! in KIND_WORDS) return { goes: { kind: of as Kind } };
  const matter = matters.find((m) => valueOf(m) === value);
  return matter ? { goes: { matter: matter.id ?? await chatMatter(tx, box.person, matter.chat!) } } : { why: line("mailListGone") };
}

/** Carries out a press on a mailbox's list; null when it is none. */
export async function pressList(d: MailDeps, act: string, box: Mailbox, text: (name: string) => string, all: (name: string) => string[]): Promise<Pressed | null> {
  const says = (name: string) => text(`says-${name}`).replace(/\s+/g, " ").slice(0, 500), at = listId(box);
  const change = async (done: () => Line, work: (tx: SQL) => Promise<Line | null>, typed?: Record<string, string>): Promise<Pressed> => {
    const why = await changeLists(d.sql, [box], work);
    return why ? { notice: why, refused: true, at, ...(typed ? { typed } : {}) } : { notice: done(), at };
  };
  switch (act) {
    case "folders": return await change(() => line("settingsSaved"), async (tx) => {
      for (const row of await listOf(tx, box.id)) {
        const name = `row-${row.id}`;
        if (row.kind === "seen" || (text(name) === text(`was-${row.id}`) && text(name) !== DESCRIBE)) continue;
        const got = await goesOf(tx, box, text(name), says(name), row);
        if ("why" in got) return got.why;
        await giveRow(tx, box.id, row.id, got.goes);
      }
      await dropAlone(tx, box.person);
      return null;
    });
    case "folder-add": {
      const typed = { folder: text("folder"), goes: text("goes"), "says-goes": text("says-goes") };
      return await change(() => line("mailListAdded", { folder: typed.folder }), async (tx) => {
        const folder = await mayList(tx, box.id, typed.folder), got = await goesOf(tx, box, typed.goes, says("goes"));
        if (!folder) return line("mailBadFolder");
        if ("why" in got) return got.why;
        return await addRow(tx, box.id, folder, got.goes) ? null : line("mailListThere", { folder });
      }, typed);
    }
    case "folder-pick": {
      const names = all("folders").filter(Boolean);
      return await change(() => line(names.length === 1 ? "mailListPicked1" : "mailListPicked", { n: names.length }), async (tx) => {
        if (!names.length) return line("mailListPickNone");
        for (const f of (await offered(tx, box, await listOf(tx, box.id), await mattersOf(tx, box.person, box.id))).filter((f) => names.includes(f.folder)))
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
