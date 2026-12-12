// The store's part for messages between chats (page 211), spread into the one schema, so it runs at every install.

export const MESSAGE_SCHEMA = [
  // An agent message is a message row in the chat it goes to, taken by that chat's machine like any other (X14). The
  // sending chat is kept by its number, name and person, never as a reference: a deleted sender's messages stay with the
  // chat that got them (CH36), and still name who sent them (AM22). `asked_by` is the person whose Withdraw it is
  // (AM30); `send_key` makes a repeated send the same message (AM23); `chain` and `hop` place it in its chain, a
  // person's own message being a chain's start at hop 0, its chain its own id (AM12 AM25).
  `alter table messages add column if not exists from_chat bigint`,
  `alter table messages add column if not exists from_name text`,
  `alter table messages add column if not exists from_person integer`,
  `alter table messages add column if not exists from_person_name text`,
  `alter table messages add column if not exists asked_by integer`,
  `alter table messages add column if not exists send_key text`,
  `alter table messages add column if not exists send_text_hash text`,
  `alter table messages add column if not exists chain bigint`,
  `alter table messages add column if not exists hop integer not null default 0`,
  `create unique index if not exists messages_send_key on messages (from_chat, send_key) where send_key is not null`,
  // A worker is one link of the chain its turn was in, and its report carries that chain on (AM13 AM25 WK29).
  `alter table workers add column if not exists chain bigint`,
  `alter table workers add column if not exists hop integer not null default 0`,
  // How many messages and workers a chain has taken in all, counted as each is made and never as rows that survive: a
  // chat deleted later takes its rows with it, never its chain's count (AM25). Keyed by the chain alone, so it stays.
  `create table if not exists message_chains (chain bigint primary key, links integer not null)`,
  // Whether another chat's message reached its chat's agent: a message of any other kind always has; an agent message
  // once its turn took it, which the post that shows it there marks for good, a send again of it included (AM10 AM30).
  // History, a handover's input, the Board's log and what is left to harvest read only what reached it.
  `create or replace function reached(kind text, message bigint) returns boolean language sql stable as
     $$ select kind not in ('errand', 'agent') or exists (select 1 from posts p where p.message = reached.message and p.kind = 'lineAgentMessage') $$`,
  // The reset and the plan a held message's one line named, which the Board shows too (AM16 AM17): a table of its own,
  // so a message's row keeps only its stamps (MS06); it goes with its message.
  `create table if not exists message_holds (
     message bigint primary key references messages(id) on delete cascade,
     until timestamptz,
     plan text not null)`,
  // The line in the sending chat while a message waits for a machine that is off or asleep, with Withdraw (AM30): kept
  // apart from the message, so a target deleted meanwhile leaves no live button behind; it goes with the sending chat.
  // An errand's line names why it waits, as page 201's list says it (MS15). waiting, withdrawn, taken, or gone with
  // its target; what the platform shows of it, and its tries (MS20).
  `create table if not exists message_waits (
     message bigint primary key,
     chat bigint not null references chats(id) on delete cascade,
     person integer not null,
     target text not null,
     machine text not null,
     state text not null default 'waiting',
     reason jsonb,
     platform_id text,
     shown text,
     tries integer not null default 0,
     next_try_at timestamptz)`,
];

export const MESSAGE_TABLES = ["message_holds", "message_waits", "message_chains"];
