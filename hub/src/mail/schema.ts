import type { LineKey } from "../text/catalog.ts";

// The store's part for page 224: each person's mailboxes, a record of each mail with where it lies, what the reader said
// of it, how long it stays and where it was told, and what a person said about their mail. Never a mail's text (ML18).
// Spread into the one schema, so it runs at every install.

/** The Hub's posts that hold a stranger's words, or a model's about them: no agent takes them as talk (ML27 ML30). */
export const MAIL_POSTS: LineKey[] = ["typeMailLine", "typeMailTold", "mailUnread", "mailWaiting", "mailNewChat", "mailRefusedLine"];
/** How every question about mail is called, for the same reason. */
export const MAIL_ASKS = "mail-";

export const MAIL_SCHEMA = [
  // `state` is on or paused. `away_since` is when a mailbox was
  // last not reached, with why in the host's words, and `refused` that its password was (ML45). `prefix` is what
  // its host wants before the name of every folder but the inbox. `saves` is first while a copy of the whole mailbox is
  // still to be made before anything moves, then done or no (ML52). `entered_at` is when the Hub first used the password it
  // has now, for notices it caused itself (ML55). `account` is the sign-in name in 1 form, so an account is connected once,
  // `approved_at` when its person let the Hub file its mail, null while it may not (ML08), and `wait_until` when the copy goes on.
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
     saves text not null default 'no',
     connected_at timestamptz not null,
     entered_at timestamptz not null,
     tried_at timestamptz,
     looked_at timestamptz,
     away_since timestamptz,
     away_why text,
     refused boolean not null default false,
     approved_at timestamptz,
     wait_until timestamptz,
     counted_at timestamptz,
     received integer not null default 0,
     reported integer not null default 0,
     waiting integer not null default 0,
     unique (host, account))`,
  // Which chat lists every mail of a person, and which preset reads it, null for their own default (ML05). `board` is the pinned list of what is open (ML58).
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
  // `answer` is what the reader said, with no key in it, `mask` where in the mail's text its keys stand (ML56), `line` what
  // the person reads. `item` is the open mail it joins. `chat` is its matter's, `place` where it rests, a matter's folder
  // being `place_matter`'s. `live` is why it is in the inbox, until `until`, and `ended` how that ended; `pings` the times it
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
     seen boolean not null default false,
     arrived_at timestamptz not null,
     found_at timestamptz not null,
     state text not null,
     answer jsonb,
     mask jsonb,
     line text,
     item bigint,
     chat bigint,
     place text,
     place_matter bigint,
     live text,
     until timestamptz,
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
  // What a person said about their mail in their own words, given to the reader (ML29). A case is about 1 mail, by what it
  // was and who sent it. One with no mail is a wish about all of it.
  `create table if not exists mail_words (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     sender text,
     about text,
     says text not null,
     at timestamptz not null)`,
  // The person's matters as they set them: what each takes, and the chat it is told in, the folder its mail rests in, or
  // both (ML48 ML49). A chat with no row is a matter as well, by what it was made for. `closed` keeps the Hub's own posts
  // about mail out of the chat (ML50).
  `create table if not exists mail_matters (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     chat bigint references chats(id) on delete cascade,
     folder text,
     takes text not null default '',
     closed boolean not null default false,
     unique (person, chat))`,
  // `debug` shows under each line of the Mail chat how its mail was sorted (ML64). `batch` is when the batch of
  // old mail that runs was asked for, null when none does, and a mail's `backlog_at` when the one that took it was (ML65).
  `alter table mail_people drop column if exists log`,
  `alter table mail_people add column if not exists debug boolean not null default false`,
  // `backlog_rank` is its place in the order the person asked for.
  `alter table mails add column if not exists backlog_at timestamptz`,
  `alter table mails add column if not exists backlog_rank int`,
  `alter table mail_people add column if not exists batch timestamptz`,
  // Filing is a switch, off until a person turns it on, and no trial run comes before it. An old mail a batch only showed
  // is left for the next one, which files it.
  `alter table mailboxes alter column saves set default 'no', drop column if exists trial, drop column if exists question`,
  `update mailboxes set saves = 'no' where saves = 'first' and approved_at is null`,
  `delete from questions where kind in ('mail-trial', 'mail-adverts')`,
  `alter table mails drop column if exists trial, drop column if exists logged`,
  `update mails set backlog_at = null where state = 'old' and backlog_at is not null`,
  // The senders its person asked to be taken off the list of (ML59).
  `create table if not exists mail_left (
     person integer not null references people(id) on delete cascade,
     sender text not null,
     at timestamptz not null,
     primary key (person, sender))`,
  // The one copy made of each mailbox before its first move, in its person's private folder (ML52). It outlives the
  // mailbox's own row, so a person can still find and delete it. `day_bytes` is
  // what was fetched since the last wait, `stuck` the mail the connection broke on, and `tries` how often.
  `create table if not exists mail_saves (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     mailbox bigint references mailboxes(id) on delete set null,
     name text not null,
     folder text not null,
     mails integer not null default 0,
     bytes bigint not null default 0,
     day_bytes bigint not null default 0,
     stuck text,
     tries integer not null default 0,
     started_at timestamptz not null,
     done_at timestamptz)`,
  // What a chat asks of its person's mailboxes, for the main machine to answer; gone once read, since an answer may
  // hold a mail's text (ML04 ML18).
  `create table if not exists mail_requests (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     chat bigint not null references chats(id) on delete cascade,
     asked jsonb not null,
     got jsonb,
     asked_at timestamptz not null)`,
  // Whether a chat's session holds a mail's text, so a removal there asks first (ML41).
  `alter table chats add column if not exists holds_mail boolean not null default false`,
  // A post that makes no sound, as most about mail (ML21).
  `alter table posts add column if not exists silent boolean not null default false`,
];

/** The mailboxes, and what their people said. */
export const MAILBOX_TABLES = ["mailboxes", "mail_people", "mail_words", "mail_matters", "mail_left", "mail_saves"];
/** What was in the mailboxes, which points at the chats' posts: with the chats in a backup, and read anew without them. */
export const MAIL_TABLES = ["mail_folders", "mails", "mail_places", "mail_posts", "mail_moves", "mail_drafts"];
/** What is on its way between a chat and the mailboxes. It may hold a mail's text, so no backup takes its rows (ML18). */
export const MAIL_PASSING = ["mail_requests"];
