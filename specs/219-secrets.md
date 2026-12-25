# Secrets

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A **secret** is anything that lets the Hub in somewhere: a chat app's bot token, a plan login, a per-token key, a tool login, a machine's database password, the backup keys and the destination's login, and any credential file a tool needs. `SE01`
- The Hub keeps **one list of every secret** it uses: the **secret store**. Each secret has **one owner** and is held **only where the list says**. The Hub writes no secret anywhere else. `SE02` `SE03` `SE04`
- A secret the Hub can make, it **makes**. Every other one is **typed only at install or on the Board**, and a plan or tool login is the **provider's own sign-in**. **Nothing secret is typed into a chat.** `SE05` `SE06` `SE07` `SE08`
- A chat's engine gets **only the login or key its agent setup names**. Every other secret stays with the Hub's own programs. `SE09` `SE10`
- The Board shows **that a secret is set, when, by whom, and what uses it**. The value shows only on a press of **Show**, on the Board or in a chat. `SE12` `SE13`
- A **retired machine's** secrets go, and the Board names what only a provider can end. A machine **retired as gone** gets one warning that names what it held and what a person can do. `SE16` `SE20`
- A backup holds secrets **only with Back up keys and logins on** ([`BK24`](214-backup.md)). The backup keys and plan logins never. `SE17`

Words on this page:
- **Secret**: a value that lets someone in: a token, a password, a key, a login, a credential file.
- **Secret store**: the Hub's list of every secret it uses, and the values it holds itself.
- **Owner**: whose account a secret is: one person, or the household. It is not a right: anyone can set, change or remove any secret ([`X15`](000-everywhere.md)).
- **Holder**: the machine, or the engine on a machine, that keeps the value.

```mermaid
flowchart TD
  SE01["`A part of the Hub **needs a secret**`"] --> SE05q{"`Can the **Hub make it** itself?`"}
  SE05q -- yes --> SE05["`The Hub **makes it**. Nobody types or copies it`"]
  SE05q -- no --> SE07q{"`Is it a **plan or tool login**?`"}
  SE07q -- yes --> SE07["`The person signs in on the **provider's own site**, from the phone`"]
  SE07q -- no --> SE06["`A person **types it at install or on the Board**. Never in a chat`"]
  SE05 --> SE02["`The **store lists it**: owner, holder, set when, by whom`"]
  SE07 --> SE02
  SE06 --> SE02
  SE02 --> SE09["`A chat's engine gets **only its own login or key**`"]
  SE02 --> SE19q{"`Does the **Hub's check** find it **not set** or **unreadable**?`"}
  SE19q -- yes --> SE19["`**One warning** on the Board, with what to do`"]
  SE02 --> SE16q{"`Is its machine **retired**?`"}
  SE16q -- yes --> SE16["`Its secrets **go**. The Board names what only a **provider** can end`"]
```


## Where does it live, and how do I change it?

- **The Hub** keeps the store. Each machine holds the values it uses. The main machine keeps the list of every secret on every machine, with no value in it.
- **The Board** sets, changes, shows and removes secrets, and shows the list.
- **The install** asks for the bot token of each chat app ([`IH07`](200-install-hub.md)), typed with the terminal's echo off so it never shows on the screen ([`X27`](000-everywhere.md)), and makes the secrets the Hub can make.
- **MCP and CLI:** no tool reads, sets or lists a secret. After the install, no CLI command sets one ([`X16`](000-everywhere.md)).
- **Core has no part.** A key a person writes into a note is that person's note like any other ([`X42`](000-everywhere.md)). No check flags it, and the store never reads a vault.

## What is a secret, and where is it held?

- A **secret** is anything that lets the Hub in somewhere: a chat app's bot token, a plan login, a per-token key, a tool login, a machine's database password, the backup keys and the destination's login, and any credential file a tool needs. ✅ `SE01`
- Every secret the Hub uses is **one row of the store's list**: what it is for, its owner, its holder, when it was set, by whom, and what uses it. ✅ `SE02`

| Secret | Owner | Held | How it gets in | Its rules |
|---|---|---|---|---|
| Bot token, each chat app | household | main machine | typed at install, changed on the Board | [`IH07`](200-install-hub.md) |
| Plan login, Claude or ChatGPT | a person, or everyone | where the engine keeps it, on each machine | the provider's sign-in | [`LG01`](208-logins-and-usage.md) [`LG04`](208-logins-and-usage.md) |
| Per-token key, such as OpenRouter's | a person, or everyone | each machine whose chats use it | typed on the Board | [`EN18`](207-engines-and-presets.md) |
| Tool login | one person | main machine | sign-in | [`LG29`](208-logins-and-usage.md) [`LG30`](208-logins-and-usage.md) |
| Tool's fixed key | one person | each machine whose chats use it. The person's MCP file names only the tool | typed on the Board | [`LG33`](208-logins-and-usage.md) `SE21` |
| Database password, each machine | household | that machine. The database keeps only its hash | made by the machine, never sent | [`IH18`](200-install-hub.md) [`SR24`](215-self-repair.md) [`SR25`](215-self-repair.md) |
| Grafana read-only login | household | main machine | made by the install | [`GF`](217-grafana.md) |
| Machine key for the vault copies | household | that machine | made by the machine when it joins | [`IH22`](200-install-hub.md) |
| Backup keys, destination's login | household | every machine that copies, and the recovery file kept outside | made or picked at backup setup | [`BK19`](214-backup.md) [`BK39`](214-backup.md) |
| Cloud recognizer key, Yandex Disk account, a watcher's or tool's credential file | household | the machine that uses it | typed or signed in on the Board | [`VN`](203-voice-photos.md) [`DC06`](106-documents.md) [`WA`](216-watchers.md) |

- A secret is held **only where its row says**. A plan login is **listed but never held** by the store: the Hub never reads, copies, exports or moves it ([`LG04`](208-logins-and-usage.md)). ✅ `SE03`
- The Hub **writes a secret nowhere else**: not in the settings file or its copies ([`IH12`](200-install-hub.md)), the database, an environment a setup step writes, a log ([`X27`](000-everywhere.md)), a line of its own in a chat other than a value a person asked to see (`SE13`), a progress line ([`PC18`](202-progress.md)), Grafana ([`GF14`](217-grafana.md)) or a vault. **An agent's answer is the person's own**: it arrives whole, with any password, code or link the agent wrote, and is kept whole in the chat's history and the turn's record. What the agent's tools were given is recorded with secrets removed. So a copy of the settings holds no secret, and a copy of the database only those an agent's answer or a pressed Show holds. The Hub never looks for copies elsewhere on a machine ([`X42`](000-everywhere.md)). ✅ `SE04`

## How does a secret get in?

- **Whatever the Hub can make, it makes**: each machine's database password ([`SR24`](215-self-repair.md)), its key for the vault copies ([`IH22`](200-install-hub.md)), the backup keys ([`BK19`](214-backup.md)). Nobody types or copies one. ✅ `SE05`
- Every other secret is **typed only at install or on the Board**. ✅ `SE06`
- A tool's **fixed key** goes into the **secret store**, typed on the Board. The person's MCP file **names only the tool**, never the key ([`LG33`](208-logins-and-usage.md)). ✅ `SE21`
- A **plan login** and a **tool login** are the provider's own sign-in, from the phone ([`LG03`](208-logins-and-usage.md) [`LG30`](208-logins-and-usage.md)). The Hub posts a link and never asks for a password. ✅ `SE07`
- **No chat line asks for a secret**, and no tool lets a chat's model set one. ✅ `SE08`

## Who and what reads a secret?

- A chat's engine gets **only the login or key its agent setup names**, when it starts ([`EN18`](207-engines-and-presets.md)). The Hub puts no other secret into a chat's start, its instructions or its tools. ✅ `SE09`
- The Hub uses a **tool login** for the person's chats, and a chat gets only the tool's answers ([`LG29`](208-logins-and-usage.md)). A person's tool login or key acts **only in that person's own turns** ([`X43`](000-everywhere.md)). Bot tokens, database passwords, the backup keys and the destination's login are used **only by the Hub's own programs**. ✅ `SE10`
- This is **what the Hub hands out, not a lock**. Nothing hides a machine's files from the household's agents ([`X15`](000-everywhere.md)), so an agent with a shell on a machine can reach what that machine holds. 📐 `SE11`

## What does the Board show?

- The Board lists **every secret** with its owner, its holder, **set or not set**, **when** it was set, **by whom**, and **which chats and parts use it**. By whom is the install, or the account a sign-in used ([`LG41`](208-logins-and-usage.md)). A value typed on the Board says only that, since the Board has no sign-in ([`X30`](000-everywhere.md)). A secret has **two forms of its name**: one that stands alone, as a row's or a table cell's title, for example **OpenRouter key**, the same name Status gives the provider it pays, and one inside a sentence, for example "Saved the openrouter key". ✅ `SE12`
- A value **never shows unasked** ([`X27`](000-everywhere.md)). It shows only on a press of **Show**: on the Board, or in a chat, where asking for it gets a Show button and **no refusal or warning text**. A plan login has no Show, since the Hub never reads it (`SE03`), and neither have the machine keys, the backup keys, the backup login and a mailbox's app password ([`ML03`](224-mail.md)). Every other value has one, the Hub's own database and Grafana passwords included. The recovery file: [`BK40`](214-backup.md). ✅ `SE13`
- A value shown in a chat **stays on that chat's platform, so treat it as no longer private**. ✅ `SE13`

## How does a secret change or go?

- A person **changes** a secret on the Board. The new value **replaces the old in its one place**, and no old value is kept. The next answer that uses it uses the new one. ✅ `SE14`
- A person **removes** a secret on the Board, which first names every chat and part that still uses it. After that they fail with the real reason ([`X05`](000-everywhere.md)), and nothing falls back ([`X09`](000-everywhere.md)). A secret the Hub **makes itself** (`SE05`), such as a machine's database password, its key for the vault copies or the backup keys, has **no Remove and no Show**: the Hub owns it, and removing one would break it. ✅ `SE15`
- **When** a machine is retired ([`IH30`](200-install-hub.md) [`IH33`](200-install-hub.md)), the store **removes every secret it lists for that machine**: from the machine while it is still there, and on the main machine what let it in, its database login and its key for the vault copies ([`IH31`](200-install-hub.md)). The Board then names each secret it held that **only its provider can end**, such as a plan login signed in there, or a key. A retired machine that asks is told it is retired only when it proves itself with the key it had. ✅ `SE16`
- **When** a machine is **retired as gone** ([`IH33`](200-install-hub.md)), **one warning** on the Board and in each person's General names what it held, for example the backup keys and a per-token key, and says in plain words what a person can do, such as replace that key at its provider or make new backup keys. Beyond `SE16`, the Hub **does nothing by itself**. The warning **stays until someone presses Seen** on it, as a lost message's does ([`BD23`](218-the-board.md)). ✅ `SE20`
- Moving a chat moves no secret ([`MV14`](220-move-a-chat.md)).

## What does a backup hold?

- With **Include keys and logins** off, the default, no archive holds a secret, except one in an agent's answer (`SE04`) or a value a person asked to see in a chat (`SE13`), which are part of that chat's history. With it on, the notes archive holds the values the store holds ([`BK24`](214-backup.md)). **Never** in an archive: the backup keys, which live in the recovery file ([`BK39`](214-backup.md)), and plan logins, which are never copied ([`LG04`](208-logins-and-usage.md)). ✅ `SE17`
- After a whole restore, every secret that did not come back shows as **not set** on the Board. The Hub makes its own again ([`SR33`](215-self-repair.md)). A person signs the rest in again, or types them on the Board. ✅ `SE18`

## What does the check report?

- The Hub's check reports **a secret a part needs that is not set**, such as a chat app with no bot token, and **a listed secret its holder cannot read**. One warning each, on the Board, with what to do ([`X07`](000-everywhere.md)). An expired engine login and a locked keychain: [`SR16`](215-self-repair.md). ✅ `SE19`
- A provider that **refuses** a login or a key: [`LG08`](208-logins-and-usage.md) and [`LG40`](208-logins-and-usage.md).

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Board, a secret's row ✅ | {name} · {owner} · on {holder} · set {time} by {who} · set {time} on the Board · not set · used by {users} · button **Show** | `SE12` `SE13` |
| Board, before a remove ✅ | {secret} is still used by {users}. They will stop working until you set it again. Button **Remove** | `SE15` |
| Board, after a retire ✅ | {machine} is retired, and its secrets are removed. Only the provider can end these, which it held: {secrets}. | `SE16` |
| Board and General, retired as gone ✅ | {machine} was retired as lost while holding {secrets}. Whoever has it may use them: {what to do}, for example replace {secret} at its provider or make new backup keys. Button **Seen** | `SE20` |
| Chat, a value asked for ✅ | {secret}: button **Show** | `SE13` |
| Board, after a restore ✅ | {n} items are missing after the restore: {secrets}. Set them on the Board. | `SE18` |
| Hub's check, not set ✅ | {part} needs {secret}, which is not set. Set it in Settings > Sign-ins and keys. | `SE19` |
| Hub's check, unreadable ✅ | Cannot read {secret} on {machine}: {why}. Set it again on the Board. | `SE19` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Bot token ✅ | The token of each chat app's bot (`SE06`). | none: that chat app is off | install, Board |

Every other secret is a row of its own page's settings: Login and Key ([`LG`](208-logins-and-usage.md)), Recognizer ([`VN`](203-voice-photos.md)), Yandex Disk folder ([`DC06`](106-documents.md)). Back up keys and logins is [`BK24`](214-backup.md).

## Acceptance tests

The build turns each of these into an automated test.

- Install with a test Telegram bot token: the Board lists it as set, by the install, with its time. The settings file, the database and every log hold no copy of it.
- Add a per-token key on the Board and start an OpenCode chat on it: it answers. A Claude Code chat on the same machine gets no key at its start.
- Press **Show** on that key: the value shows on the Board. Ask a chat for it: the answer has a **Show** button and no warning text, and a press shows the value in the chat.
- Remove that key: the Board first names its chats. Their next message fails with the reason, and no other model answers.
- Retire an added machine: its database login and its key for the vault copies are gone, the list names nothing on it, and the Board names the plan logins it held.
- Add a tool's fixed key on the Board: the tool works in that person's chats, and their MCP file names the tool with no key in it.
- Retire a machine as gone that held the backup keys: one warning on the Board and in each General names them and says to make new backup keys. Nothing else changes by itself.
- Make a whole restore with Back up keys and logins off: the machines connect to the database with nothing typed, and the Board lists the bot token as not set. Type it on the Board: the chats answer.

<details><summary>Retired rules</summary>

- A credential has one owner and one place, and a copy is a finding the check opens → one place stays, and the scan for copies is removed, `SE04` (6 Oct)
- Hiding other credentials from agents, and which credentials each agent may read → abolished with the access rules: the Hub hands each engine only its own, `SE09` `SE11` (6 Oct)
- Credentials in a protected area of the vault → all people are equal, [`X15`](000-everywhere.md), and the Hub keeps its own secrets in its store, `SE02` (6 Oct)
- A Mac's engine login exported once from its keychain into a credential file → never copied, exported or moved, [`LG04`](208-logins-and-usage.md) (4 Oct)
- Keys in a machine's environment variables, written by setup → one store the Hub accounts for, `SE02` (1 Nov)
- A tool's fixed key in the person's MCP file → in the secret store, typed on the Board, `SE21` (29 Nov)
- A value shows on the Board only, never in a chat → on a press of Show, on the Board or in a chat, and a value shown in a chat stays in its history and backup, `SE04` `SE13` `SE17` (29 Nov)
- A tool login serves every turn of its person's chats → only that person's own turns, `SE10` [`X43`](000-everywhere.md) (29 Nov)
- A value shown in a chat stays in its history and backup → it stays on that chat's platform, so treat it as no longer private, `SE13` (3 Dec)
- No Show for a secret the Hub makes itself → Show for every value except plan logins, machine keys and the backup keys and login, `SE13` (18 Dec)

</details>
