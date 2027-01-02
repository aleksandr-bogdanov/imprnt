// The store's part for page 226. It runs at every start.

export const REMINDER_SCHEMA = [
  // Days and times are kept as the clock on the wall shows them, and made into an instant only as they are read, so a clock
  // change moves nothing (RM03). Every round is counted from `first_day`. `next_day` is the day of the next one, null once a
  // single reminder came, and `again_at` when one put off comes again. `chat` is where it was asked: a chat that is gone leaves its reminders (RM07).
  `create table if not exists reminders (
     id bigserial primary key,
     person integer not null references people(id) on delete cascade,
     chat bigint not null,
     text text not null,
     first_day text not null,
     at_time text not null,
     unit text not null,
     every integer not null,
     weekdays text not null,
     next_day text,
     again_at timestamptz,
     made_at timestamptz not null)`,
];
export const REMINDER_TABLES = ["reminders"];
