import type { LineKey } from "../text/catalog.ts";

// The store's part for page 224: each person's mailboxes, the folders of each as last looked at, a record of each mail
// with where it lies, its reports and its moves, and what a person said about where mail belongs. Never a mail's text
// (ML18). Spread into the one schema, so it runs at every install.

/** The Hub's posts that hold a stranger's words, or a model's about them: no agent takes them as talk (ML27 ML30). */
export const MAIL_POSTS: LineKey[] = ["mailReport", "mailLines", "mailNeedsYou", "mailWaiting", "mailRefusedLine"];

export const MAIL_SCHEMA = [
  // `state` is on or paused. `away_since` is when a mailbox was last not reached, with why in the host's words, and
  // `refused` that its password was (ML45). `read_state` is how far the first read of its old mails got: none, asked,
  // proposed or answered (ML07 ML08), and
  // `question` the open proposal. `prefix` is what its host wants before the name of every folder but the inbox.
  // `saves` is first while a copy of the whole mailbox is still to be made before anything moves, then done or no (ML52).
  `create table if not exists mailboxes (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     host text not null,
     port integer not null,
     sign_in text not null,
     addresses text[] not null,
     state text not null default 'on',
     read_state text not null default 'none',
     prefix text not null default '',
     saves text not null default 'first',
     connected_at timestamptz not null,
     tried_at timestamptz,
     looked_at timestamptz,
     away_since timestamptz,
     away_why text,
     refused boolean not null default false,
     question bigint,
     counted_at timestamptz,
     received integer not null default 0,
     reported integer not null default 0,
     waiting integer not null default 0,
     unique (person, host, sign_in))`,
  // Which chat lists every mail of a person, and which preset reads it, null for their own default (ML05 ML21).
  `create table if not exists mail_people (
     person integer primary key references people(id) on delete cascade,
     chat bigint,
     preset text)`,
  // A folder as last looked at: while its host says the same three numbers, nothing in it changed. A mail numbered
  // below `base` was there when the mailbox was connected, so it is no new mail (ML10).
  `create table if not exists mail_folders (
     mailbox bigint not null references mailboxes(id) on delete cascade,
     path text not null,
     name text not null,
     role text,
     base bigint not null,
     validity bigint not null,
     next bigint not null default 0,
     messages bigint not null default -1,
     primary key (mailbox, path))`,
  // One mail of one mailbox, known by its whole header's hash (ML12). `state`: old, there before the mailbox was
  // connected; own, written by the mailbox's person; new, not read yet; unread, read twice with no verdict; reported,
  // its reports stored; filed, where it stays. `plan` is the folder a first read suggests
  // for an old mail in `plan_from`, null to stay; `plan_state` is open for one to be read whole, or read.
  // `reported_at` is when its report landed, kept here since a post may go with its chat; `tries` how often reading it failed.
  `create table if not exists mails (
     id bigserial primary key,
     mailbox bigint not null references mailboxes(id) on delete cascade,
     print text not null,
     sender_name text not null,
     sender text not null,
     subject text not null,
     message_id text,
     refs text[] not null default '{}',
     confirmed boolean not null,
     arrived_at timestamptz not null,
     found_at timestamptz not null,
     state text not null,
     verdict jsonb,
     chat bigint,
     folder text,
     asks boolean not null default false,
     listed boolean not null default false,
     told boolean not null default false,
     plan text,
     plan_from text,
     plan_state text,
     waits_told boolean not null default false,
     reported_at timestamptz,
     tries integer not null default 0,
     tried_at timestamptz,
     left_why text,
     flagged boolean not null default false,
     gone_at timestamptz,
     unique (mailbox, print))`,
  `create index if not exists mails_waiting on mails (mailbox, state) where state in ('new', 'unread', 'reported')`,
  `create index if not exists mails_message_id on mails (mailbox, message_id)`,
  // Where a mail lies now: its folder and its number there. On Gmail one mail lies in several.
  `create table if not exists mail_places (
     mailbox bigint not null references mailboxes(id) on delete cascade,
     path text not null,
     uid bigint not null,
     mail bigint not null references mails(id) on delete cascade,
     primary key (mailbox, path, uid))`,
  `create index if not exists mail_places_mail on mail_places (mail)`,
  // The posts about a mail: it leaves the inbox only once each has landed (ML31). `went_with` is the message whose turn took it (ML26),
  // `stale` that it names a chat its mail has left (ML28). `kind`: report, line, general, wait.
  `create table if not exists mail_posts (
     mail bigint not null references mails(id) on delete cascade,
     post bigint not null references posts(id) on delete cascade,
     kind text not null,
     went_with bigint,
     stale boolean not null default false,
     primary key (mail, post))`,
  `create index if not exists mail_posts_post on mail_posts (post)`,
  // Each move, written before it is made with the number its folder would give next and that number's validity, so one that broke off is found
  // done or done once (ML33 ML34). `proposal` is the question whose Approve asked for it,
  // `was_there` that the mail had that folder already, as one with several labels may, so an Undo leaves it that one,
  // `undoes` the move this one takes back.
  `create table if not exists mail_moves (
     id bigserial primary key,
     mail bigint not null references mails(id) on delete cascade,
     from_path text not null,
     to_path text not null,
     since bigint not null,
     validity bigint not null,
     proposal bigint,
     was_there boolean not null default false,
     undoes bigint,
     asked_at timestamptz not null,
     done_at timestamptz,
     undone_at timestamptz)`,
  // What a person said about where a sender's or a matter's mail belongs, given to the reader (ML29).
  `create table if not exists mail_memory (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     about text not null,
     says text not null,
     at timestamptz not null,
     unique (person, about))`,
  // The person's own map of their mail, the same for all their mailboxes: a folder by its name, the chat it belongs to, and
  // what it takes in their words. With no folder it is about the chat alone. `archive` takes what fits nowhere else;
  // `closed` keeps the Hub's own reports out of its chat (ML48 to ML51).
  `create table if not exists mail_map (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     folder text,
     chat bigint references chats(id) on delete set null,
     takes text not null default '',
     archive boolean not null default false,
     closed boolean not null default false)`,
  // The one copy made of each mailbox before its first move, in its person's private folder (ML52). It outlives the
  // mailbox's own row, so a person can still find and delete it.
  `create table if not exists mail_saves (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     mailbox bigint references mailboxes(id) on delete set null,
     name text not null,
     folder text not null,
     mails integer not null default 0,
     bytes bigint not null default 0,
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
];

/** The mailboxes, and what their people said. */
export const MAILBOX_TABLES = ["mailboxes", "mail_people", "mail_memory", "mail_map", "mail_saves"];
/** What was in the mailboxes, which points at the chats' posts: with the chats in a backup, and read anew without them. */
export const MAIL_TABLES = ["mail_folders", "mails", "mail_places", "mail_posts", "mail_moves"];
/** What is on its way between a chat and the mailboxes. It may hold a mail's text, so no backup takes its rows (ML18). */
export const MAIL_PASSING = ["mail_requests"];
