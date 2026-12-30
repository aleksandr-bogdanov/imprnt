
// The store's part for page 224: each person's mailboxes, a record of each mail with where it lies, what the reader said
// of it, how long it stays and where it was told, and what a person said about their mail. Never a mail's text (ML18).
// It runs at every start.

/**
 * Gives each mailbox that has no list one, and its person's matters the folders said before there was a mailbox. The
 * folder for everything else can only move, never go, so a mailbox without one has no list yet, and nothing its person
 * took off a list comes back.
 */
export const NEW_LISTS = [
  `insert into mail_lists (mailbox, folder, kind) select b.id, d.folder, d.kind from mailboxes b cross join (values ('Newsletters', 'newsletters'), ('Receipts', 'receipts'), ('Seen', 'seen')) d (folder, kind)
     where not exists (select 1 from mail_lists l where l.mailbox = b.id and l.kind = 'seen') on conflict do nothing`,
  `insert into mail_lists (mailbox, folder, matter) select b.id, t.folder, t.id from mail_matters t join mailboxes b on b.person = t.person where t.folder is not null order by t.id on conflict do nothing`,
  `update mail_matters t set folder = null where folder is not null and exists (select 1 from mailboxes b where b.person = t.person)`,
];

export const MAIL_SCHEMA = [
  // `state` is on or paused. `away_since` is when a mailbox was
  // last not reached, with why in the host's words, and `refused` that its password was (ML45). `prefix` is what
  // its host wants before the name of every folder but the inbox. `entered_at` is when the Hub first used the password it
  // has now, for notices it caused itself (ML55). `account` is the sign-in name in 1 form, so an account is connected once,
  // `approved_at` when its person let the Hub file its mail, null while it may not (ML08).
  `create table if not exists mailboxes (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     host text not null,
     port integer not null,
     sign_in text not null,
     account text not null,
     addresses text[] not null,
     state text not null default 'on',
     prefix text not null default '',
     connected_at timestamptz not null,
     entered_at timestamptz not null,
     tried_at timestamptz,
     looked_at timestamptz,
     away_since timestamptz,
     away_why text,
     refused boolean not null default false,
     approved_at timestamptz,
     counted_at timestamptz,
     unique (host, account))`,
  // Which chat tells a person's mail that has no chat of its own, and which preset reads it, null for their own default (ML05). `board` is the pinned list of what is open (ML58).
  `create table if not exists mail_people (
     person integer primary key references people(id) on delete cascade,
     chat bigint,
     preset text,
     board text,
     board_text text)`,
  // A folder as last looked at: while its host says the same three numbers, nothing in it changed. A mail numbered
  // below `base` was there when the mailbox was connected, so it is no new mail (ML10). `shut` is why its host
  // would not open it at the last look.
  `create table if not exists mail_folders (
     mailbox bigint not null references mailboxes(id) on delete cascade,
     path text not null,
     name text not null,
     role text,
     base bigint not null,
     validity bigint not null,
     next bigint not null default 0,
     messages bigint not null default -1,
     shut text,
     primary key (mailbox, path))`,
  // One mail of one mailbox, known by its whole header's hash (ML12). `state`: old, there before the mailbox was connected;
  // own, written by its person; new, not read yet; unread, read twice with no answer; judged, read; told, its line stored.
  // `answer` is what the reader said, `line` what
  // the person reads. `item` is the open mail it joins. `chat` is its matter's, `place` where it rests, a matter's folder
  // being `place_matter`'s, or `place_folder` when the person named another folder of the mailbox. `live` is why it is in the inbox, and `ended` how that ended; `pings` the times it
  // may still ping. `reported_at` is when its line landed, kept here since a post may go with its chat. `filed_at` is when
  // the Hub put it where it rests, `inboxed` that it was seen in the inbox since it was told. `tries` is how often reading it failed. `bare` is one whose host has not
  // given its header, known by where it lies until then. `reached` is that it was ever seen in the inbox, so one outside it
  // was put there by its person or by the Hub, and `flag_ours` that its flag is the Hub's own.
  `create table if not exists mails (
     id bigserial primary key,
     mailbox bigint not null references mailboxes(id) on delete cascade,
     print text not null,
     sender_name text not null,
     sender text not null,
     subject text not null,
     message_id text,
     refs text[] not null default '{}',
     proof text not null,
     leaves boolean not null default false,
     arrived_at timestamptz not null,
     found_at timestamptz not null,
     state text not null,
     answer jsonb,
     line text,
     item bigint,
     chat bigint,
     place text,
     place_matter bigint,
     live text,
     ended text,
     ended_at timestamptz,
     pings timestamptz[] not null default '{}',
     pinged integer not null default 0,
     listed boolean not null default false,
     reported_at timestamptz,
     waits_told boolean not null default false,
     tries integer not null default 0,
     tried_at timestamptz,
     left_why text,
     flagged boolean not null default false,
     flag_ours boolean not null default false,
     bare boolean not null default false,
     reached boolean not null default false,
     kept boolean not null default false,
     inboxed boolean not null default false,
     filed_at timestamptz,
     gone_at timestamptz,
     unique (mailbox, print))`,
  `create index if not exists mails_waiting on mails (mailbox, state) where state in ('new', 'unread', 'judged')`,
  `create index if not exists mails_live on mails (mailbox) where live is not null`,
  `create index if not exists mails_message_id on mails (mailbox, message_id)`,
  // Where a mail lies now: its folder and its number there. On Gmail one mail lies in several.
  `create table if not exists mail_places (
     mailbox bigint not null references mailboxes(id) on delete cascade,
     path text not null,
     uid bigint not null,
     mail bigint not null references mails(id) on delete cascade,
     primary key (mailbox, path, uid))`,
  `create index if not exists mail_places_mail on mail_places (mail)`,
  // Where a mail was told: a post, or a question with its buttons at the version that names it. It leaves the inbox only
  // once each has landed (ML31). `went_with` is the message whose turn took it (ML26). `kind`: line, in the Mail chat;
  // log, as debug information, which no move waits for; told, anywhere else.
  `create table if not exists mail_posts (
     id bigserial primary key,
     mail bigint not null references mails(id) on delete cascade,
     post bigint references posts(id) on delete cascade,
     question bigint references questions(id) on delete cascade,
     version integer,
     kind text not null,
     went_with bigint)`,
  `create index if not exists mail_posts_mail on mail_posts (mail)`,
  `create index if not exists mail_posts_post on mail_posts (post)`,
  `create index if not exists mail_posts_question on mail_posts (question)`,
  // Each move, written before it is made with the number its folder would give next and that number's validity, so one
  // that broke off is found done or done once (ML33 ML34). `was_there` is that the mail had that folder already, as one
  // with several labels may, so an Undo leaves it that one, `undoes` the move this one takes back. `step` is
  // sent once the command that makes the copy went out and made once its host answered, with the number it gave the copy, so
  // no move is copied twice.
  `create table if not exists mail_moves (
     id bigserial primary key,
     mail bigint not null references mails(id) on delete cascade,
     from_path text not null,
     to_path text not null,
     since bigint not null,
     validity bigint not null,
     was_there boolean not null default false,
     undoes bigint,
     step text,
     made_uid bigint,
     made_validity bigint,
     asked_at timestamptz not null,
     done_at timestamptz,
     undone_at timestamptz)`,
  // An answer to a mail, exactly as it goes out: `text` is what was shown (ML36). `state`: shown, with its button; replaced
  // by a newer one; sending, from before its host hears of it; sent, once the host took it; unclear, when nobody can tell.
  `create table if not exists mail_drafts (
     id bigserial primary key,
     mail bigint not null references mails(id) on delete cascade,
     question bigint references questions(id) on delete set null,
     sender text not null,
     recipient text not null,
     subject text not null,
     answers text,
     refs text[] not null,
     text text not null,
     message_id text not null,
     state text not null,
     at timestamptz not null)`,
  // Its attachments in their order, each a file kept in the store with its bytes as they were when it was shown.
  `alter table mail_drafts add column if not exists uploads bigint[] not null default '{}'`,
  // What a person said about their mail in their own words, given to the reader (ML29). A case is about 1 mail, by what it
  // was and who sent it. One with no mail is a wish about all of it.
  `create table if not exists mail_words (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     sender text,
     about text,
     says text not null,
     at timestamptz not null)`,
  // Of cases with the very same words about the same sender only the newest counts.
  `delete from mail_words w using mail_words n where n.id > w.id and n.person = w.person and n.sender = w.sender and n.says = w.says and n.about is not null and w.about is not null`,
  // The person's own instructions for the reader and for the agent of a chat, null for the standard text (ML76).
  `alter table mail_people add column if not exists sorting text, add column if not exists summaries text, add column if not exists after_got text`,
  // The person's matters as they set them: what each takes, and the chat it is told in (ML48 ML49). A chat with no row is a
  // matter as well, by what it was made for. `folder` is only for what was said before there was a mailbox: the first one
  // takes it into its list.
  `create table if not exists mail_matters (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     chat bigint references chats(id) on delete cascade,
     folder text,
     takes text not null default '',
     unique (person, chat))`,
  `alter table mail_matters drop column if exists closed`,
  // `debug` shows under each line of the Mail chat how its mail was sorted (ML64). `batch` is when the batch of
  // old mail that runs was asked for, null when none does, and a mail's `backlog_at` when the one that took it was (ML65).
  `alter table mail_people add column if not exists debug boolean not null default false`,
  // `old_folders` has mail filed also out of the folders its person made (ML72).
  `alter table mail_people add column if not exists old_folders boolean not null default false`,
  // `mark_read` has mail its person is done with marked as read, and a mail's `read_set` is that it was, so it is done once (ML77).
  `alter table mail_people add column if not exists mark_read boolean not null default false`,
  `alter table mails add column if not exists read_set boolean not null default false`,
  // `backlog_rank` is its place in the order the person asked for.
  `alter table mails add column if not exists backlog_at timestamptz`,
  `alter table mails add column if not exists backlog_rank int`,
  // `grouped` is one of a large batch, which is read many at a time (ML68), and `doubted` one its person left out of the 1 press for all (ML70).
  // When the agent of its chat is to get it whole (ML69).
  `alter table mails add column if not exists give_at timestamptz`,
  `create index if not exists mails_give on mails (give_at) where give_at is not null`,
  `alter table mails add column if not exists grouped boolean not null default false, add column if not exists doubted boolean not null default false`,
  `alter table mails add column if not exists place_folder text, drop column if exists seen, drop column if exists mask`,
  `alter table mail_people add column if not exists batch timestamptz`,
  // What lies in the inbox, as of the last look (ML43).
  `alter table mailboxes add column if not exists inbox integer, add column if not exists unread integer, drop column if exists received, drop column if exists reported, drop column if exists waiting`,
  `alter table mailboxes drop column if exists saves, drop column if exists wait_until`,
  `drop table if exists mail_saves`,
  // Every mail waits for its person, for no day.
  `alter table mails drop column if exists until`,
  `update mails set live = 'read' where live in ('hold', 'unsure')`,
  `update mails set place = 'seen' where place in ('rubbish', 'archive')`,
  `update mails set live = 'read' where live = 'alarm'`,
  // The message that gave a mail to its chat's agent, until its answer is noted under the mail (ML64).
  `alter table mails add column if not exists given_in bigint`,
  // Messages of the Hub's to take off a platform, since their mails are told afresh (ML65).
  `create table if not exists mail_gone (
     id bigserial primary key,
     chat bigint not null references chats(id) on delete cascade,
     message text not null)`,
  // A post is known by a kind the text catalog has.
  `update posts set kind = 'typeMailTold' where kind = 'mailNewChat'`,
  // The senders its person asked to be taken off the list of (ML59).
  `create table if not exists mail_left (
     person integer not null references people(id) on delete cascade,
     sender text not null,
     at timestamptz not null,
     primary key (person, sender))`,
  // A mailbox's list of folders with what goes in each (ML73): a matter's mail, one `kind` of all the other mail
  // (receipts, newsletters, or seen for everything else), or nothing.
  `create table if not exists mail_lists (
     id bigserial primary key,
     mailbox bigint not null references mailboxes(id) on delete cascade,
     folder text not null,
     matter bigint references mail_matters(id) on delete set null,
     kind text,
     unique (mailbox, matter),
     unique (mailbox, kind))`,
  ...NEW_LISTS,
  // What a chat asks of its person's mailboxes, for the main machine to answer; gone once read, since an answer may
  // hold a mail's text (ML04 ML18).
  `create table if not exists mail_requests (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     chat bigint not null references chats(id) on delete cascade,
     asked jsonb not null,
     got jsonb,
     asked_at timestamptz not null)`,
];

/** The mailboxes, and what their people said. */
export const MAILBOX_TABLES = ["mailboxes", "mail_people", "mail_words", "mail_matters", "mail_lists", "mail_left"];
/** What was in the mailboxes, which points at the chats' posts: with the chats in a backup, and read anew without them. */
export const MAIL_TABLES = ["mail_folders", "mails", "mail_places", "mail_posts", "mail_moves", "mail_drafts"];
/** What is on its way between a chat and the mailboxes, and between the Hub and a platform. It may hold a mail's text, so no backup takes its rows (ML18). */
export const MAIL_PASSING = ["mail_requests", "mail_gone"];
