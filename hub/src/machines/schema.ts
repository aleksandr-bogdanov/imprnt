// The store's part for the household's machines (page 200): each machine with its shown name, its join request, its key's
// hash and its login, what it runs, and when it was retired; each settings version the main machine published (IH12);
// and each update asked of a machine with its steps (IH29). Spread into the one schema, so it runs at every install.

export const MACHINE_SCHEMA = [
  // Engine availability and a person's install yes, consumed only by the named machine (IH16).
  `create table if not exists engine_programs (
     machine text not null, engine text not null, problem text, installing text, install_job bigint,
     primary key (machine, engine))`,
  `alter table engine_programs add column if not exists observation text`,
  // The engine version a check last read on the machine: the effort lists and refusals of that version are the ones its
  // runs and saves read (EN25 EN21).
  `alter table engine_programs add column if not exists version text`,
  `create table if not exists hub_release (singleton boolean primary key default true check (singleton), checked_at timestamptz not null, version text)`,

  // `machine` is the name the machine joined with and never changes: chats, jobs and warnings hold it. `name` is what
  // the Board calls it, which a person may change (IH14). `login` is its own database login, held from its request on
  // and unique, so two machines never share one (IH22). `closed` shuts job admission on it while it retires (IH30).
  `create table if not exists machines (
     machine text primary key,
     name text not null,
     kind text not null,
     state text not null,
     key_hash text,
     login text,
     address text,
     asked_at timestamptz not null,
     joined_at timestamptz,
     retired_at timestamptz,
     retired_as text,
     gone_said boolean not null default false,
     version text,
     settings_version text,
     settings_changed boolean not null default false,
     closed boolean not null default false)`,
  // A retry can reuse its key, but every new request has its own identity (IH22).
  `alter table machines add column if not exists request_id text not null default gen_random_uuid()::text`,
  `alter table machines add column if not exists join_expires_at timestamptz`,
  // What let a machine in goes when it retires; the hash of its key stays recorded only to tell it it is retired (SE16).
  `alter table machines add column if not exists retired_key_hash text`,
  `update machines set join_expires_at = asked_at + interval '15 minutes' where state = 'asking' and join_expires_at is null`,
  `create unique index if not exists machines_login on machines (login)`,
  `create table if not exists settings_versions (
     id bigserial primary key,
     version text not null,
     body text not null,
     at timestamptz not null)`,
  `create table if not exists updates (
     id bigserial primary key,
     machine text not null,
     asked_at timestamptz not null,
     state text not null default 'asked',
     step text,
     plan text[] not null default '{}',
     version text,
     cause jsonb,
     ended_at timestamptz)`,
  // Recovery survives the updater that stops chats (IH17 IH29).
  `alter table updates add column if not exists before_version text, add column if not exists programs text[] not null default '{}'`,
  `alter table updates add column if not exists target_version text`,
  // One waiting or running update per machine, however often Update is pressed (BD50).
  `create unique index if not exists updates_open on updates (machine) where state in ('asked', 'running')`,
  // The mark of a retired machine, which the chats react to by archiving its chats with their history (CT23 IH30 IH33).
  `alter table in_touch add column if not exists retired_gone_at timestamptz`,
  // A file's copy on the added machine whose chat reads it: where it is, when it came, and its next try (IH10 MS30 VN16).
  `alter table files add column if not exists copy_path text, add column if not exists copied_at timestamptz,
     add column if not exists copy_next_try_at timestamptz, add column if not exists copy_cause text, add column if not exists copy_tries integer not null default 0,
     add column if not exists told_copy_window boolean not null default false`,
];

export const MACHINE_TABLES = ["machines", "settings_versions", "updates", "engine_programs", "hub_release"];
