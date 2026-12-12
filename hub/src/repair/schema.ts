// The store's part for self-repair (page 215) and Grafana (page 217). Spread into the one schema, so it runs at every
// install and every restore.

export const REPAIR_SCHEMA = [
  // One problem being repaired on one machine, by its kind and its part: each try's time, when the next is due (null:
  // at the next check run, once the last of the tries failed), and the last cause (SR30 SR11 SR12 SR13).
  `create table if not exists repairs (
     machine text not null,
     kind text not null,
     part text not null,
     tries timestamptz[] not null default '{}',
     next_at timestamptz,
     cause jsonb,
     last_error text,
     primary key (machine, kind, part))`,
  // How many times one repair on one part worked on one day of the household's time zone (SR14).
  `create table if not exists repair_days (
     machine text not null,
     kind text not null,
     part text not null,
     day date not null,
     n integer not null,
     part_name text not null,
     repair text not null,
     primary key (machine, kind, part, day))`,
  // Each machine's database login and its password's SCRAM verifier, never the password: the database dump carries
  // them, so a restore makes every login again with the verifier it had and each machine connects unchanged (SR24 SR25).
  `create table if not exists login_verifiers (
     login text primary key,
     verifier text not null)`,
  // The verifier a machine asking to join sent with its request, made from a password it keeps (SR24).
  `alter table machines add column if not exists verifier text`,
  // A "Fix with an agent" press (SR20 SR21): what it is about, whose notes when it is in one person's own, the plan the
  // agent made, where it stands, and who approved it in which chat.
  `create table if not exists fixes (
     id bigserial primary key,
     warning text not null,
     problem jsonb not null,
     owner integer references people(id),
     pressed_at timestamptz not null,
     plan text,
     state text not null default 'planning',
     done_at timestamptz)`,
  `alter table fixes add column if not exists approver integer references people(id)`,
  `alter table fixes add column if not exists chat bigint`,
  // The turn's record an approved fix runs as, whose asker the person's tools read; Core's gate asks in it (SR21 X43).
  `alter table fixes add column if not exists record bigint`,
  // Self-repair's slow work is a job of the machine, of no chat, and the supervisor holds its stopper, as it holds the
  // merge agent's it starts: the chats leave those to it, and a retirement waits for them (SR03 IH30).
  `alter table jobs alter column chat drop not null`,
  `alter table jobs add column if not exists held_by text`,
  // One fix of a warning at a time: a press while one is planned, asked, approved or running is the same claim (SR21).
  `create unique index if not exists fixes_one on fixes (warning) where state in ('planning', 'asked', 'approved', 'fixing')`,
  // Grafana on the main machine (GF01 GF16): the port it got, and the address the Board frames.
  `create table if not exists grafana_state (
     one boolean primary key default true check (one),
     machine text not null,
     address text not null,
     port integer not null,
     version text,
     started_at timestamptz not null)`,
  // Each dashboard the Hub wrote: the version Grafana gave it then, and the Hub's own version of its file (GF04 GF22).
  `create table if not exists grafana_dashboards (
     uid text primary key,
     name text not null,
     written_version integer not null,
     file_hash text not null,
     asked text,
     asked_at timestamptz)`,
  // Household settings can change a rendered dashboard without changing its shipped file (GF06 BD14).
  `alter table grafana_dashboards add column if not exists rendered_hash text`,
  // Older releases committed claims before the API work; their interrupted questions can be answered again (GF22).
  `update grafana_dashboards set asked = substring(asked from 8) where asked like 'taking:%'`,
  // Every dashboard in Grafana as the last check saw it, the Hub's and people's, which a restore brings back (SR27).
  `create table if not exists grafana_saved (
     uid text primary key,
     json jsonb not null)`,
  `alter table grafana_state add column if not exists import_saved boolean not null default false`,
  // The tool commands a turn runs now, each by the engine's ID of it with its own start (SR05).
  `alter table cards add column if not exists commands jsonb not null default '{}'`,
  // An edit or a removal of a card that Its own messages being off holds back, so it stays to do and is warned of (X08).
  `alter table cards add column if not exists held boolean not null default false`,
  // A login refused because the Mac's keychain is locked, as the login's seam classified it (SR16).
  `alter table logins add column if not exists locked boolean not null default false`,
  // Whether Grafana answered at the last look, which the Board's frames and links follow (GF09).
  `alter table grafana_state add column if not exists answering boolean not null default true`,
  // The hash of a dashboard's content as the Hub last wrote it: the Hub's own only while it is the same (GF04).
  `alter table grafana_dashboards add column if not exists written_hash text`,
  // A try whose work only a later look proves, such as a connection restarted: the history line it writes then (SR34).
  `alter table repairs add column if not exists pending jsonb`,
  // The day a message's text moved to the backups: its stamps, tokens and names stay for the charts (GF18 GF19).
  `alter table messages add column if not exists moved_at timestamptz`,
];

export const REPAIR_TABLES = ["repairs", "repair_days", "login_verifiers", "fixes", "grafana_state", "grafana_dashboards", "grafana_saved"];
