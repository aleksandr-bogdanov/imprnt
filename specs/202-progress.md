# What a chat shows while it works

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- While a chat answers, it shows **typing**. `PC01`
- One **status card**, a small line under the person's message, shows **what the chat does right now**. It is edited in place, never posted twice. `PC02` `PC04`
- The card says **done** only after the answer has landed. `PC08`
- Every status card has a **Stop** button that stops every process in the running turn's process group or carrying its launch marker. `PC30`
- On the Board a person chooses, for all chats or for one: what the card says **while it works**, the current step, that step with details or every step, and what stays **under the reply**: nothing, one line or every step. `PC17` `PC12`
- **Quiet hours** never hold the card of a person's own message: it comes with the answer. `PC29`

Words on this page:
- **Turn**: one message in, one answer out.
- **Status card**: the line the Hub posts under a person's message and edits while the turn runs.
- **Step**: one real action of the model, such as reading a file or running a command, as its engine reports it.
- **Global default**: the choice on the Board's Settings page. A chat follows it unless the chat has its own choice.

```mermaid
flowchart TD
  PC01["`The turn starts: the chat shows **typing**`"] --> PC03["`A **status card** appears under the message`"]
  PC03 --> PC04["`Each **real step** edits the card`"]
  PC04 --> PC16{"`Did the turn **stop**, or is the answer **not delivered**?`"}
  PC16 -- yes --> PC16b["`The **whole card** stays, with a **bold lead**`"]
  PC16 -- "no, the answer landed" --> PC12{"`What does **After the reply** say?`"}
  PC12 -- Every step --> PC12b["`**done · time · tool calls**, with every step under it`"]
  PC12 -- One line --> PC13["`**done · time · tool calls**`"]
  PC12 -- Nothing --> PC12d["`The card is **deleted** once its done line has landed`"]
```

> [!warning] Not true yet
> - `PC03` `PC07` `PC24` `PC26`: their clauses marked ⚠️ have tagged tests but are not verified in full.

## Where does it live, and how do I start it?

- **The Hub** owns all of it: it shows typing, posts and edits the card, and keeps the choices.
- It starts by itself with every turn. Nobody asks for it.
- **The Board** sets the choices, for all chats on its Settings page and for one chat on that chat's page.
- No CLI command and no MCP tool changes these choices.

## What shows while it works?

- **While** a turn is open, the chat shows **typing**, without a gap. It starts **within 1 to 2 s** of the message, because the Hub reads new messages fast ([`MS29`](201-message.md)). ✅ `PC01`
- Each message gets **one card**, edited in place. No second card is posted for the same message, also after a Hub restart. ✅ `PC02`
- **When** a turn starts, the card appears **immediately**. ⚠️ `PC03`
- The card shows the **current step**, taken only from **real events** of the engine. Nothing is invented, and no timer adds a step. ✅ `PC04`
- A step says **what the agent does**, in the same words at every level and on every platform. ✅ `PC17`
  - A **command** is the plain description the agent gave with it. **When** the engine gives none, it is "running a command".
  - **Core's and the Hub's own tools**, and the engine's tools for files and the web, have words of their own.
  - **Any other tool** is "{App}: {what}", made from the name of its server and its own name by one rule, with no list of apps: `update_task` of `whenful` is "Whenful: updating a task". Only a step with no name at all is "using a tool".
- What the agent **says between two steps** is a step too: the first part of its words, in quotes. The Hub posts it nowhere else. The text the agent ends on is **its answer**: it has no line on the card, because the answer is there already. While the turn runs, the newest text gets its line once another step follows it. A turn that ended with no answer keeps its last words. ✅ `PC31`
- A routine change edits the card at most once per **edit pace** (10 s by default). A change of state edits it immediately. ✅ `PC05`
- **If** no step comes for the **idle time** (2 minutes by default), the card adds "idle {ago}". ⚠️ `PC07`
- The card is a **small grey line** on Discord and an **italic line** on Telegram, which has no grey. A stopped turn or an undelivered answer gets a **bold lead** on both. It is posted **without a sound**: the answer makes the one sound of a turn. ⚠️ `PC26`
- **During** the person's quiet hours ([`X26`](000-everywhere.md)), the status card of a message the person just sent comes through with it, as part of the answer. So does the whole card of a stopped turn or an undelivered answer (`PC16`). Quiet hours hold only what the person did not ask for. ✅ `PC29`
- Every status card has a **Stop** button while its turn runs. A press **stops the running turn from outside**: every process in its **process group** or carrying its launch marker, because the Hub starts each engine run in a group of its own. A program that leaves both, such as a daemon that clears its environment, is outside it. Stop and the startup deadline are armed as soon as the process starts, before recording its PID or waiting for a handshake or lookup; a slow store never disables them. The engine is held behind a private launch gate until its process-group record commits; if the Hub dies before that commit, the gate exits without running the engine. The gate runs from a Hub-owned folder with Bun configuration and environment-file loading disabled. The engine starts in its working folder with the normal SIGPIPE disposition; the Bun servers it starts there read no Bun configuration or environment file from it ([`EN29`](207-engines-and-presets.md)). A positive spawn acknowledgment confirms startup. A gate exit before the spawn attempt, or an explicit spawn failure, means the engine did not start. If the gate dies during the attempt before acknowledging its result, the Hub keeps the input possibly handed over, so it cannot resend a message the engine may have received. Any launch refusal uses a path-free Hub line. Stop sends **TERM** to the whole group, allows **500 ms** for cleanup, then sends **KILL** to anything left and waits for it to end. The same cleanup runs on a per-message turn's end, an engine exit, a timeout and a Hub shutdown. The Hub also sweeps the inherited launch marker for children that leave the group, and saves that marker so startup recovery performs the same sweep. A committed Stop, on the card or on the chat's Board page, survives a Hub restart: it stops a recovered turn, including one using a kept session, and a turn whose end was never written counts as stopped on request. Each conversation lookup has its own marker, so its cleanup does not end the session it inspects. The turn is then a turn **stopped by user** ([`CT06`](206-cut-off-turn.md)): it **never carries on by itself**. A Stop pressed **while the turn is still being prepared** ends it the same way, and the chat says it was stopped. Stop is on the chat's Board page too ([`BD59`](218-the-board.md)). ✅ `PC30`
- A message the running turn **read while it worked** ([`MS34`](201-message.md)) has a card that says it is being worked on, with no steps and **no Stop** of its own: the card of the turn's message has them. It says done with the one answer. ✅ `PC34`
- **Messages of one person that wait for the same thing are one line.** The first of them says what it waits for, and how many come after it. Each other one gets its own card once it is the first, or its turn starts. ✅ `PC33`
- What the card says while a message waits: the page [`MS`](201-message.md). While a voice note is fetched or transcribed: the page [`VN`](203-voice-photos.md).

## What happens when the answer lands?

- The card says **done** only after the platform has taken every part of the answer. ✅ `PC08`
- The answer never waits for the card. ✅ `PC09`
- The one line reads **"done · {time} · {count} tool calls"**. With no tool call, the count is left out. ✅ `PC13`

## What can a person choose?

**Progress in chat** is two questions, While working and After the reply. Each offers **the same three answers everywhere**: on the Board's Settings, on a chat's page, in the Mac app, in the API and in the install.

- **While working**: **Current step** (the default), **Current step with details** or **Every step**, as in the table below. ✅ `PC17`
- **After the reply**: **Nothing**, which deletes the card once its done line has landed, **One line** (the default), or **Every step**, the one line with every step under it. It does not depend on what showed while the chat worked. Steps posted anew under a reply that landed before its card come **without a sound**, because the reply has just made one. ✅ `PC12`
- A choice an older Hub offered becomes the one in its place, **once**, for the household and for each chat with a choice of its own. While working, an hourglass and the time alone become Current step, and every engine event becomes Every step. After the reply, any level with steps or details becomes Every step. A card that was kept as it was becomes the one line where it showed the current step or an hourglass, and Every step where it showed more. ✅ `PC12` `PC17`
- A **⏳** an older Hub posted for a turn, on the person's message on Discord or as a message of its own on Telegram, is **cleared** at the next update of that message's card. One the platform no longer lets the bot clear holds up nothing. ✅ `PC11`
- A **stopped turn** and an **undelivered answer** always show the whole card, whatever the choice. ✅ `PC16`
- **Current step with details** adds the search, file, title, name, question or text a tool got, or the command where the agent described none. Files and vault notes show their names without their folders. A vault note or document the agent opens keeps its name even when it is long and contains digits. Links and credentials are removed everywhere. Other text, including commands and the agent's own words, also loses anything shaped like a token. Long text is cut. ✅ `PC18`
- **Every step** has **one line a step**. Steps in a row with the same words are **one line**: what the first was given, and how many more came. The count in the done line stays the number of tool calls. ✅ `PC32`
- **When** the lines of Every step hold more than fits in 1 message, the card keeps the **newest** steps, with "… {count} earlier steps" above them, each step of a folded line counted. The heading is shortened too when needed, including a long note name or wait reason. The card never spills into a second message. ✅ `PC19`
- The Board's **Settings** page sets the **global default**. A chat's page can set **its own** choice, or follow the default. The Mac app shows a preview of one reply under them ([`MA24`](223-mac-app.md)). ✅ `PC20`
- A new choice works **from the card's next update**, also for an answer already running, with no restart. A While working choice changed during a turn shows on the next edit, and an After the reply choice changed during a turn decides what is left when the answer lands. ✅ `PC21`
- Every choice works in **every chat**. Nothing is held back by whose chat it is. ⚠️ `PC24`
- A council's card: the page [`CO`](210-councils.md). When a turn was cut off, the chat asks with **Carry on** and **Leave it**: the page [`CT`](206-cut-off-turn.md).

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Several messages wait for the same thing | waiting · 8m 6s · {reason} · 9 more messages after this one | `PC33` |
| Before the first step, and above Every step | working · 40s | `PC17` |
| A message the running turn read while it worked | working · 40s | `PC34` |
| Current step, a step | reading a file · 1m 10s (also: editing a file, writing a file, searching files, searching the web, reading a web page, updating its plan, searching the vault, reading vault note {note}, saving to the vault) | `PC17` |
| Current step, a command | {the agent's description of it} · 1m 10s, or running a command · 1m 10s | `PC17` |
| Current step, another app's tool | Whenful: updating a task · 1m 10s | `PC17` |
| Current step with details, a step | reading a file · 1m 10s, and under it ↳ garden.md | `PC18` |
| Every step, each step | • Whenful: updating a task: Water the plants | `PC19` |
| Every step, words between steps | • "{the first part of them}" | `PC31` |
| Every step, the same step in a row | • Whenful: updating a task: Water the plants and 5 more, or • updating its plan, 3 times | `PC32` |
| Every step, card full | … {count} earlier steps | `PC19` |
| No step for the idle time | {step} · 26m · idle 9m | `PC07` |
| Done, one line | done · 1m 10s · 3 tool calls | `PC13` |
| While the turn runs | button **Stop** | `PC30` |
| Done, Every step after the reply | done · 1m 10s · 3 tool calls, and under it one line a step: • reading a file: garden.md | `PC12` |
| Turn stopped ([`CT`](206-cut-off-turn.md)) | **Stopped.** Choose below. Or **Stopped** because {broke}. Choose below. Or **Stopped** because the chat was archived. | `PC16` |
| Turn over, outcome unknown ([`CT`](206-cut-off-turn.md)) | **No longer active.** The outcome is not confirmed here · {time} | `PC16` |
| Session gone ([`CT`](206-cut-off-turn.md)) | **not running right now** · waiting to be picked up again · {time} | `PC16` |
| Carrying on ([`CT`](206-cut-off-turn.md)) | continuation authorized · starts when it can | `PC02` |
| Reply not delivered | **Answer not delivered yet.** Still trying · {time} | [`MS21`](201-message.md) |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| While working | What the status card shows while the AI works: the current step, that step with details, or every step. | Current step | Board: Settings for all chats, a chat's page for one |
| After the reply | What stays under the reply: nothing, one line, or every step. | One line | Board: Settings for all chats, a chat's page for one |
| Update status card every | The least time between two routine edits of a card. | 10 s | Board |
| Show idle time after ⚠️ | How long without a step before the card says when the last step came (`PC07`). | 2 minutes | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Ask a chat for **something slow**, such as a web search: the card shows each step, then **done** with the time.
- Update a Hub whose chat shows ⏳ for a running turn: the ⏳ goes, and the chat shows the current step from then on.
- Choose **Every step** after the reply: the done line stays with every step of the turn under it.
- Set **Every step** and ask for a file, 3 searches in a row and a command: the card has one line for each kind, and the searches' line says "and 2 more".
- Let the agent say something, run a command and then answer: its first words are on the card in quotes, and the answer is not.
- Ask a chat for something slow, and switch While working from Current step to Current step with details on the Board while it works: the card's next update shows the real command.
- Set quiet hours that start now and ask a chat for something slow: the card shows each step and the answer comes, with no wait for quiet hours to end. Make the answer fail to post: the card with the bold lead shows too.
- Ask a chat to run a command that sleeps for an hour, and press **Stop** on its card: the command and the turn end, the card shows the stopped turn, and the chat asks before anything runs again.

<details><summary>Retired rules</summary>

- Hub lines with a visible prefix → small grey lines with no prefix (4 Oct)
- A turn under way keeps the choices it started with → a new choice works from the card's next update, `PC21` (7 Nov)
- Trimmed to behaviour: the Board panel's descriptions, preview and their lines → left to the design, `PC22` `PC23`; how the running time is written, `PC06`; typing within 1 to 2 s → `PC01` and [`MS29`](201-message.md), `PC28`; the same card after a restart → `PC02`, `PC25`; Remove after the done line and Reaction only with Keep it → `PC12`, `PC14` `PC15`; how often typing is renewed and the Hub tick setting (29 Nov)
- Status card after reply, with Keep it (the default), Shrink to one line and Remove it → After the reply, a level of its own, `PC12` (23 Dec)
- Progress in chat as Status card or Hourglass emoji, `PC10`, and the card that Hourglass emoji still showed for a wait or a stopped turn, `PC27` → every chat shows the status card, `PC17` (23 Dec)
- Status card detail with Time only and Everything beside the three levels → While working, with Current step, Current step with details and Every step, `PC17` (23 Dec)
- After the reply with Current step with details and Everything where already chosen → Nothing, One line and Every step everywhere, `PC12` (23 Dec)
- One line for each step under Every step, `PC19`; "using a tool" for another app's tool and "writing a reply" for any text, `PC17` → the same steps in a row fold, `PC32`; the app and what it does, `PC17`; the words themselves, and none for the answer, `PC31` (23 Dec)

</details>
