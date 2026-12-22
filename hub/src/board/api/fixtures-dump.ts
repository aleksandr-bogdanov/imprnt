// Dev script, never imported by the Hub: writes the API's answers on the seeded demo Board into fixtures/, real
// answers a program's decoding tests read in place. Run it from anywhere:
//   bun hub/src/board/api/fixtures-dump.ts
// It runs on a database lane of its own (IMPRNT_HUB_TEST_PORT, 5489 unless set) and a free Board port, so a demo Board
// may run beside it. Reads come first, presses after them, and the answers of a Board whose database stopped last.
// The test home's folder is written as <home>.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

process.env.IMPRNT_HUB_FAKES = "1";
process.env.IMPRNT_HUB_TEST_PORT ??= "5489";
const { doneAll, freePort, testHome } = await import("../../test-home.ts");
const { NOW, startDemo } = await import("../demo-seed.ts");
const { connect } = await import("../../store/postgres.ts");
const { machineLogin } = await import("../../home.ts");

const OUT = join(import.meta.dir, "fixtures");
const t = testHome({ machine: "pi", start: NOW });
try {
  const { base } = await startDemo(t, freePort());
  mkdirSync(OUT, { recursive: true });
  const keep = async (name: string, res: Response) => {
    const body = (await res.text()).replaceAll(t.root, "<home>");
    writeFileSync(join(OUT, `${name}.json`), JSON.stringify(JSON.parse(body), null, 2) + "\n");
  };
  const get = (path: string) => fetch(`${base}/api/v1${path}`);
  const post = (path: string, fields: Record<string, string[]> = {}) =>
    fetch(`${base}/api/v1${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields }) });
  const sql = connect(t.home, machineLogin(t.machine), undefined, 1);
  const chatId = async (name: string) => Number((await sql`select id from chats where name = ${name}` as { id: number }[])[0]!.id);
  const recipes = await chatId("Recipes");
  const post0 = Number((await sql`select id from posts where chat = ${recipes} and kind = 'secretShown'` as { id: number }[])[0]!.id);
  const lost = (await sql`select key from warnings where kind = 'lost-message' order by key limit 1` as { key: string }[])[0]!.key;
  const join0 = (await sql`select machine, request_id from machines where state = 'asking'` as { machine: string; request_id: string }[])[0]!;
  // A harvest that failed and waits for a person, so Status, the summary and the chat's page carry its Try again and Open.
  const { harvestEnded } = await import("../../chat/harvest.ts");
  const recipesRow = (await sql`select * from chats where id = ${recipes}`)[0] as import("../../chat/posts.ts").ChatRow;
  await sql.begin((tx) => harvestEnded(tx, t.machine, recipesRow, { key: "harvestWhyCheck", again: false }, t.clock.now()));

  // Reads.
  await keep("meta", await get("/meta"));
  await keep("summary", await get("/summary"));
  await keep("status", await get("/?refresh=1"));
  await keep("chats", await get("/chats"));
  await keep("chat-open", await get(`/chats/${recipes}`));
  // The open chat's pictures, each under its id, for the app's own pictures of the conversation (BD73).
  const open = JSON.parse(await (await get(`/chats/${recipes}`)).text()).page as import("./types.ts").ChatView;
  mkdirSync(join(OUT, "files"), { recursive: true });
  for (const f of open.history.messages.flatMap((m) => [...m.files ?? [], ...m.answer?.files ?? []]).filter((f) => f.kind === "image")) {
    writeFileSync(join(OUT, "files", f.id), new Uint8Array(await (await get(f.path)).arrayBuffer()));
  }
  await keep("chat-archived", await get(`/chats/${await chatId("Bike repair")}`));
  await keep("chat-gone", await get(`/chats/${await chatId("Piano practice")}`));
  await keep("chat-cut-off", await get(`/chats/${await chatId("Garden plans")}`));
  await keep("chat-paused", await get(`/chats/${await chatId("Lisbon trip")}`));
  await keep("chat-before", await get(`/chats/${recipes}?before=-${post0}`));
  await keep("chats-search", await get("/chats/search?q=store-cupboard"));
  await keep("workers", await get("/workers"));
  const worker = async (state: string) => Number((await sql`select id from workers where state = ${state} and council is null order by id limit 1` as { id: number }[])[0]!.id);
  await keep("worker-working", await get(`/workers/${await worker("working")}`));
  await keep("worker-done", await get(`/workers/${await worker("done")}`));
  await keep("machines", await get("/settings/machines"));
  for (const tab of ["chats", "household"]) await keep(`settings-${tab}`, await get(`/settings/${tab}`));
  await keep("agents", await get("/settings/agents"));
  await keep("keys", await get("/settings/keys"));
  for (const provider of ["claude-code", "codex", "key-openrouter"]) await keep(`provider-${provider}`, await get(`/providers/${provider}`));
  await keep("people", await get("/settings/people"));
  const people = (await sql`select id from people order by id` as { id: number }[]).map((p) => Number(p.id));
  for (const [i, id] of people.entries()) await keep(`person-${i + 1}`, await get(`/settings/people/${id}`));
  await keep("person-add", await get("/settings/people/new"));
  await keep("error-missing", await get("/watchers"));
  await keep("backup", await get("/backup"));
  const copy = (await sql`select id from backup_copies where machine = 'pi' and archive = 'chats' order by made_at desc limit 1` as { id: number }[])[0]!.id;
  await keep("backup-copy", await get(`/backup?copy=${copy}&refresh=1`));
  await keep("logs", await get("/logs"));

  // Presses: one answer of each kind.
  await keep("press-error-missing", await post("/settings/current", { tab: ["chats"] }));
  await keep("press-error-too-large", await fetch(`${base}/api/v1/seen`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: { key: ["x".repeat(1_100_000)] } }) }));
  await keep("press-status-done", await post("/seen", { key: [lost] }));
  await keep("press-chat-done", await post(`/chats/${await chatId("Lisbon trip")}/resume`));
  await keep("press-chat-invalid", await post(`/chats/${recipes}/rename`, { name: ["🍲"] }));
  // A chat with two settings of its own beside the household's: a preset other than its person's default, and its
  // own harvest (BD75).
  const tax = await chatId("Tax return 2026");
  await post(`/chats/${tax}/harvest`, { mode: ["compact"] });
  await keep("chat-own", await get(`/chats/${tax}`));
  await keep("press-machines-stale", await post("/machines/slots-use", { machine: [t.machine], fits: ["4"], version: ["an-older-version"], from: ["status"] }));
  await keep("press-machines-done", await post("/machines/remove-pending", { machine: [join0.machine], request: [join0.request_id] }));
  const retry = (await sql`select attempt from backup_work where machine = 'mac' and attempt is not null` as { attempt: string }[])[0]!;
  await keep("press-backup-retried", await post("/backup/retry", { machine: ["mac"], work: ["daily"], attempt: [retry.attempt] }));
  // A recovery file of made-up keys, as a destination's setup leaves it (BK39).
  const { recoveryFile, recoveryText } = await import("../../backup/keys.ts");
  mkdirSync(dirname(recoveryFile(t.home)), { recursive: true });
  writeFileSync(recoveryFile(t.home), recoveryText({ keys: { notes: "demo-notes-key-0000", chats: "demo-chats-key-0000" }, main: t.machine, board: null, destinations: ["nas:imprnt-hub-backup"], config: "[nas]\ntype = local\n" }), { mode: 0o600 });
  await keep("press-backup-recovery", await post("/backup/recovery"));
  await keep("press-keys-shown", await post("/secrets/show", { name: ["keys/openrouter"] }));
  await keep("press-keys-confirm", await post("/secrets/remove", { name: ["keys/openrouter"] }));
  await keep("press-provider-pending", await post("/providers/claude-code/login", { machine: ["mac"], login: ["household"] }));
  await keep("press-person-done", await post("/people/quiet", { person: [String(people[1])], "quiet-from": ["22:00"], "quiet-to": ["07:00"], "important-mode": ["answers"], important: [""] }));
  await keep("press-person-add-invalid", await post("/people/add", { app: ["telegram"], account: ["not-a-number"], server: [""], name: [""], vault: [""] }));
  const chats = JSON.parse(await (await get("/settings/chats")).text()).page;
  const harvest = chats.groups.find((g: { id: string }) => g.id === "settings:chats:harvest");
  const form = (g: { inputs: { name: string; value: string[] }[]; submit: { fields: Record<string, string[]> } }, change: Record<string, string[]>) =>
    ({ ...Object.fromEntries(g.inputs.map((i) => [i.name, change[i.name] ?? i.value])), ...g.submit.fields });
  await keep("press-settings-invalid", await post("/settings", form(harvest, { harvestLimit: ["soon"] })));
  await keep("press-settings-done", await post("/settings", form(harvest, { harvestLimit: ["45"] })));
  // Deepgram picked before its key is set, so its row says so with the form that sets the key.
  const voice = JSON.parse(await (await get("/settings/chats")).text()).page.groups.find((g: { id: string }) => g.id === "settings:chats:voice");
  await keep("press-settings-voice", await post("/settings", form(voice, { recognizer: ["deepgram"] })));
  const agents = JSON.parse(await (await get("/settings/agents")).text()).page;
  const first = agents.presets[0];
  await keep("press-agents-done", await post("/presets/edit", form(first.form, { description: ["Everyday Opus"] })));
  await keep("status-top-only", await post("/check"));
  await sql.close();

  // A Board whose database does not answer.
  await t.services.stop("database");
  await keep("summary-incomplete", await get("/summary"));
  await keep("status-incomplete", await get("/?refresh=1"));
  await keep("error-unavailable", await get("/chats"));
} finally {
  await doneAll();
}
