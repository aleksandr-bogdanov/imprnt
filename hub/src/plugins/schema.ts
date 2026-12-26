// The store's part for plugins (page 225): what the Hub keeps for any of them. Each plugin's own tables come with it.

export const PLUGIN_SCHEMA = [
  `create table if not exists plugin_settings (
     plugin text not null,
     person integer not null references people(id) on delete cascade,
     name text not null,
     value text not null,
     primary key (plugin, person, name))`,
  // `ran_at` is written before the work starts, so work a restart cut off is not run twice for the same time.
  `create table if not exists plugin_runs (
     plugin text not null,
     job text not null,
     ran_at timestamptz not null,
     primary key (plugin, job))`,
  // The tables plugins made and the backup part each belongs in, so a plugin that is gone or broken still has its own kept out of the wrong one (PG07).
  `create table if not exists plugin_tables (
     name text primary key,
     plugin text not null,
     part text not null)`,
  // The plugin a post or a question is of. Its words may come from outside, so a harvest reads none of them and an agent gets them marked.
  `alter table posts add column if not exists plugin text`,
  `alter table questions add column if not exists plugin text`,
  // A post that makes no sound, and a chat where the Hub posts everything so.
  `alter table posts add column if not exists silent boolean not null default false`,
  `alter table chats add column if not exists silent boolean not null default false`,
  // Whether a chat's session holds words from outside, so a removal there asks first (ML41).
  `alter table chats add column if not exists holds_outside boolean not null default false`,
  // A file whose text its message brings whole.
  `alter table files add column if not exists whole boolean not null default false`,
];
export const PLUGIN_TABLES = ["plugin_settings", "plugin_runs", "plugin_tables"];

