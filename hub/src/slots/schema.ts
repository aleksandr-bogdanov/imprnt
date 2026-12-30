// The store's part for page 205's slots: which slot each running job holds, who waits for one, each machine's memory
// pressure and the answers it held for it, and each minute's memory measurements. Spread into the one schema, so it runs
// at every install.

export const SLOT_SCHEMA = [
  // The slot a job that runs an engine holds: its kept-running chat's own, or one of the shared ones (SL08 SL17); null
  // for work that runs no engine. A harvest that may give its shared slot to a person's message yields (SL17 HV32).
  `alter table jobs add column if not exists slot text`,
  `alter table jobs add column if not exists yields boolean not null default false`,
  // The process an engine job's agent runs as, written as it starts, which the machine measures (SL26 SL27).
  `alter table jobs add column if not exists pid integer`,
  // Work that found no slot, one row each: a message's turn by its message, other work by its request. The first time it
  // waited is its place in line, kept however often it tries again; it counts while its message or request still waits
  // and its chat still takes work (SL13 SL23). `why` is no shared slot free, memory pressure, or its kept-running chat's
  // own slot not free yet (SL08 SL15).
  `create table if not exists slot_waits (
     machine text not null,
     key text not null,
     chat bigint not null,
     message bigint,
     request bigint,
     person boolean not null,
     since timestamptz not null,
     why text not null,
     primary key (machine, key))`,
  // Whether a machine's system reports memory pressure now (SL15).
  `create table if not exists slot_state (
     machine text primary key,
     pressure boolean not null default false,
     at timestamptz not null)`,
  // Until when a machine starts no new agent, so a restart cuts none off; past it, starts go on by themselves (IH29).
  `alter table slot_state add column if not exists quiet_until timestamptz`,
  // Each per-message answer held for memory, once per message, which the Board counts by week (SL15).
  `create table if not exists memory_holds (
     message bigint primary key,
     machine text not null,
     at timestamptz not null)`,
  // Each minute's measurement on a machine, kept 7 days: each running agent's size by its engine, what is not a chat,
  // and the machine's whole memory, in bytes (SL27 SL28).
  `create table if not exists memory_samples (
     id bigserial primary key,
     machine text not null,
     at timestamptz not null,
     kind text not null,
     engine text,
     chat bigint,
     bytes bigint not null)`,
  `create index if not exists memory_samples_at on memory_samples (machine, at)`,
  // When a chat was last stopped over its own memory limit (SL26).
  `alter table chats add column if not exists over_memory_at timestamptz`,
];

export const SLOT_TABLES = ["slot_waits", "slot_state", "memory_holds", "memory_samples"];
