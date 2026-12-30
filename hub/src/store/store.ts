import { HISTORY_SCHEMA } from "../backup/history-schema.ts";
import type { SQL, TransactionSQL } from "bun";
import type { LineKey } from "../text/catalog.ts";
import type { WarningLine } from "../text/warning-names.ts";
import { MACHINE_SCHEMA, MACHINE_TABLES } from "../machines/schema.ts";
import { WORKER_SCHEMA, WORKER_TABLES } from "../workers/schema.ts";
import { SLOT_SCHEMA, SLOT_TABLES } from "../slots/schema.ts";
import { SYNC_SCHEMA, SYNC_TABLES } from "../sync/schema.ts";
import { BACKUP_SCHEMA, BACKUP_TABLES } from "../backup/schema.ts";
import { MESSAGE_SCHEMA, MESSAGE_TABLES } from "../messages/schema.ts";
import { COUNCIL_SCHEMA, COUNCIL_TABLES } from "../councils/schema.ts";
import { REPAIR_SCHEMA, REPAIR_TABLES } from "../repair/schema.ts";
import { VIEW_SCHEMA, wordsStatement } from "../grafana/views.ts";
import { SECRET_SCHEMA, SECRET_TABLES } from "../secrets/schema.ts";
import { PLUGIN_SCHEMA, PLUGIN_TABLES } from "../plugins/schema.ts";
import { leaveOut, plugins, pluginTables } from "../plugins/registry.ts";

// The Hub's tables and the few things H1 reads and writes in them. A warning is a row keyed by its cause; only the check
// that raised it removes it, when it sees the cause gone, and writes that to the history list (X06 BD25).

/** The Hub's own tables, made by the install (IH05); every statement can run again and changes nothing the second time (IH19). */
const SCHEMA = [
  `create table if not exists warnings (
     key text primary key,
     machine text not null,
     kind text not null,
     what jsonb not null,
     todo jsonb not null,
     facts jsonb not null,
     raised_at timestamptz not null,
     checked_at timestamptz not null)`,
  `create table if not exists history (
     id bigserial primary key,
     at timestamptz not null,
     level text not null,
     what jsonb not null)`,
  `create index if not exists history_time on history (at desc, id desc)`,

  `create table if not exists checks (
     id bigserial primary key,
     machine text not null,
     started_at timestamptz not null,
     ended_at timestamptz not null,
     warnings integer not null)`,
  `create table if not exists machine_reports (
     machine text primary key,
     at timestamptz not null,
     health jsonb not null)`,
  `create table if not exists gaps (
     key text primary key,
     shown bigint not null)`,
  `create table if not exists turns (
     id bigserial primary key,
     at timestamptz not null,
     preset_id text not null,
     engine text not null,
     model text not null,
     reported_model text,
     input_tokens bigint,
     output_tokens bigint,
     cached_tokens bigint,
     ended text not null,
     reason text)`,
  `create table if not exists engine_versions (
     machine text not null,
     engine text not null,
     version text not null,
     primary key (machine, engine, version))`,
  // The household's people and their accounts (IH26), and each chat app's bot (IH28 MS29). A person's id is given once,
  // here, and names everything of theirs: their folder, their vault, their General; a name is only what people read.
  `create table if not exists people (
     id serial primary key,
     name text not null,
     quiet text,
     important text[] not null default '{}',
     added_at timestamptz not null)`,
  `create table if not exists accounts (
     platform text not null,
     account text not null,
     server text,
     person integer not null references people(id),
     primary key (platform, account))`,
  `create table if not exists bots (
     platform text primary key,
     me text not null,
     cursor text,
     read_at timestamptz)`,
  // A chat is one Discord channel or one Telegram chat, one person's, with its engine conversation (H3's decision 4).
  `create table if not exists chats (
     id bigserial primary key,
     person integer not null references people(id),
     platform text not null,
     place text not null,
     server text,
     name text not null,
     general boolean not null default false,
     machine text not null,
     session text,
     session_preset text,
     cursor text,
     last_message_at timestamptz,
     read_at timestamptz,
     added_at timestamptz not null,
     unique (platform, place))`,
  // Each Discord server the household uses, with its own Chats and Archive folders (IH28).
  `create table if not exists discord_servers (
     id text primary key, name text not null, chats_folder text, archive_folder text, archive_overflow text[] not null default '{}')`,
  // A message with its five stamps, each written once and in order, which the table itself holds to (MS04 MS05).
  `create table if not exists messages (
     id bigserial primary key,
     chat bigint not null references chats(id),
     platform_id text not null,
     person integer references people(id),
     kind text not null default 'person',
     text text not null,
     sent_at timestamptz,
     reply_to text,
     received_at timestamptz not null,
     acked_at timestamptz,
     started_at timestamptz,
     answered_at timestamptz,
     delivered_at timestamptz,
     answer text,
     outcome text,
     files_missing boolean not null default false,
     unique (chat, platform_id),
     check (acked_at is null or acked_at >= received_at),
     check (started_at is null or (acked_at is not null and started_at >= acked_at)),
     check (answered_at is null or (started_at is not null and answered_at >= started_at)),
     check (delivered_at is null or (answered_at is not null and delivered_at >= answered_at)))`,
  `create or replace function stamps_once() returns trigger language plpgsql as $$
   begin
     if (old.received_at is distinct from new.received_at)
       or (old.acked_at is not null and old.acked_at is distinct from new.acked_at)
       or (old.started_at is not null and old.started_at is distinct from new.started_at)
       or (old.answered_at is not null and old.answered_at is distinct from new.answered_at)
       or (old.delivered_at is not null and old.delivered_at is distinct from new.delivered_at) then
       raise exception 'a stamp is written once';
     end if;
     return new;
   end $$`,
  `create or replace trigger stamps_once before update on messages for each row execute function stamps_once()`,
  `create table if not exists files (
     id bigserial primary key,
     message bigint not null references messages(id),
     ref text not null,
     origin text,
     kind text not null,
     name text not null,
     path text,
     saved_at timestamptz,
     tries integer not null default 0,
     next_try_at timestamptz,
     told_missing boolean not null default false,
     missed_by bigint references messages(id),
     went_with bigint references messages(id))`,
  // Everything the Hub posts, an answer's parts and its own lines alike, stored before any of it is posted (X14 MS22).
  `create table if not exists posts (
     id bigserial primary key,
     chat bigint not null references chats(id),
     message bigint references messages(id),
     kind text not null,
     text text not null,
     file text,
     stored_at timestamptz not null,
     platform_id text,
     delivered_at timestamptz,
     tries integer not null default 0,
     next_try_at timestamptz not null,
     cause text,
     unsure boolean not null default false,
     told boolean not null default false)`,
  // A message from an account that is no person's, logged and kept out of every chat (MS02).
  `create table if not exists strangers (
     id bigserial primary key,
     platform text not null,
     account text not null,
     place text not null,
     at timestamptz not null,
     text text not null)`,
  `create table if not exists model_efforts (
     engine text not null, provider text not null, model text not null, efforts jsonb not null,
     primary key (engine, provider, model))`,
  // Each list belongs to the engine version that gave it, as each refusal a turn recorded does: a machine reads only the
  // version it runs ("" before a check read one), so another version's never refuses for it (EN25 EN21).
  `alter table model_efforts add column if not exists version text not null default ''`,
  `alter table model_efforts drop constraint if exists model_efforts_pkey`,
  `create unique index if not exists model_efforts_by_version on model_efforts (engine, version, provider, model)`,
  `alter table turns add column if not exists engine_version text not null default ''`,
  `create table if not exists models_seen (
     preset_id text not null,
     model text not null,
     primary key (preset_id, model))`,
  // A chat's own progress choices; null follows the global default on the Board's Settings page (PC20).
  `alter table chats add column if not exists after_answer text`,
  `alter table chats add column if not exists detail text`,
  // A person's late limits and delivery limit, in seconds (MS13 MS07).
  `alter table people add column if not exists ack_limit integer not null default 30`,
  `alter table people add column if not exists start_limit integer not null default 60`,
  `alter table people add column if not exists step_limit integer not null default 600`,
  `alter table people add column if not exists delivery_limit integer not null default 60`,
  // A message a turn took: from then on Withdraw cannot take it back, and a Withdraw that came first keeps it from the
  // turn, one store transition each (MS32).
  `alter table messages add column if not exists taken boolean not null default false`,
  // One status card per message (PC02): what the turn did, from the engine's real events only (PC04), each event as the
  // engine reported it (PC17), the wait reason it names (MS14), the limits that spoke (MS16), and the card as the
  // platform shows it, so it is edited in place, never posted twice, also after a restart.
  `create table if not exists cards (
     message bigint primary key references messages(id),
     chat bigint not null references chats(id),
     started_at timestamptz,
     events jsonb not null default '[]',
     last_step_at timestamptz,
     reason jsonb,
     reason_limit text,
     spoke text[] not null default '{}',
     stop_asked boolean not null default false,
     platform_id text,
     shown text,
     shown_state text,
     edited_at timestamptz,
     tries integer not null default 0,
     next_try_at timestamptz,
     removed boolean not null default false,
     hourglass text,
     settled boolean not null default false)`,
  // A question that needs a person's press (AP01): who asked, what it shows, what it would change and that as it was
  // (AP19), its buttons and its state; the first press decides it in one transaction (AP15).
  `create table if not exists questions (
     id bigserial primary key,
     chat bigint not null references chats(id),
     person integer not null references people(id),
     kind text not null,
     shows text not null,
     details text,
     subject jsonb,
     snapshot text,
     buttons jsonb not null,
     version integer not null default 1,
     state text not null default 'open',
     answer text,
     by_person integer references people(id),
     decided_at timestamptz,
     asked_at timestamptz not null,
     expires_at timestamptz,
     expired_line text,
     done_at timestamptz,
     platform_id text,
     shown text,
     tries integer not null default 0,
     next_try_at timestamptz)`,
  // When each machine that runs chats last showed it runs them: a machine out of touch shows on the card (MS24).
  `create table if not exists in_touch (
     machine text primary key,
     at timestamptz not null)`,
  // Page 203: what the platform says of a file's size, the last cause a download failed with, a file over the platform's
  // limit for a bot (VN17), the window line said (VN16), what the image reader saw (VN20), and when it was deleted (VN33).
  `alter table files add column if not exists size bigint`,
  `alter table files add column if not exists cause text`,
  `alter table files add column if not exists too_big boolean not null default false`,
  `alter table files add column if not exists told_window boolean not null default false`,
  `alter table files add column if not exists description text`,
  `alter table files add column if not exists deleted_at timestamptz`,
  // A Telegram album comes as one update per photo, with one media group id: the Hub keeps it as one message (VN22).
  `alter table messages add column if not exists album text`,
  // When a file came with its message: an album's turn waits until no new photo of it has come for a while (VN22).
  `alter table files add column if not exists came_at timestamptz`,
  // How long a person waits for a voice note's words before its card says so (VN21).
  `alter table people add column if not exists transcribe_limit integer not null default 120`,
  // A voice note's transcription: its pieces with the words each got, its state, its tries and what the person was told
  // (VN05 VN07 VN10 VN11), the message that went on without its words and the one they went with (VN36 VN34), and the
  // stamp written when its words were ready (VN24).
  `create table if not exists voices (
     file bigint primary key references files(id),
     state text not null default 'waiting',
     started boolean not null default false,
     pieces jsonb,
     words text,
     words_path text,
     tries integer not null default 0,
     next_try_at timestamptz not null,
     cause text,
     told_failed boolean not null default false,
     told_window boolean not null default false,
     went_on bigint references messages(id),
     went_with bigint references messages(id),
     transcribed_at timestamptz)`,
  // A file a chat sends, stored in the store with the answer it goes out with, so it is posted from whichever machine
  // posts, after the turn's own folder is gone (VN26 X14); a file too big for the platform is stored as its parts (VN28).
  `create table if not exists uploads (
     id bigserial primary key,
     chat bigint not null references chats(id),
     message bigint references messages(id),
     name text not null,
     photo boolean not null,
     bytes bytea not null,
     caption text,
     stored_at timestamptz not null)`,
  `alter table posts add column if not exists upload bigint references uploads(id)`,
  // A file the chat sent that a reply carries: saved from the store by the chat's file job, as a download is (MS31).
  `alter table files add column if not exists upload bigint references uploads(id)`,
  // ---- Chats made, archived, compacted and deleted (page 204) ----
  // A chat's name as names are compared (CH54), unique over every chat the Hub holds but the Generals, which the Hub
  // names itself, every Discord one General (CH58): archived chats and ones whose channel is gone keep theirs, and a
  // deleted chat's rows are gone, which frees it (CH57).
  `alter table chats add column if not exists name_key text not null`,
  `drop index if exists chats_name_key`,
  `create unique index if not exists chats_name_key_chats on chats (name_key) where not general`,
  // A chat being made has no channel yet (CH34 CH61).
  `alter table chats alter column place drop not null`,
  // making, open, archiving, archived or deleting; a channel deleted in Discord is gone_at, whatever the state (CH37).
  `alter table chats add column if not exists state text not null default 'open'`,
  `alter table chats add column if not exists gone_at timestamptz`,
  `alter table chats add column if not exists gone_asked boolean not null default false`,
  // The setup approved for the chat (EN09 EN12): its preset by ID and the engine it was approved on. Its model and effort
  // are what an older Hub kept as the chat's own, which its upgrade moves into a preset (EN36), so they stay null.
  `alter table chats add column if not exists preset text`,
  `alter table chats add column if not exists model text`,
  `alter table chats add column if not exists engine text`,
  `alter table chats add column if not exists effort text`,
  // What the archive changed on the channel, so a reopen puts back only that (CH20).
  `alter table chats add column if not exists archived_overwrites jsonb`,
  `alter table chats add column if not exists results_told boolean not null default false`,
  // Paused on the Board: the chat answers nothing until Resume (BD38 MS15).
  `alter table chats add column if not exists paused boolean not null default false`,
  // Compaction (CH41 to CH51): what an older Hub kept as the chat's own setting, which its upgrade moves into a preset
  // (EN36), so it stays null; the size of its conversation as
  // its last turn reported it; when it was last compacted; the handover its fresh conversation starts from.
  `alter table chats add column if not exists compaction text`,
  `alter table chats add column if not exists size bigint`,
  `alter table chats add column if not exists suggested boolean not null default false`,
  `alter table chats add column if not exists compacted_at timestamptz`,
  `alter table chats add column if not exists handover text`,
  // When older history moved to the backups (BD57), written by the backup.
  `alter table chats add column if not exists history_moved_at timestamptz`,
  `alter table turns add column if not exists chat bigint`,
  // The Chats list reads each chat's cost and the model of its last answer (BD58 BD29).
  `create index if not exists turns_chat on turns (chat, id)`,
  // The check reads which presets ran a turn lately (EN35).
  `create index if not exists turns_at on turns (at)`,
  // A turn's price, where its provider names one (LG19 BD58); null is no price recorded.
  `alter table turns add column if not exists cost numeric`,
  `alter table turns add column if not exists pays text`,
  // Why a turn was stopped, when it was not a person's Stop: an archive (CH17).
  `alter table cards add column if not exists stop_cause text`,
  // The first explanation actually shown for each wait cause, kept with its card for the slow-answer history (BD41).
  `alter table cards add column if not exists explanations jsonb not null default '{}'`,
  // Every step of making a chat, with what it gave (CH34 CH61): todo, done, failed, or unknown when its answer never came.
  `create table if not exists chat_steps (
     chat bigint not null references chats(id),
     step text not null,
     ordinal integer not null,
     state text not null default 'todo',
     result jsonb,
     cause text,
     asked_from bigint,
     told boolean not null default false,
     primary key (chat, step))`,
  // A job a chat started (CH17): a turn, a worker, a council seat, a harvest, a move. Each machine stops its own.
  `create table if not exists jobs (
     id bigserial primary key,
     chat bigint not null references chats(id),
     kind text not null,
     label text not null,
     machine text not null,
     started_at timestamptz not null,
     stop_asked boolean not null default false,
     stopped_at timestamptz,
     cancellable boolean not null default true,
     stop_by text)`,
  // What a person asked of a chat, in words, on the Board or with a button, which the chats carry out (CH10 CH20 CH41
  // CH53 CH61 CH21). Asked in one chat about another, `from_chat` is where the answer goes.
  `create table if not exists requests (
     id bigserial primary key,
     chat bigint not null,
     kind text not null,
     person integer,
     from_chat bigint,
     args jsonb not null default '{}',
     asked_at timestamptz not null,
     state text not null default 'open',
     step text,
     told text[] not null default '{}',
     done_at timestamptz)`,
  // A deleted chat's identity, never given again, also after a backup restore (CH26).
  `create table if not exists tombstones (
     chat bigint primary key,
     at timestamptz not null)`,
  // The engines each machine can run, as its chats saw them at their start (EN17).
  `alter table in_touch add column if not exists logins text[] not null default '{}'`,
  // The session each turn ran in, so a delete erases every one the chat had (CH23), and whether it wrote a handover,
  // which is never the chat's answer (BD29).
  `alter table turns add column if not exists session text`,
  `alter table turns add column if not exists handover boolean not null default false`,
  // A chat whose conversation a compact or an engine change is changing takes no turn meanwhile (CH44).
  `alter table chats add column if not exists changing boolean not null default false`,
  // The last message a harvest covered and the last one a compacted conversation held (CH43 CH44).
  `alter table chats add column if not exists harvested_to bigint`,
  // Hub lines and question versions are harvested independently of the person's message IDs (HV07).
  `alter table posts add column if not exists harvested boolean not null default false`,
  `alter table questions add column if not exists harvested text`,
  // When a chat is harvested: nightly, compact (only before a compact, after an engine change and when a person asks) or
  // never; its own longer harvest time limit in minutes (null: the household's); and its last harvest's failure, with
  // whether it tries again, until a later harvest of it works (HV05 HV15 HV22 HV36).
  `alter table chats add column if not exists harvest_mode text not null default 'nightly' check (harvest_mode in ('nightly', 'compact', 'never'))`,
  // A store whose chats were either harvested or never harvested keeps each chat's choice.
  `do $$ begin
     if exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'chats' and column_name = 'never_harvest') then
       update chats set harvest_mode = 'never' where never_harvest;
       alter table chats drop column never_harvest;
     end if;
   end $$`,
  // A chat with no harvest of its own follows the household's (HV42). Every night was every chat's own default before,
  // so a chat holding it never chose; it follows the household's, which is every night until a person changes it.
  `do $$ begin
     if exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'chats' and column_name = 'harvest_mode' and is_nullable = 'NO') then
       alter table chats alter column harvest_mode drop not null, alter column harvest_mode drop default;
       update chats set harvest_mode = null where harvest_mode = 'nightly';
     end if;
   end $$`,
  `alter table chats add column if not exists harvest_limit integer`,
  `alter table chats add column if not exists harvest_failed jsonb`,
  // Each day a piece of daily work ran, by its name and the date its time passed on (HV01 HV04).
  `create table if not exists daily_runs (
     work text not null,
     day text not null,
     at timestamptz not null,
     primary key (work, day))`,
  // The parts of a turn's own answer, which the message already holds whole: a readable history shows that answer once
  // and keeps every other post of the message, such as a notice or a sent file's caption (X25).
  `alter table posts add column if not exists own_answer boolean not null default false`,
  // A post the platform refused for its own form, which no later try can change: kept undelivered, tried no more.
  `alter table posts add column if not exists refused_at timestamptz`,
  // Posted without a sound.
  `alter table posts add column if not exists silent boolean not null default false`,
  // The message a turn answered, so its chart numbers leave only after that message's own history moved (GF18).
  `alter table turns add column if not exists message bigint`,
  `alter table chats add column if not exists compacted_to bigint`,
  // A compact by setting that failed, and the setting it failed on: it is not tried again until something changes (CH49).
  `alter table chats add column if not exists compact_failed_at timestamptz`,
  `alter table chats add column if not exists compact_failed_on text`,
  // What an archive changed on the channel: the folder it came from and each overwrite as it was (CH20).
  `alter table chats add column if not exists archived_from text`,
  // The Archive category an archived chat's channel is in, so one left with no folder by that category's deletion is
  // moved into the Archive made again, never reopened (CH11 CH14).
  `alter table chats add column if not exists archived_in text`,
  // The Chats category an open chat's or a General's channel is in, so one left with no folder by that category's
  // deletion is moved into the Chats made again (CH02).
  `alter table chats add column if not exists chats_in text`,
  // The Chats categories made when Chats was full, as Archive 2 is for Archive (CH02 CH11).
  `alter table discord_servers add column if not exists chats_overflow text[] not null default '{}'`,
  `alter table chats add column if not exists archive_undo jsonb`,
  `alter table chats add column if not exists session_login text`,
  // The channel's name as the Hub last saw it, so a rename shows even where the compared name stays (CH52).
  `alter table chats add column if not exists channel_name text`,
  // What a request was asked with, as asked: one open request per chat, kind and that, so a second ask of the same is
  // the first (CH44), whatever its steps have added to its arguments since.
  `alter table requests add column if not exists asked jsonb not null default '{}'`,
  `create unique index if not exists requests_open on requests (chat, kind, asked) where state = 'open'`,
  // ---- A cut-off turn (page 206) ----
  // Each turn's record, written as the engine reports it (CT04 CT09). Its owner kind and row (a chat message now; a
  // worker, a council seat or a harvest later), whose handler decides what follows a cut, and its job row (CH17). The
  // setup it ran on, which a saved answer is settled against (EN28). `handed` once its input went to the engine (CT02),
  // with the machine's boot and the engine's process group (CT17), the session as soon as the engine names it, every
  // event read, in order, and `complete` once the last of them, an end, was stored. `ended` is null while the engine's
  // end is not known, then how the end is classified, written once with its cause (`broke`, `stopped`); `decided` is
  // null until what follows is committed with its effect. `folder` names the turn's own folder until it is removed.
  `create table if not exists turn_records (
     id bigserial primary key,
     owner text not null,
     message bigint references messages(id),
     chat bigint not null references chats(id),
     job bigint,
     machine text not null,
     started_at timestamptz not null,
     preset jsonb not null,
     preset_id text not null,
     model text not null,
     handed boolean not null default false,
     boot text,
     pid integer,
     session text,
     stored integer not null default 0,
     events jsonb not null default '[]',
     complete boolean not null default false,
     ended text,
     broke text,
     stopped boolean not null default false,
     shown text,
     looked_at timestamptz,
     decided text,
     question bigint,
     question_asked boolean not null default false,
     send_after timestamptz,
     folder text)`,
  // Every engine launch, including lookups and jobs without an event record, survives a Hub restart (CT17).
  // The marker is saved before spawn; pid is the process-group leader. Delete only after group and marker cleanup.
  `create table if not exists engine_processes (
     marker text primary key,
     machine text not null,
     boot text not null,
     owner_pid integer not null,
     pid integer,
     job bigint,
     record bigint)`,
  // A carry-on holds its original (CT08 CT03) and how many times in a row it carried on by itself (CT05). A turn whose
  // message its engine never received says in its record when the message goes again, `send_after` (CT02).
  `alter table messages add column if not exists carry_of bigint`,
  `alter table messages add column if not exists carried integer not null default 0`,
  // The message whose turn read this one while it ran, so that turn's answer is this one's too (MS34).
  `alter table messages add column if not exists went_with bigint`,
  // Each machine's Send again after, in seconds (CT02), and the mark of a machine retired as gone (CT23).
  `alter table in_touch add column if not exists send_again_after integer not null default 30`,
  `alter table in_touch add column if not exists retired_gone_at timestamptz`,
  `alter table in_touch add column if not exists gone_told boolean not null default false`,
  // ---- Logins and usage (page 208) ----
  // Who a turn's provider is: a plan's engine or a key, by its name, so the Status page counts each provider's turns (LG17 LG20).
  `alter table turns add column if not exists provider text`,
  // A message whose turn a refused login, a used-up plan, no credit or a failing provider held: it waits, and is taken
  // again once its cause is gone (MS25 LG28 LG40).
  `alter table messages add column if not exists held text`,
  // The fallback setup a chat runs on while its plan is used up, by preset ID, so it goes back by itself (EN32).
  `alter table chats add column if not exists fallback text`,
  // How a login, or a key, fares on each machine, from real replies only (LG08 LG09 LG28 LG40): works, broken, missing,
  // credit, failing or unverified; a key's row has no machine.
  `create table if not exists logins (
     provider text not null,
     login text not null,
     machine text not null,
     state text not null,
     why text,
     since timestamptz,
     checked_at timestamptz,
     retry_at timestamptz,
     failures integer not null default 0,
     worked boolean not null default false,
     primary key (provider, login, machine))`,
  // A plan's windows as its engine last reported them, in percent used (LG14 LG17 LG27).
  `create table if not exists windows (
     engine text not null,
     login text not null,
     name text not null,
     used double precision,
     resets_at timestamptz,
     read_at timestamptz not null,
     primary key (engine, login, name))`,
  // The people told of a cause, each once, so a cause is one line per person and its end reaches exactly them (X35 LG11 LG13).
  `create table if not exists told (
     cause text not null,
     person integer not null,
     at timestamptz not null,
     primary key (cause, person))`,
  // A plan login asked on the Board, run on its machine (LG03 to LG07): its link and code while it waits for the sign-in.
  `create table if not exists plan_logins (
     id bigserial primary key,
     engine text not null,
     login text not null,
     machine text not null,
     state text not null default 'asked',
     link text,
     code text,
     why text,
     asked_at timestamptz not null,
     link_at timestamptz,
     ended_at timestamptz,
     cancel boolean not null default false,
     told boolean not null default false)`,
  `create unique index if not exists plan_logins_open on plan_logins (engine, login, machine) where state in ('asked', 'running', 'waiting')`,
  // Codex's running total of its session at a turn's end, kept apart from the turn's own tokens (LG19).
  `alter table turns add column if not exists run_input bigint`,
  `alter table turns add column if not exists run_output bigint`,
  `alter table turns add column if not exists run_cached bigint`,
  // A move to or from the fallback that completed and is not told yet: "on" or "off" (EN32).
  `alter table chats add column if not exists fallback_said text`,
  // A window the engine reported it has none of, such as a plan with no 5-hour limit (LG18).
  `alter table windows add column if not exists absent boolean not null default false`,
  // The engine and login a job really runs on, a fallback's while it moves (LG27).
  `alter table jobs add column if not exists engine text`,
  // A person whose vault has not joined the shared zone yet, with why: their join is taken up again until it is done (SZ20).
  `alter table people add column if not exists zone_join text`,
  // When the person's join started, while it runs: a later try leaves a running join alone until its time limit (SZ20).
  `alter table people add column if not exists zone_joining timestamptz`,
  // A change of the zone's rules said yes to on the Board and not in every copy yet: written before the first copy, so
  // a restart or a copy that was busy carries it on, and each person is told once every copy has it (SZ07).
  `create table if not exists zone_rules_pending (one boolean primary key default true check (one), text text not null, language text not null, change text not null)`,
  `alter table jobs add column if not exists login text`,
  // The price a turn's cost used: per million input and output tokens, and the date it is in force from (LG19).
  `alter table turns add column if not exists price_input numeric`,
  `alter table turns add column if not exists price_output numeric`,
  `alter table turns add column if not exists price_from text`,
  `alter table turns add column if not exists run_cost numeric`,
  `alter table turns add column if not exists price_cached numeric`,
  // When its machine started a login: its life runs from then, so a press waits for a machine that is off (LG10).
  `alter table plan_logins add column if not exists started_at timestamptz`,
  // A chat's own Kept running switch: null follows the household default (SL01 SL03).
  `alter table chats add column if not exists kept boolean`,
  // A General's default is kept running (SL02), so a General an older Hub made with its switch on follows the default.
  // Only once, on a store from before chats could follow a preset: a switch set by a person since is the chat's own.
  `do $$ begin
     if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'chats' and column_name = 'preset_follows') then
       update chats set kept = null where general and kept;
     end if;
   end $$`,
  // Whether a chat follows its default preset, its person's else the household's, or runs one a person picked (EN37);
  // null only for a chat an older Hub made, which the next start decides from its settings.
  `alter table chats add column if not exists preset_follows boolean`,
  // The fingerprint of the instructions and skills a chat's conversation started with, and of the ones a fresh turn handed
  // its engine, which the chat takes on once that conversation is its own: the Board compares it with what the chat
  // would start with now (PL22).
  `alter table chats add column if not exists start_print text`,
  `alter table turn_records add column if not exists start_print text`,
  // The Hub's tools as a chat's conversation was told of them, a fingerprint by name (EN38).
  `alter table chats add column if not exists tools_known jsonb`,
  // What Vault Check found before a turn's engine started, by each finding's key: the turn's new problems are what it
  // finds at the turn's end and did not find then (X32).
  `alter table turn_records add column if not exists checked jsonb`,
  // Each person's skills folder as the main machine has it now, its files by their paths with their bytes and whether
  // they run, which every added machine writes in place of its own (PL25).
  `create table if not exists skill_folders (
     person bigint primary key,
     version text not null,
     files jsonb not null)`,
  // The folder each turn ran in, by its name in the work folder, kept after the folder itself is removed: the folder a
  // conversation was made in is its first turn's, where a kept-running session resumes it (SL07).
  `alter table turn_records add column if not exists ran_in text`,
  // The folder whose writes a turn has not ended yet: Vault Check after it, its receipts taken (X32).
  `alter table turn_records add column if not exists unsettled text`,
  `alter table turn_records add column if not exists after_check jsonb`,
  // Commits a before-check made of writes around Core while this turn of the vault still ran, for the turn that ends first (X32).
  `alter table turn_records add column if not exists held jsonb`,
  // Its engine's launch shown gone by a recovery that could not prove the group number its own: the turn is over without
  // that number, which another process may hold by now (CT17).
  `alter table turn_records add column if not exists engine_gone boolean not null default false`,
  // One person's login to one tool, kept by the Hub for every chat of theirs on every machine (LG29 LG31 LG34 LG41):
  // missing, broken, signed-in or works; the token the proxy reads on each call, and what renews it.
  `create table if not exists tool_logins (
     person bigint not null,
     tool text not null,
     state text not null,
     access text,
     refresh text,
     expires_at timestamptz,
     renewed_at timestamptz,
     renewing_at timestamptz,
     broken_since timestamptz,
     checked_at timestamptz,
     account text,
     client_id text,
     client_secret text,
     token_endpoint text,
     resource text,
     tools text,
     primary key (person, tool))`,
  // A tool sign-in on its way, waiting for the browser or exchanging its code (LG30 LG06 LG07): its link, and the PKCE
  // verifier and state only the Hub holds. A sign-in that ends, however, is deleted: nothing of it is kept.
  `create table if not exists tool_signins (
     id bigserial primary key,
     person bigint not null,
     tool text not null,
     state text not null default 'waiting',
     nonce text unique,
     verifier text,
     link text,
     redirect text,
     client_id text,
     client_secret text,
     token_endpoint text,
     userinfo_endpoint text,
     resource text,
     asked_at timestamptz not null)`,
  // A turn that asked for a tool whose login does not work, with the fresh link its answer carries (LG42); it goes with
  // its message, so a deleted chat keeps none (CH23).
  `create table if not exists tool_asks (
     message bigint not null references messages(id) on delete cascade,
     tool text not null,
     link text,
     primary key (message, tool))`,
  // The account a plan login is signed in to, where its engine's status names one (LG41).
  `alter table logins add column if not exists account text`,
  ...MACHINE_SCHEMA,
  ...WORKER_SCHEMA,
  ...SLOT_SCHEMA,
  ...SYNC_SCHEMA,
  ...BACKUP_SCHEMA,
  ...MESSAGE_SCHEMA,
  ...COUNCIL_SCHEMA,
  ...SECRET_SCHEMA,
  ...REPAIR_SCHEMA,
  ...PLUGIN_SCHEMA,
  ...VIEW_SCHEMA,
  ...HISTORY_SCHEMA,
];

/** The Hub's own tables, and the lines the views know, every plugin's among them. */
export const schema = (): string[] => [...SCHEMA, wordsStatement()];

/** Makes the Hub's tables, then each plugin's (PG07). A plugin whose tables cannot be made is left out, with nothing of it half made, and the Hub goes on. */
export async function makeTables(admin: SQL): Promise<void> {
  for (const statement of SCHEMA) await admin.unsafe(statement);
  for (const p of plugins()) {
    try {
      await admin.begin(async (tx) => {
        for (const statement of p.store?.schema ?? []) await tx.unsafe(statement);
        for (const part of ["tables", "chatTables", "never"] as const) for (const name of p.store?.[part] ?? [])
          await tx`insert into plugin_tables (name, plugin, part) values (${name}, ${p.id}, ${part}) on conflict (name) do update set plugin = excluded.plugin, part = excluded.part`;
      });
    } catch (e) { leaveOut(p.id, String((e as Error)?.message ?? e)); }
  }
  await admin.unsafe(wordsStatement());
}

export const tables = (): string[] => [...TABLES, ...pluginTables("tables"), ...pluginTables("chatTables"), ...pluginTables("never")];
const TABLES = ["warnings", "history", "checks", "machine_reports", "gaps", "turns", "chart_history_moves", "engine_versions",
  "people", "accounts", "bots", "discord_servers", "chats", "messages", "files", "posts", "strangers", "model_efforts", "models_seen", "cards", "questions", "in_touch",
  "chat_steps", "jobs", "requests", "tombstones", "turn_records", "engine_processes", "logins", "windows", "told", "plan_logins", "voices", "uploads", "tool_logins", "tool_signins", "tool_asks", ...MACHINE_TABLES, ...WORKER_TABLES, ...SLOT_TABLES, ...SYNC_TABLES, ...MESSAGE_TABLES, ...COUNCIL_TABLES, "zone_rules_pending", "skill_folders", "daily_runs", ...BACKUP_TABLES, ...SECRET_TABLES, ...REPAIR_TABLES, ...PLUGIN_TABLES, "hub_zone", "health_samples", "hub_words"];

/** A catalog line, kept as its key and slots so the Board shows it in the household's language. */
/** A slot may hold another line, as a history entry holds the warning it is about. */
export interface Said { key: LineKey; slots?: Record<string, string | number | Said> }

/** The kinds of warning a person may mark Seen, because code can never see their cause go (BD23 X06): a message the platform sent twice, a stranger (MS01 MS02), a council seat's conversation the Hub could not erase (CO32). */
export const SEEN_KINDS = new Set(["lost-message", "machine-gone", "message-twice", "stranger", "council-not-erased", "secrets-gone"]);

/** A line a warning is raised with: only one that names it by its title and state (BD21). */
export type WarningSaid = Said & { key: WarningLine };

export interface Finding {
  kind: string;
  /** What the warning is about, within its kind and machine; empty for a kind with one subject. */
  subject: string;
  what: WarningSaid;
  todo: Said;
  facts: Said[];
}

export interface Warning extends Finding {
  key: string;
  machine: string;
  /** The machine as the Board calls it (IH14). */
  name?: string;
  raisedAt: Date;
  /** The time of the last check on `machine` that still saw it. */
  checkedAt: Date;
}

/** A warning's key: scoped by machine, because every machine writes its findings into one store. */
export const warningKey = (machine: string, kind: string, subject: string) => subject ? `${machine}/${kind}:${subject}` : `${machine}/${kind}`;

export interface MachineHealth {
  runner: string | null;
  memoryUsedGb: number;
  memoryFreeGb: number;
  memoryTotalGb: number;
  chatsLoaded: number | null;
  load: number;
  diskUsedGb: number;
  diskFreeGb: number;
  diskTotalGb: number;
  temperature: number | null;
  /** Swap in use and the CPU's share in use, for Hub health (GF10); null where the machine does not say. */
  swapUsedGb?: number | null;
  cpuPercent?: number | null;
}

export interface HistoryEntry { at: Date; level: string; what: Said }

/** The advisory lock key that serializes the checks of one machine across every process (the CLI's and the Board's). */
export const checkLockKey = (machine: string) => `imprnt-hub-check:${machine}`;

/** An outage of the database that a check saw while it could not record: when it was first seen and what it was. */
export interface Outage { since: Date; what: Said }

/**
 * Records one check: the warnings it raised, the ones of the kinds it owns whose cause it saw gone (each written to
 * history), an outage earlier checks saw and could not record, its time, and the machine's health, in one transaction.
 * The caller holds the machine's check lock from before it observed until this commits (X06). It touches only the rows
 * of its own machine, and only warnings of the kinds in `owns`: another code's warning stays until that code or a Seen
 * removes it (X06 BD23).
 */
export async function recordCheck(sql: SQL, run: {
  machine: string; startedAt: Date; endedAt: Date; findings: Finding[]; owns: readonly string[]; health: MachineHealth;
  outage?: Outage | null;
  /** Warnings of the kinds it owns that the check could not look at this time, kept as they are. */
  keep?: string[];
  /** The engine observation claimed before probing; superseded engines cannot raise or clear warnings. */
  engineObservation?: string;
}): Promise<Finding[]> {
  return await sql.begin(async (tx) => {
    // Lock through warning publication, so a newer probe cannot claim between this guard and the write.
    const engines = run.engineObservation === undefined ? [] : await tx`select engine, observation from engine_programs where machine = ${run.machine} for update` as { engine: string; observation: string | null }[];
    const stale = new Set(engines.filter(e => e.observation !== run.engineObservation).map(e => e.engine));
    const kinds = ["engine-missing", "engine-old", "engine-unread"];
    const findings = run.findings.filter(f => !kinds.includes(f.kind) || !stale.has(f.subject));
    const keep = [...(run.keep ?? []), ...[...stale].flatMap(e => kinds.map(k => warningKey(run.machine, k, e)))];
    const { outage } = run;
    if (outage) {
      await tx`insert into history (at, level, what) values (${outage.since}, 'warning', ${{ key: "historyRaised", slots: { what: outage.what } }})`;
      await tx`insert into history (at, level, what) values (${run.endedAt}, 'info', ${{ key: "historyGone", slots: { what: outage.what } }})`;
    }
    const found = new Set([...findings.map((f) => warningKey(run.machine, f.kind, f.subject)), ...keep]);
    const gone = await tx`delete from warnings where machine = ${run.machine} and kind in ${tx(run.owns as string[])}
                            and not (key in ${tx([...found, ""])}) returning what` as { what: Said }[];
    for (const row of gone) await tx`insert into history (at, level, what) values (${run.endedAt}, 'info', ${{ key: "historyGone", slots: { what: row.what } }})`;
    for (const f of findings) await upsertWarning(tx, run.machine, f, run.endedAt);
    await tx`insert into history (at, level, what) values (${run.endedAt}, 'debug', ${{ key: "historyCheckRan", slots: { count: findings.length } }})`;
    await tx`insert into checks (machine, started_at, ended_at, warnings) values (${run.machine}, ${run.startedAt}, ${run.endedAt}, ${findings.length})`;
    await tx`insert into machine_reports (machine, at, health) values (${run.machine}, ${run.endedAt}, ${run.health})
             on conflict (machine) do update set at = excluded.at, health = excluded.health`;
    // Each reading kept as a sample too, which Hub health charts over time, for the Keep chart history for (GF06 GF10 GF18).
    await tx`insert into health_samples (machine, at, health) values (${run.machine}, ${run.endedAt}, ${run.health}) on conflict do nothing`;
    return findings;
  });
}

/** One warning as code sees it now: raised when new, written to history then, and its words kept to the current fact. */
async function upsertWarning(tx: SQL, machine: string, f: Finding, at: Date): Promise<void> {
  const [row] = await tx`insert into warnings (key, machine, kind, what, todo, facts, raised_at, checked_at)
           values (${warningKey(machine, f.kind, f.subject)}, ${machine}, ${f.kind}, ${f.what}, ${f.todo}, ${f.facts}, ${at}, ${at})
           on conflict (key) do update set what = excluded.what, todo = excluded.todo, facts = excluded.facts, checked_at = excluded.checked_at
           returning (xmax = 0) as raised` as { raised: boolean }[];
  if (row?.raised) await tx`insert into history (at, level, what) values (${at}, 'warning', ${{ key: "historyRaised", slots: { what: f.what } }})`;
}

/** Raises one warning outside a check, as later code that sees a cause does (a lost message, a gone machine). */
export async function raiseWarning(sql: SQL, machine: string, f: Finding, at: Date): Promise<boolean> {
  return await sql.begin((tx) => raiseIn(tx, machine, f, at));
}

/** The same inside a transaction the caller holds; true when the warning is new. */
export async function raiseIn(tx: SQL, machine: string, f: Finding, at: Date): Promise<boolean> {
  const key = warningKey(machine, f.kind, f.subject);
  const made = await tx`insert into warnings (key, machine, kind, what, todo, facts, raised_at, checked_at)
           values (${key}, ${machine}, ${f.kind}, ${f.what}, ${f.todo}, ${f.facts}, ${at}, ${at}) on conflict (key) do nothing returning key`;
  if (made.length) await tx`insert into history (at, level, what) values (${at}, 'warning', ${{ key: "historyRaised", slots: { what: f.what } }})`;
  return made.length > 0;
}

/**
 * Brings the warnings of the kinds `owns` on one machine to what code sees now: a new one is raised, one whose cause is
 * gone is removed and written to history (X06). For causes the chats see every second, such as a late message (MS07).
 * With `subject`, only that subject's warnings are brought, for causes seen one subject at a time, such as one vault
 * copy (SY08).
 */
export async function settleWarnings(sql: SQL, machine: string, owns: string[], findings: Finding[], at: Date, subject?: string, keep: string[] = []): Promise<void> {
  // Inside a caller's transaction, as a savepoint of it, so a state and its warning change together.
  const atomically = (fn: (tx: SQL) => Promise<void>) => ("savepoint" in sql ? (sql as unknown as TransactionSQL).savepoint(fn) : sql.begin(fn));
  await atomically(async (tx) => {
    const keys = [...findings.map((f) => warningKey(machine, f.kind, f.subject)), ...keep];
    const scope = subject === undefined ? null : owns.map((k) => warningKey(machine, k, subject));
    const gone = await tx`delete from warnings where machine = ${machine} and kind in ${tx(owns)} and not (key in ${tx([...keys, ""])})
                          and (${scope === null} or key in ${tx([...(scope ?? []), ""])}) returning what` as { what: Said }[];
    for (const row of gone) await tx`insert into history (at, level, what) values (${at}, 'info', ${{ key: "historyGone", slots: { what: row.what } }})`;
    for (const f of findings) await upsertWarning(tx, machine, f, at);
  });
}

/** Seen on a warning: only a kind whose cause code can never see go is removed this way (BD23). */
export async function markSeen(sql: SQL, key: string, at: Date): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const rows = await tx`select kind, what from warnings where key = ${key}` as { kind: string; what: Said }[];
    const row = rows[0];
    if (!row || !SEEN_KINDS.has(row.kind)) return false;
    await tx`delete from warnings where key = ${key}`;
    await tx`insert into history (at, level, what) values (${at}, 'info', ${{ key: "historySeen", slots: { what: row.what } }})`;
    return true;
  });
}

/** The warnings, oldest first, but a stranger's alarm first of all: it is the Board's top warning (MS02). */
export async function warnings(sql: SQL): Promise<Warning[]> {
  const rows = await sql`select w.*, m.name from warnings w left join machines m on m.machine = w.machine order by (w.kind = 'stranger') desc, w.raised_at, w.key` as any[];
  return rows.map((r) => ({
    key: r.key, machine: r.machine, ...(r.name ? { name: r.name } : {}), kind: r.kind, subject: "", what: r.what, todo: r.todo, facts: r.facts,
    raisedAt: new Date(r.raised_at), checkedAt: new Date(r.checked_at),
  }));
}

export const HISTORY_DAYS = 90;
export const HISTORY_PAGE = 50;

/** X25: expire Board history independently of the warnings that still need action. */
export async function pruneHistory(sql: SQL, now: Date): Promise<void> {
  await sql`delete from history where at < ${new Date(now.getTime() - HISTORY_DAYS * 86_400_000)}`;
}

/** Newest first, using a stable time/id cursor so concurrent inserts do not shift the next page. */
export async function history(sql: SQL, now = new Date(), before: { at: string; id: number } | null = null, level = "debug"): Promise<(HistoryEntry & { id: number; stamp: string })[]> {
  const levels = ["debug", "info", "warning", "error"].slice(Math.max(0, ["debug", "info", "warning", "error"].indexOf(level)));
  const rows = await sql`select id, at, at::text as stamp, level, what from history
    where at >= ${new Date(now.getTime() - HISTORY_DAYS * 86_400_000)}
      and level = any(${sql.array(levels, "text")})
      and (at, id) < (${before?.at ?? new Date("9999-12-31T23:59:59Z")}, ${before?.id ?? Number.MAX_SAFE_INTEGER})
    order by at desc, id desc limit ${HISTORY_PAGE + 1}` as any[];
  return rows.map(r => ({ id: Number(r.id), at: new Date(r.at), stamp: r.stamp, level: r.level, what: r.what }));
}

/** When the last check on a machine ended, or null when none has. */
export async function lastCheck(sql: SQL, machine: string): Promise<Date | null> {
  const rows = await sql`select ended_at from checks where machine = ${machine} order by id desc limit 1` as any[];
  return rows[0] ? new Date(rows[0].ended_at) : null;
}

export async function machineReports(sql: SQL): Promise<{ machine: string; name: string; at: Date; health: MachineHealth }[]> {
  const rows = await sql`select r.machine, coalesce(m.name, r.machine) as name, r.at, r.health from machine_reports r left join machines m on m.machine = r.machine order by r.machine` as any[];
  return rows.map((r) => ({ machine: r.machine, name: r.name, at: new Date(r.at), health: r.health }));
}

/** Adds one to the gap count of each gap line shown (X03). */
export async function addGaps(sql: SQL, keys: string[]): Promise<void> {
  for (const key of keys) await sql`insert into gaps (key, shown) values (${key}, 1) on conflict (key) do update set shown = gaps.shown + 1`;
}

export async function gapCount(sql: SQL): Promise<number> {
  const rows = await sql`select coalesce(sum(shown), 0)::int as n from gaps` as any[];
  return rows[0]?.n ?? 0;
}
