# What a chat shows while it works

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- While a chat answers, it shows **typing**. `PC01`
- One **status card**, a small line under the person's message, shows **what the chat does right now**. It is edited in place, never posted twice. `PC02` `PC04`
- The card says **done** only after the answer has landed. `PC08`
- Every status card has a **Stop** button that stops every process in the running turn's process group or carrying its launch marker. `PC30`
- On the Board a person chooses, for all chats or for one: the **card or a reaction** while it works, and what stays **under the reply**: nothing, one line or every step. `PC10` `PC12`
- A **card detail** level sets how much the card says: Time only, Current step, Current step with details, Every step or **Everything**. `PC17`
- **Quiet hours** never hold the card of a person's own message: it comes with the answer. `PC29`

Words on this page:
- **Turn**: one message in, one answer out.
- **Status card**: the line the Hub posts under a person's message and edits while the turn runs.
- **Step**: one real action of the model, such as reading a file or running a command, as its engine reports it.
- **Global default**: the choice on the Board's Settings page. A chat follows it unless the chat has its own choice.

```mermaid
flowchart TD
  PC01["`The turn starts: the chat shows **typing**`"] --> PC10{"`Is **Hourglass emoji** chosen for this chat?`"}
  PC10 -- no --> PC03["`A **status card** appears under the message`"]
  PC10 -- yes --> PC11["`**⏳** on the message, or a ⏳ message of its own on Telegram`"]
  PC11 --> PC27{"`Is there a **wait with a reason**, a **stopped turn** or a **lost session**?`"}
  PC27 -- yes --> PC03
  PC27 -- "no, the answer landed" --> PC12r["`What **After the reply** says: nothing, one line, or that line with the steps`"]
  PC03 --> PC04["`Each **real step** edits the card`"]
  PC04 --> PC16{"`Did the turn **stop**, or is the answer **not delivered**?`"}
  PC16 -- yes --> PC16b["`The **whole card** stays, with a **bold lead**`"]
  PC16 -- "no, the answer landed" --> PC12{"`What does **After the reply** say?`"}
  PC12 -- Every step --> PC12b["`**done · time · tool calls**, with every step under it`"]
  PC12 -- One line --> PC13["`**done · time · tool calls**`"]
  PC12 -- Nothing --> PC12d["`The card is **deleted** once its done line has landed`"]
```

> [!warning] Not true yet
> - `PC03` `PC07` `PC17` `PC24` `PC26` `PC27`: their clauses marked ⚠️ have tagged tests but are not verified in full.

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
- A routine change edits the card at most once per **edit pace** (10 s by default). A change of state edits it immediately. ✅ `PC05`
- **If** no step comes for the **idle time** (2 minutes by default), the card adds "idle {ago}". ⚠️ `PC07`
- The card is a **small grey line** on Discord and an **italic line** on Telegram, which has no grey. A stopped turn or an undelivered answer gets a **bold lead** on both. ⚠️ `PC26`
- **During** the person's quiet hours ([`X26`](000-everywhere.md)), the status card of a message the person just sent comes through with it, as part of the answer. So does the ⏳ of Reaction only, and the whole card of a stopped turn or an undelivered answer (`PC16`). Quiet hours hold only what the person did not ask for. ✅ `PC29`
- Every status card has a **Stop** button while its turn runs. A press **stops the running turn from outside**: every process in its **process group** or carrying its launch marker, because the Hub starts each engine run in a group of its own. A program that leaves both, such as a daemon that clears its environment, is outside it. Stop and the startup deadline are armed as soon as the process starts, before recording its PID or waiting for a handshake or lookup; a slow store never disables them. The engine is held behind a private launch gate until its process-group record commits; if the Hub dies before that commit, the gate exits without running the engine. The gate runs from a Hub-owned folder with Bun configuration and environment-file loading disabled. The engine starts in its working folder with the normal SIGPIPE disposition; the Bun servers it starts there read no Bun configuration or environment file from it ([`EN29`](207-engines-and-presets.md)). A positive spawn acknowledgment confirms startup. A gate exit before the spawn attempt, or an explicit spawn failure, means the engine did not start. If the gate dies during the attempt before acknowledging its result, the Hub keeps the input possibly handed over, so it cannot resend a message the engine may have received. Any launch refusal uses a path-free Hub line. Stop sends **TERM** to the whole group, allows **500 ms** for cleanup, then sends **KILL** to anything left and waits for it to end. The same cleanup runs on a per-message turn's end, an engine exit, a timeout and a Hub shutdown. The Hub also sweeps the inherited launch marker for children that leave the group, and saves that marker so startup recovery performs the same sweep. A committed Stop, on the card or on the chat's Board page, survives a Hub restart: it stops a recovered turn, including one using a kept session, and a turn whose end was never written counts as stopped on request. Each conversation lookup has its own marker, so its cleanup does not end the session it inspects. The turn is then a turn **stopped by user** ([`CT06`](206-cut-off-turn.md)): it **never carries on by itself**. With **Hourglass emoji** there is no card, so Stop is on the chat's Board page ([`BD59`](218-the-board.md)). ✅ `PC30`
- What the card says while a message waits: the page [`MS`](201-message.md). While a voice note is fetched or transcribed: the page [`VN`](203-voice-photos.md).

## What happens when the answer lands?

- The card says **done** only after the platform has taken every part of the answer. ✅ `PC08`
- The answer never waits for the card. ✅ `PC09`
- The one line reads **"done · {time} · {count} tool calls"**. With no tool call, the count is left out. ✅ `PC13`

## What can a person choose?

- **Progress in chat**: **Status card** (the default) or **Hourglass emoji**. ✅ `PC10`
- **Hourglass emoji** puts **⏳** on the person's message on Discord. On Telegram it posts a message that is just ⏳, and deletes it after the answer. ✅ `PC11`
- **After the reply**: **Nothing**, which deletes the card once its done line has landed, **One line** (the default), or **Every step**, the one line with every step under it. It has its own level and does not depend on what showed while it worked: after a ⏳, the steps are posted as a new message, **without a sound**, because the reply has just made one. **Current step with details** and **Everything** work here too, and are offered only where one of them is already chosen. ✅ `PC12`
- A household from a Hub that had **Keep it** goes on seeing what it saw: a card kept at Current step with details, Every step or Everything keeps that level after the reply, and any other keeps the one line. The change is made **once**, for the household and for each chat with a choice of its own. ✅ `PC12`
- A **stopped turn** and an **undelivered answer** always show the whole card, whatever the choice. ✅ `PC16`
- **Status card detail**: **Time only**, **Current step** (the default), **Current step with details**, **Every step** or **Everything**, as in the table below. **Everything** shows every event the engine reports, one line each, with nothing merged or shortened. ⚠️ `PC17`
- **Current step with details** shows the real command, search or file. Links and anything shaped like a token are removed first. ✅ `PC18`
- **Every step** keeps **every step** as its own line. **When** Every step or Everything holds more than fits in 1 message, the card keeps the **newest** steps, with "… {count} earlier steps" above them. The heading is shortened too when needed, including a long note name or wait reason. The card never spills into a second message. ✅ `PC19`
- The Board's **Settings** page sets the **global default**. A chat's page can set **its own** choice, or follow the default. The Mac app asks the three choices as two questions, **While working** and **After the reply**, with a preview of one reply under them ([`MA24`](223-mac-app.md)). ✅ `PC20`
- A new choice works **from the card's next update**, also for an answer already running, with no restart. A detail level changed during a turn shows on the next edit, and an After the reply choice changed during a turn decides what is left when the answer lands. ✅ `PC21`
- Every choice and every detail level works in **every chat**. Nothing is held back by whose chat it is. ⚠️ `PC24`
- With Reaction only, the card still shows for a wait with a reason, a stopped turn or a lost session. ⚠️ `PC27`
- A council's card: the page [`CO`](210-councils.md). When a turn was cut off, the chat asks with **Carry on** and **Leave it**: the page [`CT`](206-cut-off-turn.md).

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Time only, working | working · 40s | `PC17` |
| Current step, a step | running shell command · 1m 10s (also: reading a file, editing a file, writing a file, searching the vault, reading vault note {note}, saving to the vault, looking at recent vault changes, undoing a vault change, searching files, using the web, updating its plan, using a tool, writing a reply) | `PC17` |
| Current step with details, a step | running shell command · 1m 10s, and under it ↳ the command | `PC18` |
| Every step, each step | • running shell command, with the command | `PC19` |
| Everything, each event ⚠️ | • every engine event in full, one line each | `PC17` |
| Every step, card full | … {count} earlier steps | `PC19` |
| No step for the idle time | {step} · 26m · idle 9m | `PC07` |
| Done, one line | done · 1m 10s · 3 tool calls | `PC13` |
| While the turn runs | button **Stop** | `PC30` |
| Done, Every step after the reply | done · 1m 10s · 3 tool calls, and under it one line a step: • running shell command, with the command | `PC12` |
| Reaction only, Telegram | ⏳ (a message of its own, deleted after the answer) | `PC11` |
| Turn stopped ([`CT`](206-cut-off-turn.md)) | **Interrupted.** {cause}. Pick what to do next below. | `PC16` |
| Turn over, outcome unknown ([`CT`](206-cut-off-turn.md)) | **No longer active.** The outcome is not confirmed here · {time} | `PC16` |
| Session gone ([`CT`](206-cut-off-turn.md)) | **not running right now** · waiting to be picked up again · {time} | `PC16` |
| Carrying on ([`CT`](206-cut-off-turn.md)) | continuation authorized · starts when it can | `PC02` |
| Reply not delivered | **Answer not delivered yet.** Still trying · {time} | [`MS21`](201-message.md) |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Progress in chat | Whether a working chat shows the status card or only a ⏳. | Status card | Board: Settings for all chats, a chat's page for one |
| After the reply | What stays under the reply: nothing, one line, or every step. | One line | Board: Settings for all chats, a chat's page for one |
| Status card detail | How much detail to show for each step on the status card. | Current step | Board: Settings for all chats, a chat's page for one |
| Update status card every | The least time between two routine edits of a card. | 10 s | Board |
| Show idle time after ⚠️ | How long without a step before the card says when the last step came (`PC07`). | 2 minutes | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Ask a chat for **something slow**, such as a web search: the card shows each step, then **done** with the time.
- Set **Hourglass emoji** for one chat on the Board: the next message gets ⏳ and no card, then one line after the answer.
- Choose Hourglass emoji and **Every step** after the reply: the reply comes with its sound, then the steps under it without one.
- Set **Every step** and ask for 3 searches: the card lists each one on its own line.
- Ask a chat for something slow, and switch Card detail from Current step to Current step with details on the Board while it works: the card's next update shows the real command.
- Set quiet hours that start now and ask a chat for something slow: the card shows each step and the answer comes, with no wait for quiet hours to end. Make the answer fail to post: the card with the bold lead shows too.
- Ask a chat to run a command that sleeps for an hour, and press **Stop** on its card: the command and the turn end, the card shows the stopped turn, and the chat asks before anything runs again.

<details><summary>Retired rules</summary>

- Hub lines with a visible prefix → small grey lines with no prefix (4 Oct)
- A turn under way keeps the choices it started with → a new choice works from the card's next update, `PC21` (7 Nov)
- Trimmed to behaviour: the Board panel's descriptions, preview and their lines → left to the design, `PC22` `PC23`; how the running time is written, `PC06`; typing within 1 to 2 s → `PC01` and [`MS29`](201-message.md), `PC28`; the same card after a restart → `PC02`, `PC25`; Remove after the done line and Reaction only with Keep it → `PC12`, `PC14` `PC15`; how often typing is renewed and the Hub tick setting (29 Nov)
- Status card after reply, with Keep it (the default), Shrink to one line and Remove it → After the reply, a level of its own, `PC12` (23 Dec)

</details>
