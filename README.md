# imprnt

A persistent memory for AI agents: a plain-markdown vault in git, reached through an MCP server.

**Beta.** Expect rough edges. What is built and what is not yet is marked on every spec page (see below).

## Two products

- **Core** is the memory. Your agent saves, finds and checks notes in a vault of plain markdown files that you own. Every write is a git commit, and any of them can be undone. Search is local word ranking (BM25): no embeddings, no vector store, no model in the search loop.
- **Hub** is the household's chats on top of Core: Discord and Telegram, several people with a vault each, a Board in the browser, backups and sync between machines. It runs on a small Linux box such as a Raspberry Pi.

## Install Core

```sh
npx -y imprnt@beta setup
```

Setup finds the agents installed on this machine (Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI, OpenCode), offers to connect them, and makes the vault at `~/imprnt` when there is none. Name one agent to connect only that one, for example `npx -y imprnt@beta setup claude-code`.

## Install the Hub

```sh
npm i -g imprnt@beta
imprnt hub install
```

The install fetches the Hub, checks Tailscale and asks whether this is the main machine or an added one. On a new main machine you choose which AI to start with: a Claude subscription, a ChatGPT subscription or an OpenRouter key. Details in [`specs/200-install-hub.md`](specs/200-install-hub.md).

## Specs

The behaviour is written down in [`specs/`](specs/): pages `1xx` are Core, `2xx` the Hub, and [`000-everywhere.md`](specs/000-everywhere.md) holds the rules for both. Each rule has an ID, and the tests carry the IDs they prove. Marks: ✅ built and tested, ⚠️ partly built, 🔲 not built yet.

## Tests

Run the Hub's tests from `hub/` with `bun run test`, never a bare `bun test`. It runs four test files at a time, each on its own database port, with the fake platforms and engines.

- `bun run test src/chat/turns.test.ts src/sync`: only the files or folders a change touches. Use this while working and before a merge.
- `bun run test`: every file but the slow tests. Run it only before a release.
- `bun run test --gate`: adds the slow tests marked `releaseTest`, the release gate. Run it before a release that is not a beta.

On a Mac with 16 GB of memory add `--jobs 2` to a run of every file.

A new test starts from `t.installed()` (`hub/src/test-home.ts`), a copy of the file's first install; `t.install()` installs for real and is only for tests of the install itself.

## License

MIT
