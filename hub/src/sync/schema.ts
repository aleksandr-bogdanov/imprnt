// The store's part for the vault sync (page 213): each copy's last result on each machine, each machine's last run that worked, the
// requests that start a run (a turn's end, a nudge, Sync now, the Sync tool), and each run that sent changes, which the
// main machine turns into nudges for every other machine (SY08 SY15 SY22 SY23). Spread into the one schema.

export const SYNC_SCHEMA = [
  // `copy` is `vault:<person>` or `zone:<person>`, the zone inside that person's vault, or `zone` for the zone's
  // reference on the main machine. `reason` is a catalog line as
  // its key and slots. `clash` lists the notes left holding two versions (SY12), `redo` the merge commit whose notes the
  // agent did not get to merge (SY24); `told` the General line said (SY15); `head` the reference's last commit a run
  // saw, so a commit made there since counts as sent and nudges (SY22); `branch` and `root` a reference's line of
  // changes and first commit, recorded by the main machine and checked by every machine before it takes from it (SY07).
  `create table if not exists sync_copies (
     machine text not null,
     copy text not null,
     ok boolean not null,
     reason jsonb,
     failing_since timestamptz,
     last_ok_at timestamptz,
     told boolean not null default false,
     clash text[] not null default '{}',
     redo text,
     head text,
     branch text,
     root text,
     primary key (machine, copy))`,
  `create table if not exists sync_runs (
     machine text primary key,
     last_ok_at timestamptz)`,
  // `copy` null asks for every copy; `zone` asks for every copy of the zone.
  `create table if not exists sync_requests (
     id bigserial primary key,
     machine text not null,
     copy text,
     started_at timestamptz,
     done_at timestamptz,
     result jsonb)`,
  `create table if not exists sync_sent (
     id bigserial primary key,
     machine text not null,
     copy text not null,
     nudged boolean not null default false)`,
];

export const SYNC_TABLES = ["sync_copies", "sync_runs", "sync_requests", "sync_sent"];
