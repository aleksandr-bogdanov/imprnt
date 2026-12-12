// The store's part for councils (page 210), spread into the one schema, so it runs at every install.

export const COUNCIL_SCHEMA = [
  // A council: one question put to several seats, with one answer at the end (CO01). Its chat and the person whose
  // request started it or who approved it (X43 CO03); the name lines call it by, the question with its revision and the
  // brief every seat reads (CO12 CO33); debate on or off (CO13); its state, from running to done or stopped, and its
  // round (CO15); the checkpoint and what the person allowed past it (CO16); where the seats agree and what is disputed
  // (CO42); the news message whose reply closes it and the answer that did (CO29 CO39); when it ended and when its seats
  // went (CO32); who stopped it (CO35 CO37 CO38); its one status message as stored and as shown (CO23); the chain its
  // start was a link of (AM13); and the council whose saved question and answers it started from (CO40).
  `create table if not exists councils (
     id bigserial primary key,
     chat bigint not null references chats(id),
     asker integer,
     label text not null,
     question text not null,
     brief text not null default '',
     revision integer not null default 1,
     debate boolean not null default false,
     state text not null default 'running',
     round integer not null default 1,
     started_at timestamptz not null,
     checkpoint_at timestamptz not null,
     checkpoint_said boolean not null default false,
     rounds_ok integer not null default 0,
     ok_until timestamptz,
     agree text,
     disputed text,
     news bigint,
     answer text,
     done_at timestamptz,
     seats_gone_at timestamptz,
     stop_by text,
     fallback_said boolean not null default false,
     status_id text,
     status_shown text,
     status_state text,
     status_at timestamptz,
     status_tries integer not null default 0,
     status_next timestamptz,
     chain bigint,
     hop integer not null default 0,
     from_council bigint)`,
  // Each seat's answer, per round and per revision of the question: kept, whatever else happens (CO20 CO33).
  `create table if not exists council_answers (
     id bigserial primary key,
     council bigint not null references councils(id) on delete cascade,
     seat bigint not null,
     round integer not null,
     revision integer not null,
     text text not null,
     at timestamptz not null,
     unique (seat, round, revision))`,
  // A seat is a worker of its council (decision 1): its number, angle and brief; the engine conversation it goes on with
  // and that conversation's engine (CO14 CO44); the round and revision it works on; whether the person left it out
  // (CO21); the open question about it (CO19 CO26); whether it ran on its person's fallback (CO44).
  `alter table workers add column if not exists council bigint`,
  `alter table workers add column if not exists seat integer`,
  `alter table workers add column if not exists angle text`,
  `alter table workers add column if not exists seat_brief text`,
  `alter table workers add column if not exists session text`,
  `alter table workers add column if not exists session_engine text`,
  `alter table workers add column if not exists seat_round integer`,
  `alter table workers add column if not exists seat_revision integer`,
  `alter table workers add column if not exists left_out boolean not null default false`,
  `alter table workers add column if not exists asked bigint`,
  `alter table workers add column if not exists fell_back boolean not null default false`,
  // Every record a seat's runs had, so its removal finds each conversation one of them names, a recovered one's too (CO32).
  `alter table workers add column if not exists records bigint[] not null default '{}'`,
  // A council's news in its chat, which its reply closes (CO28 CO29).
  `alter table messages add column if not exists council bigint`,
];

export const COUNCIL_TABLES = ["councils", "council_answers"];
