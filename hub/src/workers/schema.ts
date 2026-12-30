// The store's part for workers (page 209), spread into the one schema, so it runs at every install.

export const WORKER_SCHEMA = [
  // Retain which worker an attempt served, so a late job Stop reaches its current state (WK33 BD52).
  `alter table jobs add column if not exists worker bigint`,
  // A worker: one job a chat handed to a helper agent (WK01). Its name, never given again (WK04); the task and the setup
  // and machine it was started on (WK05 WK06 WK18); the person whose turn started it, whose own tools alone it may use
  // (X43); its state, from waiting to done, failed or stopped (WK15), and who asked it to stop (WK22 WK33). Its job and
  // its turn's record while it runs (CH17 WK20); the setup it really ran on, its person's fallback on a used-up plan
  // (WK36); its own folder in the work folder until it is removed, and until when a failed or stopped one's is kept
  // (WK14 WK35). Its result or why it has none, the report its chat reads once its files are in the chat's folder (WK09
  // WK32); its last output and its attempt's start, with the silence lines said (WK12); the questions it waits on (WK34);
  // once its chat is deleted, what its machine could not erase of its
  // conversation there (WK27 CH23).
  `create table if not exists workers (
     id bigserial primary key,
     chat bigint not null references chats(id),
     name text not null unique,
     task text not null,
     preset text not null,
     model text not null,
     effort text,
     machine text not null,
     asker integer,
     state text not null default 'waiting',
     stop_by text,
     job bigint,
     record bigint,
     ran_on text,
     fallback_said boolean not null default false,
     folder text,
     keep_until timestamptz,
     result text,
     reason text,
     report text,
     reported boolean not null default false,
     asked_at timestamptz not null,
     started_at timestamptz,
     ended_at timestamptz,
     output_at timestamptz,
     quiet_said boolean not null default false,
     long_said boolean not null default false,
     asking bigint[] not null default '{}',
     erased text[])`,
  // The names workers were given, by their hash, so none is given again, also after its chat and its rows are deleted (WK04).
  `create table if not exists worker_names (
     hash text primary key)`,
  // Each file a worker made for its chat (WK32 WK35): its name, where the main machine holds it on its way to the chat's
  // machine when the two differ, and where it is in the chat's own folder once there.
  `create table if not exists worker_files (
     id bigserial primary key,
     worker bigint not null references workers(id) on delete cascade,
     name text not null,
     at_main text,
     placed text,
     cause text)`,
  // A turn a worker ran is its own, never its chat's answer (BD29 WK17).
  `alter table turns add column if not exists worker bigint`,
  // A worker's one line in its chat as posted and as shown (WK37), and whether its end was alerted (WK38). A worker that
  // ended before its Hub had these is over: only a new one is open.
  `alter table workers
     add column if not exists status_open boolean not null default false,
     add column if not exists status_id text,
     add column if not exists status_shown text,
     add column if not exists status_at timestamptz,
     add column if not exists status_tries integer not null default 0,
     add column if not exists status_next timestamptz,
     add column if not exists status_gone boolean not null default false,
     add column if not exists heard boolean not null default false`,
  `alter table workers alter column status_open set default true`,
  // Every event a worker's engine reported, for its page (WK17), a row each: one growing value would be written whole
  // at every event, which a small machine's card cannot keep up with.
  `create table if not exists worker_events (
     id bigserial primary key,
     worker bigint not null references workers(id) on delete cascade,
     event jsonb not null)`,
  `create index if not exists worker_events_worker on worker_events (worker, id)`,
  // A store that holds them in that one value: moved over once, and the table written anew, which gives its room back.
  `do $$ begin
     if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'workers' and column_name = 'reported_events') then
       insert into worker_events (worker, event) select w.id, e.event from workers w, jsonb_array_elements(w.reported_events) with ordinality e(event, n) order by w.id, e.n;
       alter table workers drop column reported_events;
       cluster workers using workers_pkey;
     end if;
   end $$`,
];

export const WORKER_TABLES = ["workers", "worker_names", "worker_files", "worker_events"];
