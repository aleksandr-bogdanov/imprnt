// The store's part for the backup (page 214). Spread into the one schema. The archive keys and the destination's login
// are never here: the database goes into the notes archive, and the keys open it (BK24); they live in files in the
// Hub's home, outside every archive.

export const BACKUP_SCHEMA = [
  // Each destination the household picked (BK18 BK22 BK35): `active` takes the copies and the removals, `trial` takes the
  // copies beside the active one until it has a good copy of everything, `stopped` keeps its copies and takes nothing.
  `create table if not exists backup_destinations (
     id serial primary key,
     remote text not null,
     name text not null,
     state text not null,
     picked_at timestamptz not null,
     stopped_at timestamptz,
     switched_from integer)`,
  // What each machine copies, as the Backup page ticks it (BK04); a machine with no row copies its default.
  `create table if not exists backup_ticks (
     machine text primary key,
     notes boolean not null,
     chats boolean not null,
     settings boolean not null)`,
  // The days the main machine asked every machine for its copy, by the date in the Backup page's zone (BK05 BK38), and
  // when it removed old copies after them (BK12).
  `create table if not exists backup_days (
     day text primary key,
     asked_at timestamptz not null,
     removed_at timestamptz)`,
  // A request that a machine copy now: the daily time, Back up now, a Retry (BK05 BK08 BK21).
  `create table if not exists backup_requests (
     id bigserial primary key,
     machine text not null,
     asked_at timestamptz not null,
     started_at timestamptz,
     done_at timestamptz,
     ok boolean,
     manual boolean not null default false)`,
  // The last run each machine made, whose name says which archives it holds: what a switch waits for (BK22 BK37).
  `create table if not exists backup_runs (
     machine text primary key,
     run text not null)`,
  // One destination active and one on trial at most, whatever two presses do at once (BK01 BK22).
  `create unique index if not exists backup_destinations_one on backup_destinations (state) where state in ('active', 'trial')`,
  // Each machine's work (`daily`, `full`, and on the main machine `remove`): whether it is due, its tries and next try
  // (BK25 BK27 BK32), its last success, and why it last failed. `action` names the one action a failure is of where a
  // work is many (a file's restore, a destination's setup), so only that action's success or Retry settles it (BK21).
  `create table if not exists backup_work (
     machine text not null,
     work text not null,
     due boolean not null default false,
     tries integer not null default 0,
     failing_since timestamptz,
     next_try_at timestamptz,
     unreachable boolean not null default false,
     reason jsonb,
     last_ok_at timestamptz,
     not_before text,
     args jsonb,
     attempt text,
     action text not null default '',
     primary key (machine, work, action))`,
  `do $$ begin
     if not exists (select 1 from information_schema.columns where table_name = 'backup_work' and column_name = 'action') then
       alter table backup_work add column action text not null default '';
       alter table backup_work drop constraint backup_work_pkey;
       alter table backup_work add primary key (machine, work, action);
     end if;
   end $$`,
  // Each copy of a run whose every part landed in its format, written with the run's status (BK09 BK10 BK29): `run`
  // names the copies made together, which go together; `ref` is the snapshot of a daily copy or the file of a full one,
  // whose size and SHA-256 were recorded as it was sent; `bad` says its latest check or read failed (BK26).
  `create table if not exists backup_copies (
     id bigserial primary key,
     destination integer not null,
     machine text not null,
     archive text not null,
     kind text not null,
     run text not null,
     made_at timestamptz not null,
     ref text not null,
     size bigint,
     sha256 text,
     bad boolean not null default false,
     removed_at timestamptz)`,
  // Each archive's latest check at each destination (BK26).
  `create table if not exists backup_checks (
     destination integer not null,
     archive text not null,
     at timestamptz not null,
     ok boolean not null,
     primary key (destination, archive))`,
  // A file restored on the machine whose copy it came from, asked on the Backup page, and what the restore said (BK15).
  `create table if not exists backup_restores (
     id bigserial primary key,
     machine text not null,
     copy bigint not null,
     file text not null,
     asked_at timestamptz not null,
     started_at timestamptz,
     done_at timestamptz,
     said jsonb)`,
  // What a chat's delete erased besides its rows, its engine sessions and its voice notes, so a restore that brings an
  // older copy back erases them again (BK17 CH26).
  `alter table tombstones add column if not exists erased jsonb`,
];

export const BACKUP_TABLES = ["backup_destinations", "backup_ticks", "backup_days", "backup_requests", "backup_work", "backup_copies", "backup_checks", "backup_runs", "backup_restores"];
