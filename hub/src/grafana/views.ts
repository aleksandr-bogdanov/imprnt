// The fixed views Grafana reads (GF20): the household's data in shapes that stay the same across Hub versions, so a
// dashboard somebody changed keeps working after an update. A later version may add a column at a view's end; it
// never changes or drops one, which `create or replace view` refuses anyway. Names, never ids (GF07); every time
// counted from when the person sent the message, as the platform gives it (GF11); a day starts at midnight in the
// household's time zone, which the main machine keeps in `hub_zone` (GF06); the numbers of history that moved to the
// backups stay for the Chart history setting (GF18). Every view is made at each install and restore with the schema.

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
  // Each machine's health reading at each check, kept for the Chart history (GF06 GF10 GF18).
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
  // The day as a dashboard reads it: the household's time zone and today there, through a fixed view (GF06 GF20).
  `create or replace view hub_v1_zone as
   select z.zone, (now() at time zone z.zone)::date as today, z.chart_years from hub_zone z`,
  // A Discord General shows with its person, since every one is called General (GF07 CH58).
  // Each person's message with its stamps and the waits worked out from them: to the Hub, to the ack, to the start of
  // the turn and to the delivered answer, each from the time the person sent it (GF11 MS06). Its numbers stay for the
  // Chart history after its text moved to the backups, the one boundary every chart fact keeps (GF18).
  `create or replace view hub_v1_answers as
   select case when c.general and c.platform = 'discord' and c.name_key = 'general' then c.name || ' · ' || o.name else c.name end as chat,
          p.name as person, coalesce(ma.name, c.machine) as machine,
          coalesce(m.sent_at, m.received_at) as sent_at, m.received_at, m.acked_at, m.started_at, m.delivered_at,
          (coalesce(m.sent_at, m.received_at) at time zone z.zone)::date as day,
          extract(epoch from (m.received_at - coalesce(m.sent_at, m.received_at)))::double precision as to_hub_s,
          extract(epoch from (m.acked_at - coalesce(m.sent_at, m.received_at)))::double precision as to_ack_s,
          extract(epoch from (m.started_at - coalesce(m.sent_at, m.received_at)))::double precision as to_start_s,
          extract(epoch from (m.delivered_at - coalesce(m.sent_at, m.received_at)))::double precision as to_delivered_s,
          '/messages/' || m.id as board_path,
          m.moved_at
   from messages m join chats c on c.id = m.chat left join people p on p.id = m.person left join people o on o.id = c.person
        left join machines ma on ma.machine = c.machine cross join hub_zone z
   where m.kind = 'person' and (m.moved_at is null or m.moved_at > now() - make_interval(years => z.chart_years))`,
  // Each engine turn with its tokens and what it cost, by chat, person, machine and day (GF06 GF08), kept for the
  // same Chart history after the history it belongs to moved (GF18): a message's turn from that message's own move,
  // so a chat's still-live messages keep their numbers; a turn with no message from its chat's first move after it.
  `create or replace view hub_v1_turns as
   select coalesce(case when c.general and c.platform = 'discord' and c.name_key = 'general' then c.name || ' · ' || p.name else c.name end, '') as chat,
          coalesce(p.name, '') as person, t.engine, t.model,
          (t.at at time zone z.zone)::date as day, t.at,
          t.input_tokens as input_tokens, t.output_tokens as output_tokens, t.cached_tokens as cached_tokens,
          t.cost::double precision as cost, t.ended, coalesce(ma.name, c.machine, '') as machine
   from turns t left join chats c on c.id = t.chat left join people p on p.id = c.person left join machines ma on ma.machine = c.machine cross join hub_zone z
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
          r.agents
   from health_samples r left join machines ma on ma.machine = r.machine`,
];

/** The fixed views, by name: what a dashboard may read. */
export const VIEWS = ["hub_v1_zone", "hub_v1_answers", "hub_v1_turns", "hub_v1_machine_health"];

/** The tables Grafana's login never reads (GF14): a login in progress and people's tool tokens. */
export const KEPT_FROM_GRAFANA = ["plan_logins", "tool_logins", "tool_signins"];

/** Grafana's own login to the database: it reads, and nothing else. */
export const GRAFANA_LOGIN = "hub_grafana";
