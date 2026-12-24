import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIMITS, type Platform } from "../chat/app.ts";
import { ask, registerKind, type QuestionRow, type Subject } from "../chat/questions.ts";
import { shownTime } from "../chat/turns.ts";
import type { Home } from "../home.ts";
import { readValue } from "../secrets/store.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import type { Got } from "./ask.ts";
import { enter, FAKE_MAIL, HOSTS, mailbox, passwordOf, type MailDeps, type Mailbox, type MailRow } from "./boxes.ts";
import { placeOf } from "./content.ts";
import { domainOf, ownerOf } from "./facts.ts";
import { addresses, envelope, headersOf, plainText } from "./parse.ts";
import { handOver, letter, SmtpError, type Outgoing } from "./smtp.ts";

// An answer to a mail (ML35 to ML39). An agent gives its words alone. Code sets everything else, shows all of it with 1
// button, and only that button, pressed by the mailbox's person, sends. What goes out is the row that was shown.

/** Where each host takes mail, by the name of its mailbox server. `keeps` is that it puts a copy in the sent folder itself. */
const SENDS: Record<string, Outgoing & { keeps: boolean }> = {
  [HOSTS.icloud]: { host: "smtp.mail.me.com", port: 587, secure: "starttls", keeps: false },
  [HOSTS.gmail]: { host: "smtp.gmail.com", port: 465, secure: "tls", keeps: true },
  [HOSTS.yandex]: { host: "smtp.yandex.ru", port: 465, secure: "tls", keeps: false },
};
/** Whether the Hub can send from a mailbox at this host. */
export const sendsFrom = (host: string): boolean => host in SENDS;
/** The tests' own host stands in the file that names their mailbox server, under this name. */
export const FAKE_SMTP = "smtp";
function outgoing(home: Home, box: Mailbox): (Outgoing & { keeps: boolean }) | null {
  const at = SENDS[box.host], file = join(home.root, FAKE_MAIL);
  if (at && process.env.IMPRNT_HUB_FAKES === "1" && existsSync(file)) return { host: "127.0.0.1", port: (JSON.parse(readFileSync(file, "utf8")) as Record<string, number>)[FAKE_SMTP] ?? 1, secure: "none", keeps: at.keeps };
  return at ?? null;
}
/** The name a host's outgoing server knows an account by: iCloud's wants the whole address. */
const nameOf = (box: Mailbox): string => box.host === HOSTS.icloud && !box.sign_in.includes("@") ? `${box.sign_in}@icloud.com` : box.sign_in;

interface Draft { id: number; mail: number; question: number | null; sender: string; recipient: string; subject: string; answers: string | null; refs: string[]; text: string; message_id: string }
type DraftSubject = Subject & { mail: number; /** The draft with no word on how sending it went. */ draft: string; over?: Line };

registerKind("mail-draft", {
  // The mail loop sends, since it alone knows the mailbox.
  ownTool: true, async run() {},
  settled: (q) => {
    const s = q.subject as DraftSubject;
    return q.state === "open" ? null : q.state === "expired" ? s.over ?? line("mailDraftReplaced") : `${s.over ?? line("mailDraftSending")}\n${s.draft}` as Line;
  },
});

/** Words shown as they are: Discord would read marks in them, and show a text other than the one that goes out. */
export const asWritten = (platform: Platform, s: string): string => platform !== "discord" ? s
  : s.split(/(https?:\/\/[^\s<>]+)/).map((p, i) => i % 2 ? p : p.replace(/[\\*_~`|<>#[\]]/g, "\\$&").replace(/^(\s*)([-+])/gm, "$1\\$2").replace(/^(\s*\d+)([.)])/gm, "$1\\$2")).join("");

/** Room kept under a draft for what is said about how sending it went. */
const ROOM = 400;

/** Shows an answer to a mail with its Send button, in place of any draft for that mail before it (ML35 ML36). */
export async function draftAnswer(d: MailDeps, person: number, chat: number, box: Mailbox, m: MailRow, words: string): Promise<Got> {
  // What a chat does not show would go out unseen.
  const text = plainText(words);
  if (!text) return { why: line("mailAskWhat") };
  if (m.proof === "failed" || m.answer?.orders) return { why: line("mailDraftNever") };
  if (!outgoing(d.home, box)) return { why: line("mailDraftNoHost", { host: box.host }) };
  const place = await placeOf(d.sql, m.id);
  if (!place) return { why: line("mailAskNoMail") };
  const imap = await enter(d.home, box);
  const head = await imap.part(place, "HEADER", 1024 * 1024).finally(() => imap.close());
  const h = headersOf(head), e = envelope(head, box.addresses, box.host);
  const to = e.replyTo ?? m.sender;
  if (!to) return { why: line("mailNoSender") };
  const came = ["to", "cc", "delivered-to", "x-original-to"].flatMap((n) => h.get(n) ?? []).flatMap((v) => addresses(v)).map((a) => a.address.toLowerCase());
  const from = box.addresses.find((a) => came.includes(a.toLowerCase())) ?? box.addresses[0]!;
  const ids = (name: string) => (h.get(name)?.[0] ?? "").match(/<[\x21-\x3b\x3d\x3f-\x7e]{1,900}>/g) ?? [];
  const answers = ids("message-id")[0] ?? null;
  const before = ids("references").length ? ids("references") : ids("in-reply-to");
  const subject = (/^(re|aw|antw)\s*:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`).trim().slice(0, 250);

  const [{ platform }] = await d.sql`select platform from chats where id = ${chat}` as [{ platform: Platform }];
  const is = (s: string) => asWritten(platform, s), key = (l: Line) => platform === "discord" ? `**${l}**` : l;
  const other = ownerOf(domainOf(to)) !== ownerOf(domainOf(m.sender));
  const shows = [
    `${key(line("mailDraftTo"))} ${is(to)}`, `${key(line("mailDraftSubject"))} ${is(subject)}`, `${key(line("mailDraftFrom"))} ${is(from)}`,
    ...(other ? [`${key(line("mailDraftCareful"))} ${line("mailDraftOther", { address: is(m.sender || line("mailNoSender")) })}`] : []), "", is(text),
  ].join("\n");
  const most = LIMITS[platform].text - ROOM;
  if (shows.length > most) return { why: line("mailDraftLong", { over: shows.length - most }) };
  const at = d.clock.now(), kind = { settingsFile: d.home.settings, clock: d.clock };
  return await d.sql.begin(async (tx): Promise<Got> => {
    await tx`select 1 from mails where id = ${m.id} for update`;
    const old = await tx`update questions set state = 'expired', decided_at = ${at}, done_at = ${at}, version = version + 1 where kind = 'mail-draft' and state = 'open' and (subject->>'mail')::bigint = ${m.id} returning id` as { id: number }[];
    await tx`update mail_drafts set state = 'replaced' where question = any(${tx.array(old.map((q) => Number(q.id)), "bigint")})`;
    if ((await tx`select 1 from questions where kind = 'mail-draft' and state = 'approved' and done_at is null and (subject->>'mail')::bigint = ${m.id}`).length) return { why: line("mailDraftGoing") };
    const q = await ask({ sql: tx, ...kind }, { chat, person, kind: "mail-draft", shows, buttons: [{ label: line("buttonMailSend"), role: "approve" }] }, at);
    // Send is its only button: a change is asked for in words.
    await tx`update questions set subject = ${{ what: line("mailWhat"), mail: Number(m.id), draft: shows } satisfies DraftSubject}, buttons = ${JSON.stringify([{ label: line("buttonMailSend"), role: "approve" }])}::text::jsonb where id = ${q}`;
    await tx`insert into mail_drafts (mail, question, sender, recipient, subject, answers, refs, text, message_id, state, at)
             values (${m.id}, ${q}, ${from}, ${to}, ${subject}, ${answers}, ${tx.array([...new Set([...before.slice(-20), ...(answers ? [answers] : [])])], "text")}, ${text}, ${`<${crypto.randomUUID()}@${domainOf(from)}>`}, 'shown', ${at})`;
    // The person's next words come to the agent with this draft and its mail's number, so they can change it (ML26).
    await tx`insert into mail_posts (mail, question, version, kind) values (${m.id}, ${q}, 1, 'log')`;
    return { text: line("mailDraftShown", { mail: Number(m.id) }) };
  });
}

/** Ends a draft with how it went: over, or open again with its button. */
async function went(d: MailDeps, draft: Draft, state: "sent" | "unclear" | "shown", over: Line): Promise<void> {
  const at = d.clock.now();
  await d.sql.begin(async (tx) => {
    await tx`update mail_drafts set state = ${state}, at = ${at} where id = ${draft.id}`;
    if (state === "shown") await tx`update questions set state = 'open', answer = null, by_person = null, decided_at = null, shows = (subject->>'draft') || ${`\n\n${over}`}, version = version + 1 where id = ${draft.question}`;
    else await tx`update questions set done_at = coalesce(done_at, ${at}), subject = subject || ${JSON.stringify({ over })}::text::jsonb, version = version + 1 where id = ${draft.question}`;
  });
}

/** Sends each draft its person pressed Send on, once (ML36 ML39). One runs at a time, so a draft found half sent was left so by a Hub that stopped, and nobody can tell whether it went. */
export async function sendDrafts(d: MailDeps): Promise<void> {
  for (const x of await d.sql`select * from mail_drafts where state = 'sending'` as Draft[]) await went(d, x, "unclear", line("mailSendUnclear"));
  const pressed = await d.sql`select x.*, m.mailbox from mail_drafts x join mails m on m.id = x.mail join mailboxes b on b.id = m.mailbox join questions q on q.id = x.question
                              where x.state = 'shown' and q.kind = 'mail-draft' and q.state = 'approved' and q.done_at is null and q.by_person = b.person order by x.id` as (Draft & { mailbox: number })[];
  for (const x of pressed) {
    const box = (await mailbox(d.sql, Number(x.mailbox)))!, at = outgoing(d.home, box), password = readValue(d.home, passwordOf(box)), now = d.clock.now();
    if (!at || !password) { await went(d, x, "shown", line("mailSendRefused", { reason: line("mailNoPassword") })); continue; }
    // Written down before the host hears of it, so whatever stops in between, it is never sent twice.
    if (!(await d.sql`update mail_drafts set state = 'sending', at = ${now} where id = ${x.id} and state = 'shown' returning id`).length) continue;
    const raw = letter({ from: x.sender, to: x.recipient, subject: x.subject, text: x.text, id: x.message_id, answers: x.answers, refs: x.refs, at: now });
    try { await handOver(at, nameOf(box), password, x.sender, x.recipient, raw); } catch (e) {
      const unknown = !(e instanceof SmtpError) || e.went === "unknown", reason = e instanceof Error ? e.message : String(e);
      d.log.write("error", "logMailFailed", { reason });
      await went(d, x, unknown ? "unclear" : "shown", unknown ? line("mailSendUnclear") : line("mailSendRefused", { reason: plainText(reason).slice(0, 200) }));
      continue;
    }
    const sent = line("mailSent", { time: shownTime(now, readSettings(d.home.settings).settings.timeZone) });
    await went(d, x, "sent", sent);
    if (!at.keeps) await keepCopy(d, box, raw).catch(async (e) => {
      d.log.write("error", "logMailFailed", { reason: String(e) });
      await went(d, x, "sent", `${sent} ${line("mailSentNoCopy")}` as Line);
    });
    // The next look sees the answer in the sent folder, and the mail is done (ML23).
    await d.sql`update mailboxes set tried_at = null where id = ${box.id}`;
  }
}

/** Puts a copy of what went out in the sent folder, as a mail program does. */
async function keepCopy(d: MailDeps, box: Mailbox, raw: string): Promise<void> {
  const [sent] = await d.sql`select path from mail_folders where mailbox = ${box.id} and role = 'sent' limit 1` as { path: string }[];
  if (!sent) throw new Error("no sent folder");
  const imap = await enter(d.home, box);
  try { await imap.append(sent.path, raw); } finally { await imap.close(); }
}
