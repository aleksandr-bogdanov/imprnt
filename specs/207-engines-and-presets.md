# Engines and presets

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- Every chat runs on an **engine**: Claude Code, Codex or OpenCode, the engines the Hub ships a driver for. The Hub drives each one the same way. `EN01`
- A **preset** is the **whole agent**: engine, model, provider, effort, **who pays** and when its chats **compact**. A chat picks a preset and has no model, effort or compaction of its own. `EN03` `EN04`
- Each person has **their own default** preset. Nobody gets another person's setup, and no engine is pushed on anyone. `EN07` `EN08`
- The Hub **never switches** an engine or a model by itself. A person asks the chat and presses **Approve**, or picks another preset on the **chat's Board page**, which works even when the chat cannot answer, or changes the **default** a chat follows. The change applies from the **next reply**. `EN12` `EN15` `EN37`
- Asked for **another model or effort**, a chat offers the **presets that fit**. With none, one **Approve** makes a **copy** of its preset with the change and switches the chat to it. `EN34`
- A preset **no chat has used for 30 days** raises a Board warning **for information**. `EN35`
- A person may set a **fallback preset**. While their plan is used up, their chats, workers and council seats run on it, and they go back by themselves when the plan resets. **One line** per person each way. `EN32`
- An **engine change** takes **seconds**: a **handover** the person sees, then a fresh conversation. The talk before it is saved to the vault **afterwards**, while the chat goes on, unless the chat is set to never harvest. A chat nobody has written in changes at once. `EN22`
- The engine's **own helpers are off**. Workers and councils come from the Hub, on every engine (see [`WK`](209-workers.md), [`CO`](210-councils.md)). `EN10`

Words on this page:
- **Engine**: the program that runs the model and its tools. The Hub starts it for each chat.
- **Model**: the AI model the engine talks to, for example a Claude model or a MiniMax model.
- **Provider**: the company that serves the model.
- **Effort**: how hard the model thinks, for example medium or high.
- **Who pays**: a **plan** (a monthly subscription, with usage limits) or a **key** (paid per token).
- **Preset**: these settings together, with when its chats compact. Lines a person sees call it an **agent setup**, and the Board's tab **AI presets**.
- **Tools**: what the model may do: files, shell, web, and MCP tools.

```mermaid
flowchart TD
  EN09{"`Does the new chat's request **name a preset**?`"} -- yes --> EN06
  EN09 -- no --> EN07{"`Does the person have **their own default**?`"}
  EN07 -- yes --> EN06
  EN07 -- no --> EN08{"`Is there a **household default** for them?`"}
  EN08 -- yes --> EN06
  EN08 -- no --> EN08b["`**Refused** in plain words`"]
  EN06{"`Can the preset **run on that machine**?`"} -- no --> EN17["`**Refused** in plain words, naming **what can run**`"]
  EN06 -- yes --> EN12{"`Is the setup **still the one approved**?`"}
  EN12 -- no --> EN12b["`The chat **waits and says why**. Nothing switches`"]
  EN12 -- yes --> EN05["`The engine starts: **hub tools on**, **own helpers off**. The turn records its **preset ID**`"]
  EN34["`A person **asks** for another model or effort`"] --> EN34q{"`Does a preset **fit**?`"}
  EN34q -- yes --> EN34o["`The chat **offers** the presets that fit`"] --> EN15
  EN34q -- no --> EN34c["`**One Approve**: make a **copy** with the change and switch to it`"] --> EN22q
  EN15["`A person **asks** the chat for another preset, or picks one on the chat's **Board page**`"] --> EN22q{"`Does the change switch the **engine**?`"}
  EN22q -- no --> EN15b["`Applies from the **next reply**`"] --> EN12
  EN22q -- yes --> EN22h{"`Has anyone **written** in the chat?`"}
  EN22h -- no --> EN15b
  EN22h -- yes --> EN22b["`A **handover**, shown to the person, and a **fresh conversation** that starts from it`"] --> EN15b
  EN22b --> EN22n{"`Is the chat set to **never harvest**?`"}
  EN22n -- no --> EN22s["`The talk before it is **harvested in the background**. The chat stays open`"]
  EN22n -- yes --> EN22x["`**Nothing is harvested**. The chat stays open`"]
```

> [!warning] Not true yet
> - `EN29` A person's own tool server runs as its settings name it, so one that Bun runs reads the Bun configuration of the engine's working folder.
> - `EN01` `EN02` `EN06` `EN11` `EN12` `EN13` `EN15` `EN19` `EN20` `EN23` `EN25` `EN27` `EN37`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - `EN15` `EN32` a chat whose change is held by a refusal takes no message meanwhile, so it is never moved to the fallback while the change is held.
> - `EN25` when OpenCode refuses an effort while it reopens a conversation, the effort list it gave just before is dropped: the fix names no choices, and later saves are not checked against that list.
> - `EN25` a refused effort raises one Board warning for each chat it holds, each with the same words, not one for the setup.
> - `EN25` deleting a chat whose effort was refused leaves its Board warning, which says the message is kept, for good: it has no Seen button, and nothing removes it.

## Where does it live, and how do I start it?

- **The Hub** owns engines and presets: it starts each engine, hands it its tools, and records each turn.
- **Board:** holds the presets, which a person adds, changes and removes there, and each person's **default agent setup** and machine on Settings. A chat's page picks its preset ([`BD54`](218-the-board.md)).
- **In a chat:** a person asks for another preset, model, effort or engine in plain words. The chat's model reads the request.
- **MCP:** the Hub's tool `hub_topic`: `create` takes a preset for a new chat, `change` switches a chat to another preset, or, given a model or an effort, names the presets that fit, else asks to make the copy.
- Moving a chat to another machine: the page [`MV`](220-move-a-chat.md). A move never switches the chat's engine by itself (`EN12`).

## Which engines are there?

- **3 engines**: Claude Code, Codex and OpenCode. A preset names one. Each runs without a screen, driven by the Hub. ⚠️ `EN01`
- The Hub **never runs a model loop of its own**. Each engine keeps its own, and its own memory outside the vault ([`VC23`](103-vault-check.md)). 📐 `EN31`
- **Claude Code** runs Claude models on a Claude plan. **Codex** runs on a ChatGPT plan, or on a per-token key from any provider when its preset names that key. **OpenCode** runs per-token models on a key. Nothing switches to a key by itself. ⚠️ `EN02`
- OpenCode gets its key **as one setting at start**, and the key is written nowhere else. ✅ `EN18`
- A **kept-running** chat ([`SL01`](205-slots.md)) has **one engine process of its own** that takes each message without starting again, on every engine. **If** it ends, it starts again at once and resumes the conversation. A requested Stop, including while startup registration waits, never counts as a crash or delays the next start. A per-message chat's engine starts for each message and ends after the answer. Startup has a deadline until the model begins work; setup replies and session-option or command notifications do not count as work. Model reasoning does count, even when it produces no answer text. A kept-running engine serves many turns: each call it makes belongs to **the turn of the engine making the call**, the one it runs now, never to another turn running in the same chat at the same time, such as a **Fix with agent** ([`X43`](000-everywhere.md)). ✅ `EN33`

## What is a preset?

- A preset is **5 settings**: engine, model, provider, effort, and who pays (plan or key). An effort of **default** leaves it to the engine where the engine has a default of its own: OpenCode then passes no effort. ✅ `EN03`
- A preset is **the whole agent** of the chats on it: it also holds its **compaction** ([`CH49`](204-chats.md)), or follows the household's, and its room. A chat picks a preset and **nothing else** of its agent: no model, effort or compaction of its own. Between messages, harvest and the status card stay the chat's own. ✅ `EN03`
- Its **ID comes from the 5 settings**, and from its compaction when it names one of its own; a preset that follows the household's compaction keeps the ID the 5 settings give. Same settings give the same ID. Any change gives a new ID. Nobody types an ID. ✅ `EN04`
- A preset is changed on **its card on the Board**: its model, effort, compaction, name, key, models offered, context size and plan lines. Another model, effort or compaction gives it another ID, so everything that named it, the household's default, a person's default or fallback, a council's seat and its chats, **follows it to the new ID**. Another engine, provider or payer is another preset, added beside it. ✅ `EN04`
- Every turn records **its preset ID**. Tokens and price are in [`LG`](208-logins-and-usage.md). ✅ `EN05`
- A model is named **as its engine takes it**: a short name such as "opus" works. ⚠️ `EN06`
- **Add a setup** on the Board offers the engine's models in a list, the recommended one first and chosen. Claude Code's are its short names from the text catalogue, opus, fable, sonnet and haiku, each always the newest model of that name. A key setup offers the OpenRouter model of [`X13`](000-everywhere.md) and the models the household's setups and prices already name. Any other name the engine takes may still be typed. ✅ `EN06`
- Add a setup offers **Codex's own model list** on a ChatGPT plan, and a key provider's own list where it gives one, such as OpenRouter's. 🔲 `EN06`
- A preset has a **one-line description**, shown when a chat is set up. The Board calls it the setup's **name**. While the person types none, it is **made from the model and the provider**, such as "DeepSeek V4.1 Flash on OpenRouter", and follows them as they change, both as a setup is added and as it is edited. ⚠️ `EN23`
- A chat names a preset **in plain words**: its name, its description or a model's name. Words that fit a plan and a key are **refused, never picked**. ✅ `EN24`
- The **engine is the only judge** of an effort. An engine refuses an effort on a run, and an engine that runs on another effort than its setup names, such as Claude Code with its warning "Unknown --effort value", refuses it too: the run ends there, and the efforts the warning names are the engine's list. A message is then held, **named** with the fix, and kept. A compact or a change whose harvest the engine refuses, from the first refusal on, names the effort and what the engine takes, never that a message is kept. The latest efforts an engine lists for a model, including its current session's accepted effort, replace the previous list. Lists and recorded refusals are kept **per engine version**, and each machine uses those of the version it runs: a **new version** on a machine (`EN21`) judges each effort again on its next run, a kept-running chat its older version refused starts its session again once a check reads the new version, with no message, and an older machine's list or refusal never holds a chat or refuses a save on a machine running a newer version. The list is the **only choices** on a preset's card, in Add a setup (only the efforts the engine being added listed, on the versions the household's machines run), from the chat's agent, and in the fix. A **copy asked from a chat** (`EN34`) naming an effort the list of its machine's version lacks, or a **new setup** naming one the lists of every version the household's machines run lack, is **refused as it is saved**, in the engine's terms; with no list for the model, any effort name may be typed and the engine judges it on the next run. An effort name is 1 to 32 letters, digits, "-" or "_"; any other is refused as it is saved. Only the engine's own refusal of the run's effort counts: Claude Code's warning at the start of a line, quoting that effort. A **worker** whose effort the engine refuses **ends** and reports the refusal and where to change the effort: the setup's, its chat's preset for a worker that names none (`WK26`); it never waits for a setup change. A council **seat** gives the engine's refusal as its reason, including a refusal recorded by an earlier run or received while reopening its conversation. Neither is ever told its session was interrupted. ⚠️ `EN25`
- Before an engine has listed any effort, the Board offers **the efforts it is known to take**: low, medium, high, xhigh and max on Claude Code, the same without max on Codex, and **Engine default** on OpenCode, which passes no effort and is offered only there. For a model on OpenRouter it offers the efforts OpenRouter's list names. Picking another model changes the efforts offered. A new preset starts on **medium**, or Engine default on OpenCode. The engine still judges the choice on a run. ✅ `EN25`
- The efforts an engine lists while it reopens a conversation are **kept also when it then refuses** the effort, so the fix and later saves use them. 🔲 `EN25`
- One refused effort is **one Board warning** for its machine, engine version, setup and model, naming every chat it holds ([`X35`](000-everywhere.md)). 🔲 `EN25`
- **Deleting a chat** removes its effort warning, and the Board's history says it went ([`X06`](000-everywhere.md)). 🔲 `EN25`
- A Claude Code preset may offer **a list of models**, which a worker or a council seat picks from, and the preset ID stays ([`WK`](209-workers.md) [`CO`](210-councils.md)). A chat always runs its preset's own model. A preset on OpenRouter picks its model from **OpenRouter's own list**, read at most once an hour and grouped by maker, both by name: every model that can call tools, with the efforts and the price of each, shown under the effort and in the list of presets. ✅ `EN26`
- **If** anything still names a preset, **removing it is refused**: a chat, a person's default, the household's default, or a saved council. The refusal names what uses it. **On the Board, Remove is one press, on every preset's card**: the chats on the preset, and the people who have it as their default or fallback, move to the household default first, as any change does (`EN15` `EN22`). It is refused while one of those chats could not run on the household default on its machine, or a saved council names the preset. Remove on the household default itself is refused, saying to make another preset the default first. Each card shows whom the preset is the **default** and the **fallback** for, and **how many chats** run it. ⚠️ `EN27`
- Every preset records **when it was made**, and one made from a chat (`EN34`) **who made it**, by the person's ID. The Board's card shows both. ✅ `EN34`
- A preset on which **no chat has run a turn for 30 days**, counted from when it was made when it is younger, raises **one Board warning for information**, naming it ([`X06`](000-everywhere.md)). Status offers no press for it: Remove is on the preset's card. It goes once a chat runs a turn on the preset or the preset is removed. ✅ `EN35`

## Who gets which preset?

- Each person has **their own default** agent setup and machine, set on the Board's **Settings** page. The setup is a preset whole: a new chat runs its own model. ✅ `EN07`
- **If** a person has no default, the household's default for them applies. **Never** another person's setup, and never a random preset. ✅ `EN08`
- Making a preset the household's default moves the chats that follow it (`EN37`) and asks **what happens to the other open chats**: they keep their own preset, or every open chat switches too. The default's own card offers **Switch all chats to this preset** at any later time. Each chat changes as its own page would change it; one whose machine has no login for the preset stays, and the answer counts it. ✅ `EN08`
- A **new chat** runs the preset its request names, else the person's default, else the household's. With none, it is refused in plain words (see [`CH`](204-chats.md)). ✅ `EN09`
- A chat **follows the default** preset, its person's else the household's, until a person picks one for it: on its page, in the Mac app or by asking it. A new chat follows, unless its request names a preset; a General follows. When the default it follows becomes another preset, the chat changes to it as a picked change does, from its next reply, with a handover when the engine changes (`EN15` `EN22`); one whose machine cannot run the new default keeps its preset as its own. A chat's preset choice says whether it follows, and **Use Household Default** makes it follow again. Switching every open chat to a preset leaves following the chats whose default it is. A chat an older Hub made follows when it runs the preset its default names, or none. ⚠️ `EN37`
- **When** the request names a preset its machine cannot run, it is refused in plain words, naming what can run. ✅ `EN17`
- A worker runs its chat's preset unless the chat names another (see [`WK`](209-workers.md)). A council's seats are in [`CO`](210-councils.md).

## What may the model do?

- The engine's **own helpers and councils are off**, on every engine. A setup that turns one on is refused. ✅ `EN10`
- Every chat on every engine gets **the same Hub features**: **the Hub's MCP tools** (workers, councils, messages, chats, watchers), **Core's vault tools**, and the person's own MCP servers. **Hub and vault tools are available from the first model step**, on a fresh or resumed session, for both per-message and kept-running chats. The Hub rebuilds its own readiness-plugin directory on every engine start, removing all previous contents so only its generated entrypoint can load. A personal server that is not ready does not hold them up ([`LG35`](208-logins-and-usage.md)). ⚠️ `EN11` ⚠️ `EN13`
- **When** a Hub tool is new or works differently since a conversation began, the agent is **told once, with the next message**, how it works now. Claude Code keeps the tools a conversation began with, so it would not know otherwise. ✅ `EN38`
- Files and shell on every engine. Web search on Claude Code. Web pages on Claude Code and OpenCode. ⚠️ `EN19`
- A chat says its **real engine, model and effort** when asked. ✅ `EN16`

## Can it change?

- A person asks the chat for **another preset**. The chat says **which presets there are and which efforts its engine listed** for its model, and asks for the change **only through the Hub's change**, which posts it as a question with **Approve** and **Withdraw** ([`AP`](212-approve.md)). Nothing changes before Approve. A question nobody has answered **holds nothing**: the chat keeps answering on its setup, and a newer setup choice replaces the question. The **chat's Board page** picks another preset at once, since the press there is the yes; a preset is the only agent choice it has. It works while the chat's agent cannot run, for example when its plan is used up ([`BD54`](218-the-board.md)). The change applies **from the next reply**, with no restart. ⚠️ `EN15`
- A person asks the chat for **another model or effort**. The Hub names the **presets that fit**: the chat's engine, provider, payer and key, with the model and effort asked, those that match the chat's preset in compaction and room first. The chat offers them, and the one the person picks is asked for as above. **If none fits**, the Hub posts **one question**: make a **copy** of the chat's preset with the change, under a name it proposes from the preset's name and the difference, such as "Claude Code opus (high effort)", and switch the chat to it. **One Approve does both.** Anyone in the household may ask it in their own chat. **If** a preset with that setup was added meanwhile, Approve switches the chat to it and makes none. An effort the engine did not list is refused as `EN25` says. ✅ `EN34`
- **An older Hub's chat** with a model, effort or compaction of its own moves, as the Hub updates, to the preset with its preset's engine, provider, payer and key and that model, effort and compaction, else to a copy made with them and named as `EN34` names one, such as "Claude Code opus (high effort)". Its conversation, session and every other setting stay, and nothing is posted. A chat that follows its person's default moves from that default's preset. A person's default with a model of its own moves the same way, and so does a change still asked with a model or effort. A preset with no time it was made, other than the shipped default, is stamped with the time of the move, so its 30 days (`EN35`) start there. The move runs at each start, so a restored older store moves too. ✅ `EN36`
- A new setup choice, on the Board or in the chat, **replaces a change still held** by a refusal, also an automatic move to the fallback. A held change whose effort the engine refused ends with that cause, as a refused harvest does, and its line never says a message is kept. ✅ `EN15`
- A model or effort change **keeps the conversation**. An engine change writes **a handover** ([`CH46`](204-chats.md)), which the person sees, then starts a fresh conversation from it. **It never waits for the vault**: the Hub keeps the talk, and harvests it once the chat is open again, as background work on the new setup. A chat set to **never harvest** ([`HV05`](104-harvest.md)) is not harvested after it, and its handover says nothing about saving the talk. **If** that harvest fails, the chat says so once and the talk stays due for the next harvest. **If** nobody has written in the chat, it changes at once, with no handover and no line. **If** the handover fails, it starts from the recent history alone ([`MS11`](201-message.md)). Only a move to or from the fallback (`EN32`) stays where it is when its handover fails. While a chat waits for its change, the Board's chat list says **Switching** and to which preset. **When** the chat's old setup cannot run, such as when its plan ran out, the **new setup** writes the handover from the recent history, never the setup that cannot run, so a used-up plan never blocks the change. A refused handover keeps the change pending and says why in that chat, using the setup it tried; the same cause is said once while the change waits. ✅ `EN22`
- The Hub **never switches** an engine or a model by itself, except to the person's own fallback setup (`EN32`) and to the default a chat follows (`EN37`), for a chat, a worker or a council seat. **If** a chat's setup no longer matches what was approved, the chat **waits and says why**. ⚠️ `EN12`
- Each person may set **one fallback preset**, another preset the household has, off by default. **While** the plan a chat runs on is used up ([`LG14`](208-logins-and-usage.md)), each of that person's chats on the plan runs on the fallback, and goes **back by itself** when the plan resets. **Each person gets one line** when their chats move to the fallback and **one line** when they move back, each naming the chats ([`X35`](000-everywhere.md)), never one line per chat. The switch keeps the conversation when the engine stays the same, and runs the steps of `EN22` when it changes. Workers and council seats on the used-up plan run on it too ([`WK36`](209-workers.md) [`CO44`](210-councils.md)). The fallback is a setup the household already has, so it is no new charge ([`X08`](000-everywhere.md)). ✅ `EN32`
- An answer from **another model** than the preset's is refused and never posted. A model named by a short name, such as "opus", covers **every version** of that model, so a new version is no other model: it gets one Board line, as a new engine version does (`EN21`). ✅ `EN28`
- A chat's agent has **full access** on every engine: it reads, writes, runs and connects to whatever the Hub's account on its machine can, SSH included. There is **no sandbox**, no list of allowed hosts or folders, and no setting that limits it. ✅ `EN29`
- No Bun program of the Hub's own (the launch gate, the Hub's server and a tool's proxy that an engine starts, Core's gate and Core, and an update's lease holder) loads a Bun configuration or environment file from the folder it starts in, and the Hub finds programs through absolute PATH entries only. ⚠️ `EN29`

## What if the engine program is missing or new?

- **If** a chat's engine is missing on its machine, the chat waits, and the Board says which engine is missing. The install offer is in [`IH`](200-install-hub.md). ⚠️ `EN20`
- **When** a machine has a new engine version, chats **keep running** on it. The Board gets one line, and no chat does. The machine then uses the effort lists and refusals of the new version only, so the new version judges each effort again on its next run, and a kept-running chat the older version refused starts again with no message (`EN25`). ✅ `EN21`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| A change asked in the chat | Change {chat} to {parts}? Buttons **✅ Approve** **❌ Withdraw** | `EN15` [`AP13`](212-approve.md) |
| A copy asked in the chat | Create preset {preset} and switch {chat} to it? Buttons **✅ Approve** **❌ Withdraw** | `EN34` [`AP13`](212-approve.md) |
| A copy's name | {preset} ({difference}), the difference as {model} · {effort} effort · compaction {compaction} | `EN34` |
| To the chat's agent, the presets that fit | Presets that fit: {presets}. Offer them to the person, then ask for the one they pick by its name. | `EN34` |
| Board, a preset unused, for information | {preset}: no chat has used it in 30 days. Nothing to do. Remove it under AI presets if nobody needs it. Named on Status as {preset} · unused for 30 days | `EN35` |
| Board, a preset's card | Made by {person} · Made {date} | `EN34` |
| A change applied | Setup of {chat} changed: {parts}. It applies from the chat's next reply. | `EN15` |
| Parts of a change ✅ | effort {effort} · model {model} · engine {engine} {model}, effort {effort}, in a fresh conversation | `EN22` |
| An engine change waiting on a refusal | The change to {chat} is waiting: {reason} | `EN22` `EN32` |
| An engine change, the handover | the "Compacted from a handover" line of [`CH46`](204-chats.md) | `EN22` |
| Removing a preset refused ✅ | {preset} is not removed: {uses} still use it. Change them first. | `EN27` |
| A change refused | Could not update {chat}: {reason}. | `EN15` |
| An effort its engine did not list, as a setup or a change is saved ({reason} of "Not added" or of a change refused) | its engine does not take the effort {effort} for model {model}. It takes {efforts} | `EN25` |
| Efforts the chat offers, none listed yet | none listed by its engine yet, which judges an effort asked for on the next reply | `EN15` `EN25` |
| New chat, no default | no setup is set for new chats | `EN09` |
| New chat, wrong machine | the agent preset {preset} cannot run on {machine}, because its ChatGPT login is not set up there | `EN17` |
| Setup changed since approval, ⚠️ [`X22`](000-everywhere.md) | {name} is not started: it runs on {engine}, but its setup now names {other}. Set {name} back to {engine} on its Board page, or ask in another of your chats. Restarting it does not change its engine. Its jobs and harvests still run. | `EN12` |
| Fallback on ✅ | {provider} plan is used up until {reset}. Until then {chats} run on {fallback}. | `EN32` |
| Fallback off ✅ | Your plan for {provider} is back. Messages in {chats} run on their chat's own setup again. | `EN32` |
| Board, an effort its engine refused | {preset}: its engine does not take the effort {effort} for model {model}. {fix} Your message is kept. Under it: Change the preset's effort in Settings > AI presets. ({fix} as in [`MS15`](201-message.md), never offering the refused effort. "Your message is kept." only on a chat's line, whose message waits; a worker's, a compact's or another run's line ends with {fix}) | `EN25` |
| Board, new model version ✅ | Chats on {preset} now run on {model} {version}. They keep running on it. | `EN28` |
| Board, new version | Chats on {machine} now run on {engine} {version}. The Hub has not been tried on this version yet; the chats keep running on it. | `EN21` |

<details><summary>Why a chat's engine does not start (part of the fixed list)</summary>

Claude Code is not installed on its machine · Codex is not signed in on its machine · turns on built-in helper agents, which the Hub does not allow · its setup changed since it was approved · its engine does not take the effort {effort} for model {model} · its model provider refused the key; set the key again on the Board · the vault and Hub tools failed to start, so the message never reached the model · the engine runs another model than its setup names · its model or provider is set up in a way its engine does not accept · its permissions cannot be given to its engine · the agent took too long to start · engine closed unexpectedly

</details>

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Preset | One agent setup, the whole agent of a chat: engine, model, provider, effort, who pays, the login or key it uses, and its compaction. | the one the person chose at the install ([`X13`](000-everywhere.md)), and any the household adds | install, Board |
| Compaction | When the Hub compacts the chats on the preset by itself ([`CH49`](204-chats.md)). Part of the ID when set. | none: the household's Compacting | each preset, Board |
| Made by, made | Who made the preset, when a chat made it, and when it was made (`EN34`). Nobody sets it. | the person who asked for the copy; the time it was saved | none |
| Room | How many tokens the preset's model reads at once. A chat's history ([`MS11`](201-message.md)) and its compaction ([`CH49`](204-chats.md)) count from it. It is editable for an existing preset on the Board and is not part of the preset's ID. | 200,000 | each preset, Board |
| Description | One line that says what a preset is, for example "Claude Opus on the Claude plan". The Board calls it the name. | added on the Board: a name made from the choices, which the person may change; otherwise none: the preset is named by its engine and model | each preset, Board |
| Models offered | The models a chat on a Claude Code preset may pick. | added on the Board: every Claude Code short name in the text catalogue; otherwise only the preset's own model | each preset, Board |
| Sees images | Whether the preset's model sees images, so a chat on it gets a photo as a file ([`VN20`](203-voice-photos.md)). Nobody sets it: Claude and Codex models do, and an OpenRouter model does when OpenRouter's list says so, read as the preset is saved. | by the model | none |
| Setup for new chats | The preset this person's new chats and councils use when they name none. | none: the household's default for them | each person, Board Settings |
| Machine | The machine that goes with the setup for new chats. | the household's machine | each person, Board Settings |
| Fallback setup ✅ | The setup this person's chats, workers and council seats run on while their plan is used up (`EN32`). | none: off | each person, Board Settings |
| A chat's preset | What one chat runs on, its only agent choice. | what it was made with | each chat; changed by asking the chat or on its Board page |

## Acceptance tests

The build turns each of these into an automated test.

- Ask a chat "what model and effort do you run on?". The answer matches the chat's page on the Board.
- Ask a chat on a medium-effort preset to use high effort, with no high-effort preset there. One question offers "{preset} (high effort)"; Approve makes it, records who asked, and the chat's next reply runs on it, with the conversation going on.
- Add a high-effort copy of a chat's preset, then ask the chat for high effort. The chat offers that preset, and no copy is made.
- Update a Hub whose chat had its own effort: the chat runs on the preset with that effort, made where none was, keeps its conversation, and nothing is posted.
- Leave a preset with no chat turn on it for 30 days: Status shows it under For information. A turn on it clears the warning.
- Let a chat's plan run out, then open the chat's Board page and change its setup to a key. The chat's next message is answered on the key, with no wait for the plan.
- In a chat on Claude Code, give a budget, then ask to switch to Codex before any harvest ran. Within a minute the chat shows its handover and answers on Codex what the budget is. The note with the budget appears in the vault a little later.
- Name a preset in a saved council, then try to remove the preset on the Board. The removal is refused and names the council.
- Use up a chat's Claude plan, then change it on its Board page to MiniMax on a key while the person's harvest model is on the same plan: the handover is written on MiniMax, the chat answers there, and the harvest runs on MiniMax afterwards.
- Set a fallback setup, give the person 3 chats on one plan, and use up the plan: every one of those chats answers on the fallback, and the person gets one line that names all 3. When the plan resets, they go back, with one more line that names them.
- Let the engine report a newer version of the preset's short-named model: answers are posted, and the Board has one line.
- On each engine, keep a chat running and send it 3 messages: one engine process answers all 3. Kill it: it starts again at once, and the next answer still knows the conversation. 🔲
- Set another person's default to a per-token setup. Their new chats and councils use it, never yours.

<details><summary>Retired rules</summary>

- Hard model IDs → names as the engine takes them (16 Sep)
- Codex only if the ChatGPT plan stays → Codex on each machine's own ChatGPT login (4 Oct)
- Codex on one machine only → on every machine that holds the login (5 Oct)
- Chinese models through a Claude Code route → through OpenCode (2 Oct)
- OpenCode in its own box per chat → no sandbox (6 Oct)
- Claude Code's and Codex's own shell sandbox, and the Hub's home denied to every engine → full access on every engine, `EN29` (15 Dec)
- One household default for every person → a default per person (7 Oct)
- Removing a used preset refuses the whole settings file → the removal is refused on the Board, `EN27` (29 Oct)
- Codex runs on a ChatGPT plan only → also on a key its preset names, `EN02` (7 Nov)
- A setup change is asked only in the chat → also on the chat's Board page, `EN15` (7 Nov)
- An engine change starts a new conversation with the recent history → a harvest and a handover first, `EN22` (7 Nov)
- Removing a preset is refused while a chat uses it → while anything names it, `EN27` (7 Nov)
- The Board shows each chat's model, version, effort and MCP servers, `EN14` → [`BD29`](218-the-board.md) [`BD35`](218-the-board.md) [`BD37`](218-the-board.md) (29 Nov)
- A chat asked for a change names what its preset offers, `EN30` → part of `EN15` (29 Nov)
- The Board line for a fixed Claude Code version → removed (29 Nov)
- An engine change while the old setup cannot run harvests on the person's harvest model → on the new setup, so a used-up plan never blocks it, `EN22` (29 Nov)
- An answer from a newer version of the named model counted as another model → a short name covers every version, `EN28` (29 Nov)
- Every chat on a used-up plan is changed by hand → an optional fallback setup per person, `EN32` (29 Nov)
- The fallback posts one line in each chat as it moves and as it comes back → one line per person each way, naming the chats, [`X35`](000-everywhere.md) `EN32` (29 Nov)
- Only chats move to the fallback → workers and council seats on the used-up plan too, `EN12` `EN32` [`WK36`](209-workers.md) [`CO44`](210-councils.md) (29 Nov)
- A model's room was not set anywhere → the preset's **Room** setting, 200,000 by default, `MS11` `CH49` (30 Nov)
- The fallback lines said the chats run on the fallback → they say the messages in those chats do, `EN32` (4 Dec)
- An effort missing from the efforts the engine listed for its model is refused by name, at a message, a setup change and a new setup → refused only when the engine itself refuses it; the listed efforts are the Board's choices, `EN25` (4 Dec)
- A worker or seat whose effort the engine refused was told its session was interrupted → a worker ends with a report naming the effort setting to change, and a seat names the engine's refusal, `EN25` (5 Dec)
- The Board and the chat offered a fixed list of efforts per engine, and a listed effort list refused nothing at a save → only the efforts the engine listed are offered, and a save of an effort outside that list is refused in the engine's terms; Claude Code's "Unknown --effort value" warning is its refusal, `EN25` `EN15` (6 Dec)
- A compact held on a refused effort said a message was kept, and a harvest's first effort refusal said only that it did not save → both name the effort and what the engine takes, `EN25` (6 Dec)
- A list of efforts stored from an older engine version kept refusing, at a save, an effort a newer version may take → a new engine version on a machine drops the lists stored for that engine's models and ends the hold of the refusals recorded before it, `EN25` `EN21` (6 Dec)
- A new engine version dropped every household list, and one machine's list or refusal held every machine → lists and refusals are kept per engine version and each machine uses its own version's; a kept-running chat restarts on a new version with no message; an effort name is 1 to 32 letters, digits, "-" or "_"; a worker is sent to where its effort was chosen, `EN25` `EN21` (7 Dec)
- Remove showed only on an unused preset → it shows on every preset but the household default and moves what uses it there, `EN27` (16 Dec)
- An engine change waited for a harvest, and a failed one stopped it → the handover and the change come first and the harvest runs afterwards with the chat open, and an empty chat changes at once, `EN22` (16 Dec)
- A change asked in the chat is made at once → it waits for Approve, and the Board page change is made at once, `EN15` [`AP13`](212-approve.md) (19 Dec)
- An engine change's talk is harvested afterwards in every chat → not in a chat set to never harvest, `EN22` [`HV05`](104-harvest.md) (20 Dec)
- A chat picks a model its preset offers and has an effort and a compaction of its own → a chat runs its preset whole; another model or effort is a preset that fits or a copy made with one Approve, and an older Hub's chats move to such a preset as it updates, `EN03` `EN15` `EN26` `EN34` (22 Dec)
- A person's default names a model of its own → the default preset's own model, `EN07` (22 Dec)
- The household default's card has no Remove → Remove on every card; on the household default it is refused with what to do first, `EN27` (22 Dec)

</details>
