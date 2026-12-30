// The fixed views Grafana reads (GF20): the household's data in shapes that stay the same across Hub versions, so a
// dashboard somebody changed keeps working after an update. A later version may add a column at a view's end; it
// never changes or drops one, which `create or replace view` refuses anyway. Names, never ids (GF07); every time
// counted from when the person sent the message, as the platform gives it (GF11); a day starts at midnight in the
// household's time zone, which the main machine keeps in `hub_zone` (GF06); the numbers of history that moved to the
// backups stay for the Keep chart history for setting (GF18). Every view is made at each install and restore with the schema.

import { CATALOG } from "../text/catalog.ts";

/** A chat by its name; a Discord General with its person, since every one is called General (GF07 CH58). `c` is the chat, `o` its person. */
const CHAT_NAME = "case when c.general and c.platform = 'discord' and c.name_key = 'general' then c.name || ' · ' || o.name else c.name end";
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** A turn's measure, zero for a turn whose engine never started: nothing ran, so nothing was used. */
const ZERO = (measure: string) => `case when t.ended = 'not-started' then coalesce(${measure}, 0) else ${measure} end`;

/** Fills the views' words from the catalog as it is now. */
export const wordsStatement = (): string => `insert into hub_words (key, line) values ${Object.entries(CATALOG.en).map(([k, v]) => `(${quote(k)}, ${quote(v)})`).join(", ")}
   on conflict (key) do update set line = excluded.line`;

export const VIEW_SCHEMA = [
  // GF18: one immutable boundary per chat and successful history copy. The first boundary after a turn with no
  // message of its own starts its chart retention. Recording it must not rewrite a chat's entire numeric ledger.
  `create table if not exists chart_history_moves (
     chat bigint not null references chats(id) on delete cascade,
     moved_at timestamptz not null,
     primary key (chat, moved_at))`,
  // The household's time zone and the chart history in years, one row the main machine keeps to its settings.
  `create table if not exists hub_zone (
     one boolean primary key default true check (one),
     zone text not null,
     chart_years integer not null)`,
  `insert into hub_zone (zone, chart_years) values ('UTC', 2) on conflict (one) do nothing`,
  // Each machine's health reading at each check, kept for the Keep chart history for (GF06 GF10 GF18).
  `create table if not exists health_samples (
     machine text not null,
     at timestamptz not null,
     health jsonb not null,
     primary key (machine, at))`,
  // Sample in the same statement that records the reading, whichever machine/check writes it. Old samples had no
  // count: leave them unknown rather than inventing a historical count from today's jobs (GF10 GF06).
  `alter table health_samples add column if not exists agents integer`,
  `create or replace function sample_health_agents() returns trigger language plpgsql as $$
   begin
     select count(distinct j.pid)::integer into new.agents from jobs j
       where j.machine = new.machine and j.stopped_at is null and j.pid is not null and j.engine is not null;
     return new;
   end $$`,
  `create or replace trigger health_agents before insert on health_samples
   for each row execute function sample_health_agents()`,
  // The catalog's lines, so a view can show a stored line (a warning, a history entry) in words, its slots filled as
  // `said` fills them, and its own log lines come from the catalog too (X18 GF07). Filled at each install, once every plugin's lines are known.
  `create table if not exists hub_words (key text primary key, line text not null)`,
  `create or replace function hub_said(s jsonb) returns text language plpgsql stable as $$
   declare said text; slot record;
   begin
     if s is null or jsonb_typeof(s) <> 'object' or s->>'key' is null then return null; end if;
     said := coalesce((select w.line from hub_words w where w.key = s->>'key'), s->>'key');
     for slot in select key, value from jsonb_each(case when jsonb_typeof(s->'slots') = 'object' then s->'slots' else '{}'::jsonb end) loop
       said := replace(said, '{' || slot.key || '}', coalesce(case jsonb_typeof(slot.value) when 'object' then hub_said(slot.value)
         when 'string' then slot.value #>> '{}' else slot.value::text end, ''));
     end loop;
     return said;
   end $$`,
  // A preset by its name, as the Board names it: its description, else its engine and model (EN23). Turns keep only
  // the preset's fingerprint; the turn records keep the preset itself.
  `create index if not exists turn_records_preset on turn_records (preset_id)`,
  `create or replace function hub_preset(fingerprint text) returns text language sql stable as $$
   select coalesce(r.preset->>'description', (r.preset->>'engine') || ' · ' || (r.preset->>'model'))
   from turn_records r where r.preset_id = $1 order by r.id desc limit 1 $$`,
  // A vault or shared-zone copy by its person's name, never the person's number (GF07 GF35).
  `create or replace function hub_copy(copy text) returns text language sql stable as $$
   select case when $1 ~ '^[a-z]+:[0-9]+$'
     then split_part($1, ':', 1) || ' · ' || coalesce((select p.name from people p where p.id = split_part($1, ':', 2)::int), split_part($1, ':', 2))
     else $1 end $$`,
  // The day as a dashboard reads it: the household's time zone and today there, through a fixed view (GF06 GF20).
  `create or replace view hub_v1_zone as
   select z.zone, (now() at time zone z.zone)::date as today, z.chart_years from hub_zone z`,
  // Each person's message with its stamps and the waits worked out from them: to the Hub, to the ack, to the start of
  // the turn and to the delivered answer, each from the time the person sent it (GF11 MS06). Its numbers stay for the
  // Keep chart history for after its text moved to the backups, the one boundary every chart fact keeps (GF18). A message not
  // answered waits until now, so it counts as slow, never as missing (GF11). Its machine is where its turn ran.
  `create or replace view hub_v1_answers as
   select ${CHAT_NAME} as chat,
          p.name as person, coalesce(ma.name, tr.machine, c.machine) as machine,
          coalesce(m.sent_at, m.received_at) as sent_at, m.received_at, m.acked_at, m.started_at, m.delivered_at,
          (coalesce(m.sent_at, m.received_at) at time zone z.zone)::date as day,
          extract(epoch from (m.received_at - coalesce(m.sent_at, m.received_at)))::double precision as to_hub_s,
          extract(epoch from (m.acked_at - coalesce(m.sent_at, m.received_at)))::double precision as to_ack_s,
          extract(epoch from (m.started_at - coalesce(m.sent_at, m.received_at)))::double precision as to_start_s,
          extract(epoch from (m.delivered_at - coalesce(m.sent_at, m.received_at)))::double precision as to_delivered_s,
          '/messages/' || m.id as board_path,
          m.moved_at, m.answered_at, m.outcome, c.platform, o.name as owner,
          extract(epoch from (coalesce(m.delivered_at, now()) - coalesce(m.sent_at, m.received_at)))::double precision as waited_s,
          hub_said(jsonb_build_object('key', case when m.delivered_at is not null then 'gfStatusDelivered' when m.outcome is not null then 'gfStatusNotAnswered' else 'gfStatusWaiting' end)) as status,
          extract(epoch from (m.answered_at - m.started_at))::double precision as work_s,
          extract(epoch from (m.delivered_at - m.answered_at))::double precision as delivery_s
   from messages m join chats c on c.id = m.chat left join people p on p.id = m.person left join people o on o.id = c.person
        left join lateral (select r.machine from turn_records r where r.message = m.id order by r.id desc limit 1) tr on true
        left join machines ma on ma.machine = coalesce(tr.machine, c.machine) cross join hub_zone z
   where m.kind = 'person' and (m.moved_at is null or m.moved_at > now() - make_interval(years => z.chart_years))`,
  // Each engine turn with its tokens and what it cost, by chat, person, machine and day (GF06 GF08), kept for the
  // same Keep chart history for after the history it belongs to moved (GF18): a message's turn from that message's own move,
  // so a chat's still-live messages keep their numbers; a turn with no message from its chat's first move after it.
  // Its person is who sent the message it answers, as in hub_v1_answers, else the chat's own person; its machine is
  // where it ran. A cost on a plan is at API prices (LG19): `pays` tells a plan from a key. A turn whose engine never
  // started used nothing, a measured zero, though its engine reported no tokens; any other turn with no cost is
  // unpriced, "no price recorded", and a sum over it is unknown, never a smaller number (LG19 X19).
  `create or replace view hub_v1_turns as
   select coalesce(${CHAT_NAME}, '') as chat,
          coalesce(s.name, o.name, '') as person, t.engine, t.model,
          (t.at at time zone z.zone)::date as day, t.at,
          ${ZERO("t.input_tokens")} as input_tokens, ${ZERO("t.output_tokens")} as output_tokens, ${ZERO("t.cached_tokens")} as cached_tokens,
          ${ZERO("t.cost")}::double precision as cost, t.ended, coalesce(ma.name, tr.machine, w.machine, mc.name, c.machine, '') as machine,
          t.provider, t.pays, coalesce(hub_preset(t.preset_id), t.engine || ' · ' || t.model) as preset,
          coalesce(t.reported_model, t.model) as reported_model, w.name as worker, t.message is null as background,
          ${ZERO("t.cost")} is null as unpriced,
          coalesce(o.name, '') as owner, c.platform, t.engine_version
   from turns t left join chats c on c.id = t.chat left join people o on o.id = c.person
        left join messages m on m.id = t.message left join people s on s.id = m.person left join workers w on w.id = t.worker
        left join lateral (select r.machine from turn_records r where r.message = t.message order by r.id desc limit 1) tr on true
        left join machines ma on ma.machine = coalesce(tr.machine, w.machine) left join machines mc on mc.machine = c.machine
        cross join hub_zone z
   where not exists (select 1 from messages m where m.id = t.message and m.moved_at <= now() - make_interval(years => z.chart_years))
     and (t.message is not null or not exists (select 1 from chart_history_moves h where h.chat = t.chat
       and h.moved_at > t.at and h.moved_at <= now() - make_interval(years => z.chart_years)))`,
  // Each machine's health readings over time, with the agents counted at that reading. The insertion above uses the
  // same process-holder predicate as slots/memory.ts, each PID once for a kept session and its turn (GF10).
  `create or replace view hub_v1_machine_health as
   select coalesce(ma.name, r.machine) as machine, r.at,
          (r.health->>'memoryUsedGb')::double precision as memory_used_gb, (r.health->>'memoryFreeGb')::double precision as memory_free_gb,
          (r.health->>'memoryTotalGb')::double precision as memory_total_gb, (r.health->>'swapUsedGb')::double precision as swap_used_gb,
          (r.health->>'load')::double precision as load, (r.health->>'cpuPercent')::double precision as cpu_percent,
          (r.health->>'temperature')::double precision as temperature, (r.health->>'diskFreeGb')::double precision as disk_free_gb,
          r.agents, (r.health->>'diskUsedGb')::double precision as disk_used_gb, (r.health->>'diskTotalGb')::double precision as disk_total_gb,
          (r.health->>'chatsLoaded')::double precision as chats_loaded
   from health_samples r left join machines ma on ma.machine = r.machine`,
  // The household's people and chats, for the drop-downs and the setup each chat has now (GF07 GF08 GF30).
  `create or replace view hub_v1_people as select p.name as person, p.added_at, p.ack_limit, p.start_limit from people p`,
  `create or replace view hub_v1_chats as
   select ${CHAT_NAME} as chat, o.name as person, c.platform, coalesce(ma.name, c.machine) as machine,
          coalesce(hub_preset(c.preset), c.engine || ' · ' || c.model) as preset, c.engine, c.model, c.effort, c.state,
          c.added_at, c.last_message_at, c.compacted_at, c.compact_failed_at, c.size, c.paused, c.gone_at
   from chats c left join people o on o.id = c.person left join machines ma on ma.machine = c.machine`,
  // What each turn record saw: the context it filled, its tool calls by name, never their inputs, and whether a plan
  // window refused it (GF28 GF29 GF38).
  `create or replace view hub_v1_context as
   select r.started_at as at, ${CHAT_NAME} as chat, coalesce(p.name, o.name) as person, coalesce(ma.name, r.machine) as machine,
          coalesce(r.preset->>'description', (r.preset->>'engine') || ' · ' || (r.preset->>'model')) as preset, r.preset->>'engine' as engine,
          r.decided as ended, e.context, e.tool_calls, e.rejected
   from turn_records r join chats c on c.id = r.chat left join people o on o.id = c.person left join messages m on m.id = r.message
        left join people p on p.id = m.person left join machines ma on ma.machine = r.machine
        cross join lateral (select max((x->>'context')::bigint) filter (where x->>'kind' = 'tokens') as context,
          (count(*) filter (where x->>'kind' = 'tool'))::integer as tool_calls,
          coalesce(bool_or((x->'window'->>'rejected')::boolean) filter (where x->>'kind' = 'window'), false) as rejected
          from jsonb_array_elements(case when jsonb_typeof(r.events) = 'array' then r.events else '[]'::jsonb end) x) e`,
  `create or replace view hub_v1_tools as
   select r.started_at as at, ${CHAT_NAME} as chat, coalesce(p.name, o.name) as person, r.preset->>'engine' as engine,
          x->>'name' as tool, count(*)::integer as calls
   from turn_records r join chats c on c.id = r.chat left join people o on o.id = c.person left join messages m on m.id = r.message
        left join people p on p.id = m.person
        cross join lateral jsonb_array_elements(case when jsonb_typeof(r.events) = 'array' then r.events else '[]'::jsonb end) x
   where x->>'kind' = 'tool'
   group by r.id, 1, 2, 3, 4, 5`,
  // Each machine's memory every minute: each chat's agent, the rest of the machine and its total (GF10 GF34).
  `create or replace view hub_v1_memory as
   select coalesce(ma.name, s.machine) as machine, s.at, s.kind, ${CHAT_NAME} as chat, o.name as person, s.engine,
          s.bytes / 1e9::double precision as gb
   from memory_samples s left join chats c on c.id = s.chat left join people o on o.id = c.person left join machines ma on ma.machine = s.machine`,
  // Every job the Hub ran, with how long it took (GF29 GF32 GF34).
  `create or replace view hub_v1_jobs as
   select j.kind, j.label, ${CHAT_NAME} as chat, o.name as person, coalesce(ma.name, j.machine) as machine, j.engine,
          j.started_at, j.stopped_at, extract(epoch from (coalesce(j.stopped_at, now()) - j.started_at))::double precision as seconds,
          j.slot, j.held_by, w.name as worker, j.stop_by
   from jobs j left join chats c on c.id = j.chat left join people o on o.id = c.person left join machines ma on ma.machine = j.machine
        left join workers w on w.id = j.worker`,
  // Each post to a chat's platform, with how long it took to arrive and its tries (GF36).
  `create or replace view hub_v1_posts as
   select ${CHAT_NAME} as chat, o.name as person, c.platform, p.kind, p.own_answer, p.stored_at, p.delivered_at,
          extract(epoch from (p.delivered_at - p.stored_at))::double precision as delivery_s, p.tries, p.cause, p.unsure, p.next_try_at
   from posts p join chats c on c.id = p.chat left join people o on o.id = c.person`,
  // Each question the Hub asked, and when and by whom it was decided (GF37).
  `create or replace view hub_v1_questions as
   select ${CHAT_NAME} as chat, coalesce(pa.name, o.name) as person, q.kind, q.state, q.asked_at, q.decided_at, q.done_at, q.expires_at,
          extract(epoch from (coalesce(q.decided_at, now()) - q.asked_at))::double precision as wait_s, pb.name as decided_by, q.answer
   from questions q left join chats c on c.id = q.chat left join people o on o.id = c.person left join people pa on pa.id = q.person
        left join people pb on pb.id = q.by_person
   -- Receipts can offer Undo. A look button or a progress message asks for no decision.
   where q.state <> 'open' or (q.kind not in ('zone-undo', 'sync-merge', 'compacted')
     and q.buttons @? '$[*] ? (@.role == "approve" || @.role == "choice")')`,
  // Each request a person made in a chat, a setup change, a compact or a harvest, and what it changed (GF29 GF30).
  `create or replace view hub_v1_requests as
   select ${CHAT_NAME} as chat, coalesce(p.name, o.name) as person, r.kind, r.state, r.step, r.asked_at, r.done_at,
          extract(epoch from (r.done_at - r.asked_at))::double precision as seconds,
          (select string_agg(k, ', ' order by k) from jsonb_object_keys(case when jsonb_typeof(r.args) = 'object' then r.args else '{}'::jsonb end) k) as changed,
          hub_preset(r.args->>'preset') as preset
   from requests r left join chats c on c.id = r.chat left join people o on o.id = c.person left join people p on p.id = r.person`,
  // The Hub's history in words: each warning raised and gone, each repair that worked, each check (GF31 GF32).
  `create or replace view hub_v1_history as
   select h.at, h.level, h.what->>'key' as event, hub_said(h.what) as line, hub_said(h.what->'slots'->'what') as warning
   from history h`,
  `create or replace view hub_v1_warnings as
   select coalesce(ma.name, w.machine) as machine, w.kind, hub_said(w.what) as warning, hub_said(w.todo) as todo, w.raised_at, w.checked_at,
          extract(epoch from (now() - w.raised_at))::double precision as age_s
   from warnings w left join machines ma on ma.machine = w.machine`,
  `create or replace view hub_v1_checks as
   select coalesce(ma.name, k.machine) as machine, k.started_at, k.ended_at,
          extract(epoch from (k.ended_at - k.started_at))::double precision as seconds, k.warnings
   from checks k left join machines ma on ma.machine = k.machine`,
  // Self-repair: each part repaired per day, and each repair still waiting for its next try (GF32).
  `create or replace view hub_v1_repairs as
   select (r.day::timestamp at time zone z.zone) as at, r.day, coalesce(ma.name, r.machine) as machine, r.kind,
          coalesce(r.part_name, r.part) as part, r.repair, r.n as repairs
   from repair_days r left join machines ma on ma.machine = r.machine cross join hub_zone z`,
  `create or replace view hub_v1_repairs_waiting as
   select coalesce(ma.name, r.machine) as machine, r.kind, r.part, r.next_at, coalesce(cardinality(r.tries), 0) as tries,
          r.last_error, hub_said(r.cause) as cause
   from repairs r left join machines ma on ma.machine = r.machine`,
  // Vault sync: each run of each copy, and each copy's state now (GF35).
  `create or replace view hub_v1_sync as
   select coalesce(ma.name, s.machine) as machine, hub_copy(s.copy) as copy, s.started_at, s.done_at,
          extract(epoch from (s.done_at - s.started_at))::double precision as seconds,
          (s.result->>'sent')::integer as sent, (s.result->>'taken')::integer as taken,
          case when jsonb_typeof(s.result->'failed') = 'array' then jsonb_array_length(s.result->'failed') else 0 end as failed,
          (s.result->>'unsynced')::integer as unsynced
   from sync_requests s left join machines ma on ma.machine = s.machine`,
  `create or replace view hub_v1_sync_copies as
   select coalesce(ma.name, s.machine) as machine, hub_copy(s.copy) as copy, s.ok, s.failing_since, s.last_ok_at,
          coalesce(cardinality(s.clash), 0) as clashes
   from sync_copies s left join machines ma on ma.machine = s.machine`,
  // Backup: each copy made, each check of a copy and each run asked (GF35).
  `create or replace view hub_v1_backups as
   select d.name as destination, coalesce(ma.name, b.machine) as machine, b.kind, b.made_at, b.size / 1e9::double precision as size_gb,
          b.bad, b.removed_at
   from backup_copies b left join backup_destinations d on d.id = b.destination left join machines ma on ma.machine = b.machine`,
  `create or replace view hub_v1_backup_checks as
   select d.name as destination, k.at, k.ok from backup_checks k left join backup_destinations d on d.id = k.destination`,
  `create or replace view hub_v1_backup_runs as
   select coalesce(ma.name, r.machine) as machine, r.asked_at, r.started_at, r.done_at, r.ok, r.manual,
          extract(epoch from (r.done_at - r.started_at))::double precision as seconds
   from backup_requests r left join machines ma on ma.machine = r.machine`,
  // Workers and councils: each worker's wait, run and cost, each council's rounds and seats (GF33).
  `create or replace view hub_v1_workers as
   select ${CHAT_NAME} as chat, coalesce(p.name, o.name) as person, w.name as worker, coalesce(hub_preset(w.preset), w.model) as preset,
          w.model, w.effort, coalesce(ma.name, w.machine) as machine, w.state, w.asked_at, w.started_at, w.ended_at,
          extract(epoch from (w.started_at - w.asked_at))::double precision as wait_s,
          extract(epoch from (coalesce(w.ended_at, now()) - w.started_at))::double precision as run_s,
          (select sum(t.cost)::double precision from turns t where t.worker = w.id) as cost,
          k.label as council, coalesce(w.fell_back, false) as fell_back, coalesce(w.long_said, false) as long_said, coalesce(w.quiet_said, false) as quiet_said
   from workers w left join chats c on c.id = w.chat left join people o on o.id = c.person left join people p on p.id = w.asker
        left join machines ma on ma.machine = w.machine left join councils k on k.id = w.council`,
  `create or replace view hub_v1_councils as
   select ${CHAT_NAME} as chat, coalesce(p.name, o.name) as person, k.label, k.state, k.round as rounds, k.debate, k.started_at, k.done_at,
          extract(epoch from (coalesce(k.done_at, now()) - k.started_at))::double precision as seconds,
          (select count(*)::integer from workers w where w.council = k.id) as seats,
          (select sum(t.cost)::double precision from turns t join workers w on w.id = t.worker where w.council = k.id) as cost
   from councils k left join chats c on c.id = k.chat left join people o on o.id = c.person left join people p on p.id = k.asker`,
  `create or replace view hub_v1_council_answers as
   select k.label as council, w.name as seat, a.round, a.revision, a.at
   from council_answers a join councils k on k.id = a.council left join workers w on w.id = a.seat`,
  // Each file a person sent, and the transcription of a voice message (GF36).
  `create or replace view hub_v1_files as
   select ${CHAT_NAME} as chat, coalesce(p.name, o.name) as person, f.kind, f.came_at, f.saved_at, f.size / 1e6::double precision as size_mb,
          coalesce(f.too_big, false) as too_big, v.state as voice, v.transcribed_at,
          extract(epoch from (v.transcribed_at - f.came_at))::double precision as transcribe_s, v.tries as voice_tries, v.cause as voice_cause
   from files f left join messages m on m.id = f.message left join chats c on c.id = m.chat left join people o on o.id = c.person
        left join people p on p.id = m.person left join voices v on v.file = f.id`,
  // Plan windows as last read, the machines, their engines and the settings' versions, as they are now (GF28 GF10 GF30).
  `create or replace view hub_v1_windows as
   select w.engine, w.name as plan_window, w.used, w.resets_at, w.read_at, w.absent from windows w`,
  `create or replace view hub_v1_machines as
   select coalesce(ma.name, ma.machine) as machine, ma.kind, ma.state, ma.version, ma.joined_at, ma.retired_at, i.at as last_seen
   from machines ma left join in_touch i on i.machine = ma.machine`,
  `create or replace view hub_v1_engines as
   select coalesce(ma.name, e.machine) as machine, e.engine, e.version, e.problem, e.installing
   from engine_programs e left join machines ma on ma.machine = e.machine`,
  `create or replace view hub_v1_settings as select s.version, s.at from settings_versions s`,
  // Marks every chart over time can show: setup changes, settings versions, warnings raised and Hub updates (GF24).
  // Grafana reads an annotation's time, text and tags by those names.
  `create or replace view hub_v1_annotations as
   select r.done_at as time, hub_said(jsonb_build_object('key', 'gfNoteChange', 'slots', jsonb_build_object('chat', ${CHAT_NAME}, 'changed', coalesce((select string_agg(k, ', ' order by k) from jsonb_object_keys(case when jsonb_typeof(r.args) = 'object' then r.args else '{}'::jsonb end) k), '')))) as text,
          array[hub_said('{"key": "gfTagSetup"}')] as tags, 'setup' as kind, ${CHAT_NAME} as chat, o.name as person
   from requests r left join chats c on c.id = r.chat left join people o on o.id = c.person
   where r.kind = 'change' and r.state = 'done' and r.done_at is not null
   union all
   select s.at, hub_said(jsonb_build_object('key', 'gfNoteSettings', 'slots', jsonb_build_object('version', s.version))),
          array[hub_said('{"key": "gfTagSettings"}')], 'settings', null, null
   from settings_versions s
   union all
   select h.at, hub_said(h.what->'slots'->'what'), array[hub_said('{"key": "gfTagWarning"}')], 'warning', null, null
   from history h where h.what->>'key' = 'historyRaised'
   union all
   select u.ended_at, hub_said(jsonb_build_object('key', 'gfNoteUpdate', 'slots', jsonb_build_object('before', coalesce(u.before_version, ''), 'version', coalesce(u.version, u.target_version, '')))),
          array[hub_said('{"key": "gfTagUpdate"}')], 'update', null, null
   from updates u where u.ended_at is not null`,
  // Each chat's log, one line per thing that happened in it, in the catalog's words: a person's message by its length,
  // never its text; a turn's tool calls by name, never their inputs (GF38). Hub-wide history has no chat.
  `create or replace view hub_v1_chat_log as
   with live as (
     select m.*, z.chart_years from messages m cross join hub_zone z
     where m.moved_at is null or m.moved_at > now() - make_interval(years => z.chart_years)
   )
   select coalesce(m.sent_at, m.received_at) as at, 'info' as level, 'message' as source, ${CHAT_NAME} as chat, p.name as person, c.platform,
          hub_said(jsonb_build_object('key', 'gfLogWrote', 'slots', jsonb_build_object('person', coalesce(p.name, ''), 'size', coalesce(length(m.text), 0)))) as line
   from live m join chats c on c.id = m.chat left join people o on o.id = c.person left join people p on p.id = m.person where m.kind = 'person'
   union all
   select coalesce(m.delivered_at, m.answered_at, m.started_at, m.received_at), case when m.delivered_at is null then 'error' else 'info' end, 'answer', ${CHAT_NAME}, p.name, c.platform,
          case when m.delivered_at is not null then hub_said(jsonb_build_object('key', 'gfLogAnswered', 'slots', jsonb_build_object('seconds', round(extract(epoch from (m.delivered_at - coalesce(m.sent_at, m.received_at)))))))
               else hub_said(jsonb_build_object('key', 'gfLogNotAnswered', 'slots', jsonb_build_object('outcome', m.outcome))) end
   from live m join chats c on c.id = m.chat left join people o on o.id = c.person left join people p on p.id = m.person
   where m.kind = 'person' and (m.delivered_at is not null or m.outcome is not null)
   union all
   select t.at, case when t.ended = 'answered' then 'info' else 'warning' end, 'turn', ${CHAT_NAME}, coalesce(s.name, o.name), c.platform,
          hub_said(jsonb_build_object('key', 'gfLogTurn', 'slots', jsonb_build_object('preset', coalesce(hub_preset(t.preset_id), t.engine || ' · ' || t.model),
            'ended', t.ended, 'input', coalesce(t.input_tokens, 0), 'output', coalesce(t.output_tokens, 0), 'cached', coalesce(t.cached_tokens, 0),
            'cost', coalesce(round(t.cost, 4)::text, hub_said('{"key": "gfLogNoPrice"}')))))
   from turns t join chats c on c.id = t.chat left join people o on o.id = c.person left join messages m on m.id = t.message left join people s on s.id = m.person
   where t.message is null or exists (select 1 from live l where l.id = t.message)
   union all
   select r.started_at, case when r.broke is not null or r.decided = 'failed' then 'error' else 'info' end, 'tools', ${CHAT_NAME}, o.name, c.platform,
          hub_said(jsonb_build_object('key', 'gfLogTools', 'slots', jsonb_build_object('tools', x.tools)))
   from turn_records r join chats c on c.id = r.chat left join people o on o.id = c.person
        cross join lateral (select string_agg(n || ' ' || k, ', ' order by k desc, n) as tools from (select e->>'name' as n, count(*) as k
          from jsonb_array_elements(case when jsonb_typeof(r.events) = 'array' then r.events else '[]'::jsonb end) e where e->>'kind' = 'tool' group by 1) y) x
   where x.tools is not null
   union all
   select p.stored_at, 'info', 'post', ${CHAT_NAME}, o.name, c.platform, hub_said(jsonb_build_object('key', 'gfLogPosted', 'slots', jsonb_build_object('line', coalesce(p.text, ''))))
   from posts p join chats c on c.id = p.chat left join people o on o.id = c.person where not p.own_answer
   union all
   select coalesce(p.next_try_at, p.stored_at), 'warning', 'post', ${CHAT_NAME}, o.name, c.platform,
          hub_said(jsonb_build_object('key', 'gfLogPostFailed', 'slots', jsonb_build_object('tries', p.tries, 'cause', coalesce(p.cause, ''))))
   from posts p join chats c on c.id = p.chat left join people o on o.id = c.person where p.delivered_at is null and p.tries > 0
   union all
   select q.asked_at, 'info', 'question', ${CHAT_NAME}, coalesce(pa.name, o.name), c.platform,
          hub_said(jsonb_build_object('key', 'gfLogQuestion', 'slots', jsonb_build_object('kind', q.kind, 'state', q.state)))
   from questions q join chats c on c.id = q.chat left join people o on o.id = c.person left join people pa on pa.id = q.person
   union all
   select r.asked_at, 'info', 'request', ${CHAT_NAME}, coalesce(p.name, o.name), c.platform,
          hub_said(jsonb_build_object('key', 'gfLogRequest', 'slots', jsonb_build_object('kind', r.kind, 'state', r.state)))
   from requests r join chats c on c.id = r.chat left join people o on o.id = c.person left join people p on p.id = r.person
   union all
   select j.started_at, 'info', 'job', ${CHAT_NAME}, o.name, c.platform,
          hub_said(jsonb_build_object('key', 'gfLogJob', 'slots', jsonb_build_object('label', j.label, 'seconds', round(extract(epoch from (coalesce(j.stopped_at, now()) - j.started_at))))))
   from jobs j join chats c on c.id = j.chat left join people o on o.id = c.person where j.kind not in ('turn', 'session')
   union all
   select f.came_at, case when v.state = 'failed' then 'warning' else 'info' end, 'file', ${CHAT_NAME}, coalesce(p.name, o.name), c.platform,
          case when v.file is null then hub_said(jsonb_build_object('key', 'gfLogFile', 'slots', jsonb_build_object('kind', f.kind, 'size', round(coalesce(f.size, 0) / 1e6, 1))))
               when v.transcribed_at is not null then hub_said(jsonb_build_object('key', 'gfLogVoice', 'slots', jsonb_build_object('seconds', round(extract(epoch from (v.transcribed_at - f.came_at))))))
               else hub_said(jsonb_build_object('key', 'gfLogVoiceState', 'slots', jsonb_build_object('state', v.state))) end
   from files f join live m on m.id = f.message join chats c on c.id = m.chat left join people o on o.id = c.person left join people p on p.id = m.person
        left join voices v on v.file = f.id
   union all
   select w.asked_at, case when w.state in ('failed', 'stopped') then 'warning' else 'info' end, 'worker', ${CHAT_NAME}, coalesce(p.name, o.name), c.platform,
          hub_said(jsonb_build_object('key', 'gfLogWorker', 'slots', jsonb_build_object('worker', w.name, 'state', w.state,
            'seconds', round(extract(epoch from (coalesce(w.ended_at, now()) - coalesce(w.started_at, w.asked_at)))))))
   from workers w join chats c on c.id = w.chat left join people o on o.id = c.person left join people p on p.id = w.asker
   union all
   select h.at, h.level, 'hub', null, null, null, hub_said(h.what) from history h where h.level <> 'debug'`,
];

/** The fixed views, by name: what a dashboard may read. */
export const VIEWS = ["hub_v1_zone", "hub_v1_answers", "hub_v1_turns", "hub_v1_machine_health", "hub_v1_people", "hub_v1_chats",
  "hub_v1_context", "hub_v1_tools", "hub_v1_memory", "hub_v1_jobs", "hub_v1_posts", "hub_v1_questions", "hub_v1_requests", "hub_v1_history",
  "hub_v1_warnings", "hub_v1_checks", "hub_v1_repairs", "hub_v1_repairs_waiting", "hub_v1_sync", "hub_v1_sync_copies", "hub_v1_backups",
  "hub_v1_backup_checks", "hub_v1_backup_runs", "hub_v1_workers", "hub_v1_councils", "hub_v1_council_answers", "hub_v1_files",
  "hub_v1_windows", "hub_v1_machines", "hub_v1_engines", "hub_v1_settings", "hub_v1_annotations", "hub_v1_chat_log"];

/**
 * The tables Grafana's login never reads (GF14): a login in progress, people's tool tokens, the database logins'
 * password verifiers and the machines' key hashes. A machine shows in Grafana through the views, by its name.
 */
export const KEPT_FROM_GRAFANA = ["plan_logins", "tool_logins", "tool_signins", "login_verifiers", "machines"];

/** Grafana's own login to the database: it reads, and nothing else. */
export const GRAFANA_LOGIN = "hub_grafana";
