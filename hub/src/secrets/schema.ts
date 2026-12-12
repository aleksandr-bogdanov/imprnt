// The store's part for page 219's secrets: the list of every secret the Hub uses, one row per secret and holder, with
// when and by whom it was set and never a value or a hash of one (SE02 SE04); and each Show a chat was asked for (SE13).
// Spread into the one schema, so it runs at every install.

export const SECRET_SCHEMA = [
  // `set_at` null is a listed secret with no value: not set (SE15 SE18). `set_by` is install, join, board, sign-in, or
  // account:<the account a sign-in used> (SE12 LG41).
  `create table if not exists secrets (
     name text not null,
     holder text not null,
     set_at timestamptz,
     set_by text,
     primary key (name, holder))`,
  // Each Set and Remove of a secret makes its next version, which each holder's row and handover carries, so a holder
  // that has not taken the latest gets it again at its next fetch (SE14 SE15).
  `alter table secrets add column if not exists version bigint not null default 0`,
  // A Show button and its press (SE13); its post holds exactly the value revealed, as chat history (SE17).
  `create table if not exists secret_shows (
     id bigserial primary key,
     chat bigint not null,
     name text not null,
     state text not null default 'asked',
     by_person bigint,
     asked_at timestamptz not null,
     platform_id text,
     shown text,
     tries integer not null default 0,
     next_try_at timestamptz)`,
  `alter table secret_shows add column if not exists post bigint`,
  // A tool login's tokens are values of the store, held in its file on the main machine (SE04): the row keeps only
  // which version of them is current, so a late writer changes nothing a newer sign-in or renewal set, and whether
  // they renew.
  `alter table tool_logins add column if not exists version bigint not null default 0`,
  `alter table tool_logins add column if not exists renewable boolean not null default false`,
  // A code pasted for a plan login waits in the secret store, never here (SE04 LG05): an earlier Hub's column goes,
  // and with it any code it held.
  `alter table plan_logins drop column if exists pasted`,
];

export const SECRET_TABLES = ["secrets", "secret_shows"];
