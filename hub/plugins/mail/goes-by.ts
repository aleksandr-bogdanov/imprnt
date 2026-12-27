import type { SQL } from "bun";
import { line, ln, press, type Form, type Line, type Page, type Pressed, type SettingsList, type SettingsTable } from "imprnt-hub/plugin";
import type { MailDeps } from "./boxes.ts";
import { mailChat } from "./reader.ts";
import { addWish, dropWords, setWish, wordsOf } from "./words.ts";

// Everything the reader and a chat's agent go by beside the folders, as its person sees and changes it (ML76): what they
// said about their mail, and 3 instructions of their own. An instruction nobody changed is stored as none, so a better
// standard text reaches them.

/** The instructions, by the column each is kept in. */
const TEXTS = {
  sorting: { tab: "mailSorting", standard: "mailTextSorting", gets: "mailReaderGets", saved: "mailTextSaved" },
  summaries: { tab: "mailSummaries", standard: "mailTextSummaries", gets: "mailReaderGets", saved: "mailTextSaved" },
  after_got: { tab: "mailWhenDone", standard: "mailTextAfterGot", gets: "mailAgentGets", saved: "mailTextSavedDone" },
} as const;
export type TextName = keyof typeof TEXTS;
export const TEXT_NAMES = Object.keys(TEXTS) as TextName[];
export const isText = (name: string): name is TextName => name in TEXTS;
export const standard = (name: TextName): Line => line(TEXTS[name].standard);
export const MOST_TEXT = 4_000;

/** A person's instructions as they count now. */
export async function instructionsOf(sql: SQL, person: number): Promise<Record<TextName, string>> {
  const [mine] = await sql`select sorting, summaries, after_got from mail_people where person = ${person}` as Record<TextName, string | null>[];
  return Object.fromEntries(TEXT_NAMES.map((n) => [n, mine?.[n] ?? standard(n)])) as Record<TextName, string>;
}
/** A rule is 1 line, and an instruction keeps its paragraphs. */
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const paragraphs = (text: string): string => text.replace(/\r\n/g, "\n").trim();
/** Sets one, or gives why not. */
export async function setText(sql: SQL, person: number, name: TextName, text: string): Promise<Line | null> {
  text = paragraphs(text);
  if (text.length > MOST_TEXT) return line("mailTextLong", { n: text.length, most: MOST_TEXT });
  const kept = text === standard(name) ? null : text;
  await sql`insert into mail_people (person, ${sql(name)}) values (${person}, ${kept}) on conflict (person) do update set ${sql(name)} = ${kept}`;
  return null;
}


/** Why a text of 1 line cannot be kept, when it is over what the reader gets of one. */
export const MOST_SAID = 500;
export const tooLong = (says: string): Line | null => says.length > MOST_SAID ? line("mailTextLong", { n: says.length, most: MOST_SAID }) : null;

/** Whether a text its person changed was changed by somebody else since they read it, and not to the same. */
export const overtaken = (now: string, was: string, text: string): boolean => now !== was && now !== text;

const at = (of: string, person: number): string => `mail-by-${of}:${person}`;

/** The settings' part for one person, opened from the form that says how their mail is read. */
export async function goesByView(sql: SQL, page: Page, person: number, pressed?: Pressed): Promise<SettingsTable> {
  const words = await wordsOf(sql, person), texts = await instructionsOf(sql, person), told = await mailChat(sql, person);
  const next = line("mailCountsNext", { chat: told?.name ?? line("mailChatName") });
  const typed = (id: string) => pressed?.at === id ? pressed.typed : undefined;
  const form = (id: string, title: Line, act: string, fields: Record<string, string | number>, inputs: Form["inputs"]): Form => ({ id, title, inputs, submit: press(act, ln(page, "settingsSave"), `/plugins/mail/${act}`, { person, ...fields }) });
  const off = (id: number, label: Line) => press("word-remove", label, "/plugins/mail/word-remove", { person, word: id });

  const rules = words.filter((w) => w.about === null), cases = words.filter((w) => w.about !== null), ruled = at("rules", person), said = at("corrections", person);
  const text = (name: TextName): SettingsList => {
    const id = at(name, person), w = TEXTS[name];
    return { id, tab: line(w.tab), lead: line(w.gets), columns: [], rows: [], text: "text", lines: [name === "after_got" ? line("mailCountsDone") : next],
      form: form(id, line(w.tab), "instruction", { name, "was-text": texts[name] }, [{ id: "text", name: "text", label: line(w.tab), kind: "textarea", value: [typed(id)?.text ?? texts[name]], default: standard(name) }]) };
  };
  return {
    title: line("mailGoesBy"), form: `mail-choose:${person}`, button: ln(page, "buttonMailGoesBy"), about: line("mailGoesByAbout"),
    lists: [
      { id: ruled, tab: line("mailRules"), columns: [line("mailRulesAll")], empty: { title: line("mailRulesNone"), line: line("mailRulesNoneAbout"), symbol: "text.badge.plus" },
        rows: rules.map((r) => ({ id: `rule:${r.id}`, name: "", text: `rule-${r.id}`, remove: off(r.id, line("mailRuleOff")) })), lines: [next],
        form: form(ruled, line("mailRules"), "rules", Object.fromEntries(rules.map((r) => [`was-rule-${r.id}`, r.says])),
          rules.map((r) => ({ id: `rule-${r.id}`, name: `rule-${r.id}`, label: line("mailRuleOne"), kind: "textarea", value: [typed(ruled)?.[`rule-${r.id}`] ?? r.says] }))),
        add: { ...form(`${ruled}:add`, line("mailRuleNew"), "rule-add", {}, [{ id: "says", name: "says", label: line("mailRuleOne"), kind: "text", value: [typed(ruled)?.says ?? ""] }]) } },
      { id: said, tab: line("mailCorrections"), columns: [line("mailCorrectionsFrom"), line("mailCorrectionsSaid")], empty: { title: line("mailCorrectionsNone"), line: line("mailCorrectionsNoneAbout"), symbol: "arrow.uturn.backward" },
        rows: cases.map((c) => ({ id: `case:${c.id}`, name: c.sender!, words: c.says, line: c.about!, remove: off(c.id, line("mailCorrectionOff")) })), lines: [next] },
      ...TEXT_NAMES.map(text),
    ],
  };
}

/** Carries out a press on them; null when it is none. */
export async function pressGoesBy(d: MailDeps, act: string, person: number, text: (name: string) => string): Promise<Pressed | null> {
  const { sql } = d;
  const no = (at: string, notice: Line, typed?: Record<string, string>): Pressed => ({ notice, refused: true, at, ...(typed ? { typed } : {}) });
  const done = (at: string, notice: Line): Pressed => ({ notice, at });
  switch (act) {
    case "instruction": {
      const name = text("name");
      if (!isText(name)) return null;
      const id = at(name, person), now = paragraphs(text("text"));
      return await sql.begin(async (tx): Promise<Pressed> => {
        if (overtaken((await instructionsOf(tx, person))[name], paragraphs(text("was-text")), now)) return no(id, line("settingsStale"), { text: now });
        const why = await setText(tx, person, name, now);
        return why ? no(id, why, { text: now }) : done(id, line(TEXTS[name].saved));
      });
    }
    case "rule-add": {
      const id = at("rules", person), says = oneLine(text("says"));
      if (!says) return no(id, line("mailRuleNeeded"));
      const why = tooLong(says);
      if (why) return no(id, why, { says });
      await addWish(sql, person, says, d.clock.now());
      return done(id, line("mailTextSaved"));
    }
    case "rules": {
      const id = at("rules", person);
      return await sql.begin(async (tx): Promise<Pressed> => {
        const rules = (await wordsOf(tx, person)).filter((w) => w.about === null);
        const changed = rules.map((r) => ({ ...r, was: text(`was-rule-${r.id}`), now: oneLine(text(`rule-${r.id}`)) })).filter((r) => r.was && r.now !== r.was);
        const why = changed.some((r) => overtaken(r.says, r.was, r.now)) ? line("settingsStale") : changed.map((r) => tooLong(r.now)).find(Boolean);
        if (why) return no(id, why, Object.fromEntries(changed.map((r) => [`rule-${r.id}`, r.now])));
        // A rule emptied is a rule taken back.
        for (const r of changed) await (r.now ? setWish(tx, person, r.id, r.now) : dropWords(tx, person, r.id));
        return done(id, line("mailTextSaved"));
      });
    }
    case "word-remove": {
      const word = (await wordsOf(sql, person)).find((w) => w.id === Number(text("word")));
      if (word) await dropWords(sql, person, word.id);
      return done(at(word && word.about !== null ? "corrections" : "rules", person), line("mailTextSaved"));
    }
    default: return null;
  }
}
