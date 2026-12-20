# Move a chat to another machine

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

> [!note] Out of scope for now
> Moving a chat is in the backlog. Nothing on this page is built.

## In one minute

- A person moves a chat to another of the household's **Mac or Linux machines** by **asking in words**, in that chat or in General. The request is the permission. `MV01` `MV02` `MV03` `MV04`
- The chat keeps its **channel and its whole history**. Before it leaves, what it learned and **the files it made** are **saved to the vault**, and it writes a **handoff** that the person approves **within an hour**. `MV09` `MV10` `MV11` `MV37` `MV39`
- On the new machine a **fresh session** reads the handoff and the chat's recent history. The engine's own files are **not carried**, and the old machine removes them after the first answer on the new one. `MV12` `MV13` `MV36`
- The answer the chat is working on **finishes first**. Messages sent during the move are **kept** and answered on the new machine. `MV20` `MV22`
- **If** the new machine is **not in touch**, the move waits for it. **If** it lacks the chat's **engine program**, the chat stays where it is and the Hub offers to install it. `MV27` `MV29`
- **If** the vault **sync fails**, the chat is not moved. While **nothing runs** for the chat on the new machine, a person can **cancel** the move with **Cancel** on the Board, or in words. `MV19` `MV32` `MV34`
- A chat whose machine was **retired as gone** moves **without it**, from the vault as last synced. What that machine had not synced is lost, and the line says so. `MV40`

Words on this page:
- **Old machine**: the machine that runs the chat before the move. **New machine**: the one it moves to. Either one can be the main machine or an added machine ([`IH`](200-install-hub.md)).
- **Session**: the engine process that answers a chat. A **fresh** session starts with no memory of the chat ([`MS`](201-message.md)).
- **Engine program**: Claude Code, Codex or OpenCode, installed on a machine.
- **Engine's saved conversation**: the files an engine keeps on its machine so that a session can continue where it stopped.
- **The chat's own files**: what the engine wrote in the chat's folder on that machine, such as plans and to-do lists.
- **Harvest**: saving what a chat learned into the person's vault ([`HV`](104-harvest.md)).
- **Handoff**: a short message the chat writes for its fresh session on the new machine: what it is working on, what is still open, and the details that matter.
- **Held**: a held chat takes no new message. Its messages wait and are kept.
- **Retired as gone**: an added machine the household removed because it will not come back, such as a laptop that died ([`IH33`](200-install-hub.md)).
- **Sync round**: one run of a machine's sync over its vault copies ([`SY`](213-vault-sync.md)).

```mermaid
flowchart TD
  MV02["`A person **asks in words** to move a chat`"] --> MV06{"`Did the person name **one of the household's machines**?`"}
  MV06 -- no --> MV06b["`The chat **asks which machine**. Nothing moves`"]
  MV06 -- yes --> MV07{"`Does the chat **already run** there?`"}
  MV07 -- yes --> MV07b["`It **says so**. Nothing changes`"]
  MV07 -- no --> MV29{"`Does that machine have the chat's **engine program**?`"}
  MV29 -- no --> MV29b["`The chat **keeps working** where it is. The hub **offers to install** the program, after a yes`"] --> MV29
  MV29 -- yes --> MV40{"`Was the old machine **retired as gone**?`"}
  MV40 -- yes --> MV40b["`**No harvest** there. The handoff is written from the chat's **history in the database**. The line says what was **not synced** is lost`"] --> MV11
  MV40 -- no --> MV20["`The answer the chat is working on **finishes first**`"]
  MV20 --> MV10{"`Did the **harvest** of the chat and **its files** work?`"}
  MV10 -- no --> STAY["`**Not moved**. The chat stays on the old machine, answers its kept messages there, and says why`"]
  MV10 -- yes --> MV11{"`Did the person press **Approve** on the handoff?`"}
  MV11 -- "no, asked for a change" --> MV11b["`The chat writes **a new handoff**`"] --> MV11
  MV11 -- "no, pressed Withdraw" --> STAY
  MV11 -- "no, the handoff time passed" --> MV39b["`The handoff **loses its buttons** and says it **expired**. The move is **called off**`"] --> STAY
  MV11 -- yes --> MV22["`The chat is **held**. New messages are **kept**`"]
  MV22 --> MV27{"`Is the new machine **in touch** with the hub?`"}
  MV27 -- no --> MV27b["`The move **waits** for it, and says so`"] --> MV27
  MV27 -- yes --> MV19{"`Did the **sync rounds** work?`"}
  MV19 -- no --> STAY
  MV19 -- yes --> MV12["`A **fresh session** on the new machine reads the **handoff** and the **recent history**`"]
  MV12 --> MV25["`**One line**: the chat now runs there. It answers the **kept messages**`"]
  MV32["`While **nothing runs** for the chat on the new machine, a person presses **Cancel** on the Board or **cancels** in words`"] --> STAY
```

> [!warning] Not true yet
> - `MV01` to `MV40` are not built. There is no chat-move workflow or handoff.

## Where does it live, and how do I start it?

- **The Hub** owns moves. imprnt Core plays no part, except the vault: the harvest is Core's ([`HV`](104-harvest.md)), and the vault copies are the sync's ([`SY`](213-vault-sync.md)).
- **The way in** is a person's words in a chat. The chat's model passes the request to the Hub's move tool. No CLI command and no MCP tool moves a chat for a person.
- A move runs between **any two machines** of the household, the main machine and added machines alike, on **Mac or Linux**. 🔲 `MV01`
- A move writes no note of its own. The harvest it runs reports in the chat like any harvest ([`HV13`](104-harvest.md)).

## Who asks for a move?

- **Any person** asks, in plain words, in the chat itself or in another chat such as General, and **names the machine**. General can move itself. 🔲 `MV02`
- **The request is the permission** for the move: no preview and no yes for the move itself ([`X11`](000-everywhere.md)). The one yes is on the handoff (`MV11`). 🔲 `MV03`
- There is **no typed command**. A message such as "/move laptop" is ordinary words to the chat's model. No line tells a person to type a command ([`X03`](000-everywhere.md)). 🔲 `MV04`
- **Only a person's message** moves a chat. The model cites that message, and a message from someone outside the household, from another chat or from a worker never moves one. An agent that thinks a move would help **asks the person** first ([`X11`](000-everywhere.md)). 🔲 `MV05`
- **If** the person names no machine, or a name that is none of the household's machines, the chat **asks which machine**, and nothing moves. The default machine is never used for a move. 🔲 `MV06`
- **If** the chat already runs on that machine, it says so, and nothing changes. 🔲 `MV07`
- **One move at a time** per chat. Asking again for the same machine changes nothing. Asking for another machine while a move is open is refused: the person cancels the first move, then asks again. 🔲 `MV08`

## What moves, and what stays?

- The chat keeps its **channel**, its **name**, its **whole history** and its setup, unless the person asked for another engine (`MV30`). Only the machine that runs it changes. 🔲 `MV09`
- **Before it leaves**, the chat is **harvested** ([`HV`](104-harvest.md)): what it learned is saved to the vault. **If** the harvest fails, the chat is not moved, stays on the old machine, and says why. A chat set to **never harvest** ([`HV05`](104-harvest.md)) moves with no harvest. 🔲 `MV10`
- **The harvest also files the chat's own files** that matter to the person. A made document, such as a PDF or a letter, goes to Documents with the Documents tool ([`DC07`](106-documents.md)). What a draft or a plan holds goes into notes or into the handoff. 🔲 `MV37`
- **Then the chat writes a handoff**: what it is working on, what is still open, and the details a fresh session needs. The handoff **names each of the chat's own files** and where it went (`MV37`). The person approves it with the **Approve** button ([`AP01`](212-approve.md)). **If** the person says what to change instead, the chat writes a new handoff. **Withdraw** on the handoff cancels the move (`MV32`). 🔲 `MV11`
- The handoff works for the **Handoff time** (1 hour), like a delete preview ([`CH60`](204-chats.md)). After that the handoff **loses its buttons** and says it expired ([`AP18`](212-approve.md)), and the move is **called off**: the chat stays on the old machine. A person who still wants it asks for the move again, which starts with a fresh harvest and a new handoff. 🔲 `MV39`
- **On the new machine** the chat starts a **fresh session** on the same engine, which reads the handoff and the chat's recent history ([`MS11`](201-message.md)). 🔲 `MV12`
- The **engine's saved conversation** and **the chat's own files** stay on the old machine. Nothing in one engine's format is carried to another machine. What matters in the chat's own files reaches the new machine through the vault and the handoff (`MV37`). 🔲 `MV13`
- **Logins never move.** Each machine uses its own ([`LG04`](208-logins-and-usage.md)). 🔲 `MV14`
- On the new machine the chat uses **that machine's own** instruction files, settings, tools and engine build. A difference between the two machines never stops a move. 🔲 `MV15`
- **A move carries only the chat** ([`X42`](000-everywhere.md)). A folder the chat worked in is not copied, not checked, and never stops a move. Work on the old machine outside the vault stays there. 🔲 `MV16`

## What about the vaults?

- After the harvest and before the chat starts on the new machine, the old machine runs **one sync round** over the person's vault and their copy of the shared zone ([`SZ`](221-shared-zone.md)), then the new machine runs one too. Every note the chat and its harvest wrote is then on the new machine ([`SY`](213-vault-sync.md)). 🔲 `MV18`
- **If** a round fails, or runs past **10 minutes**, the chat is **not moved**. It stays on the old machine, answers its kept messages there, and the line names the vault and the reason. A move off a machine retired as gone has no old machine to stay on: it waits on the new machine until a round works (`MV40`). A move **never continues** past a failed round. 🔲 `MV19`

## What waits during a move?

- The answer the chat is working on **finishes first**. A move never interrupts a turn. 🔲 `MV20`
- **Until** the person approves the handoff, the chat keeps answering on the old machine. 🔲 `MV21`
- **While held**, the chat takes no new message on the old machine. Messages are kept, the wait line says the chat is moving ([`MS15`](201-message.md)), and they are answered on the new machine, in order, after the move. 🔲 `MV22`
- A held chat's daily harvest is [`HV29`](104-harvest.md). A turn cut off while the move waits is [`CT`](206-cut-off-turn.md), and the move continues once it is settled.
- **When** the move ends, **one line** says the chat now runs on the new machine, in the moved chat and in the chat the move was asked from. 🔲 `MV25`
- The chat's model is **told once**, with its first message on the new machine, that the chat moved and where to. 🔲 `MV26`

## What if a machine is down or lacks the engine?

- **If** the new machine, or the old one before the chat leaves it, is **not in touch** with the Hub, the move **waits** for it, with no time limit. The chat never starts on the new machine while the old one may still run it, and nothing moves to a third machine. While it waits for the new machine, the chat is held and answers nothing on the old one. The line says what the move waits for ([`X04`](000-everywhere.md)). 🔲 `MV27`
- **If** the new machine lacks the chat's **engine program**, the move does not start. The chat keeps working on the old machine, and the Hub offers to **install** the program there, after a yes ([`IH16`](200-install-hub.md)). When the program is installed, the move starts. 🔲 `MV29`
- A person may ask for **another engine** with the move, such as "move it to the laptop, on Codex". That changes the chat's setup, so the chat shows a preview and waits for a yes ([`X08`](000-everywhere.md)). The fresh session then starts on that engine. 🔲 `MV30`

## What if the old machine is gone?

- **When** the old machine was **retired as gone** ([`IH33`](200-install-hub.md)), a person moves its chats as usual, and each move runs **without the old machine**. Nothing waits for it (`MV27`), and the answer it was working on counts as over ([`CT23`](206-cut-off-turn.md)). 🔲 `MV40`
- **No harvest** runs there (`MV10`), and nothing is removed there (`MV36`). The new machine runs its own sync round and uses the vault **as last synced** (`MV18`). The handoff is written from the **chat's history in the Hub's database** and approved as usual (`MV11`), and the line says that anything the old machine **had not synced since {time}** is lost. 🔲 `MV40`

## How does a move fail, and how is it undone?

- **While nothing runs** for the chat on the new machine (`MV34`), a person can **cancel** the move with **Cancel** on the Board ([`BD55`](218-the-board.md)), which needs no agent, so it works while the chat is held and when the moved chat is General, or in words, in the moved chat or in another chat. A cancel asked while a turn is finishing takes effect **when that turn ends**. The chat stays on the old machine, its history is kept, and messages that waited are answered there. A move off a machine retired as gone cannot be cancelled this way, because there is no old machine to go back to (`MV40`). 🔲 `MV32`
- A move can be cancelled **also after its start on the new machine began**, as long as the Hub knows **nothing runs** for the chat there, for example when the engine there keeps failing to start. Once something runs for the chat there, the move can no longer be cancelled. To return, a person asks for a move back, which is a new move, since a move has no Undo line ([`X32`](000-everywhere.md)). 🔲 `MV34`
- **If** a step fails, the move is **on hold**: the line names the reason, and the move continues by itself once the Hub sees that the cause is gone ([`X06`](000-everywhere.md)). Nothing is tried another way. While nothing runs for the chat on the new machine, the person may cancel instead (`MV34`). 🔲 `MV35`
- The old machine keeps the engine's saved conversation and the chat's own files **until the chat's first answer on the new machine is delivered**, then removes them. By then the harvest has filed what matters in them (`MV37`). This removal is one of the Hub's permissions ([`X08`](000-everywhere.md)). A failed or cancelled move loses nothing. 🔲 `MV36`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)), and names machines by their names, never an id.

| When | The line | ID |
|---|---|---|
| The move starts 🔲 | Moving {chat} to {machine}. First this chat and its files are saved to the vault, then a handoff comes for your yes. | `MV10` `MV37` |
| The move starts, old machine gone 🔲 | Moving {chat} from {old machine}, which was retired as lost. Anything {old machine} had not synced since {time} is lost. A handoff written from the chat's history comes for your yes. | `MV40` |
| The handoff 🔲 | Handoff for {machine}: {handoff}. Files: {each file and where it went}. Press Approve within {time} to move with it, or say what to change. Buttons **✅ Approve** **❌ Withdraw** | `MV11` `MV37` `MV39` |
| The handoff expired, edited in place 🔲 | This handoff has expired, and nothing moved. Ask again to move this chat. | `MV39` |
| Board, a move 🔲 | Moving {chat} from {old machine} to {machine}: {stage}. Button **Cancel** | `MV32` [`BD55`](218-the-board.md) |
| A message while held 🔲 | the "Chat moving" line of [`MS15`](201-message.md) | `MV22` |
| The new machine is not in touch 🔲 | Waiting for {machine}: it is not in touch. {chat} is held, and its messages are kept. Nothing moves to another machine. | `MV27` |
| The old machine is not in touch 🔲 | Waiting for {old machine}: it is not in touch, so {chat} cannot leave it yet. Messages are kept. | `MV27` |
| The engine program is missing 🔲 | {program} is missing on {machine}, so {chat} cannot move there yet. It keeps working here. Button **Install** | `MV29` [`IH16`](200-install-hub.md) |
| The harvest failed 🔲 | Not moved, because saving this chat to the vault failed: {reason}. {chat} stays on {old machine}. | `MV10` |
| The sync failed 🔲 | Not moved: {vault} did not sync ({reason}). {chat} stays on {old machine}, and its kept messages are answered there. | `MV19` |
| On hold, while nothing runs for it there 🔲 | The move of {chat} to {machine} is on hold: {reason}. It continues by itself once that is fixed. You can cancel it, and {chat} stays on {old machine}. | `MV34` `MV35` |
| On hold, once something runs for it there 🔲 | The move of {chat} to {machine} is on hold: {reason}. It continues by itself once that is fixed. It can no longer be cancelled. | `MV34` `MV35` |
| Cancelled 🔲 | The move of {chat} to {machine} was cancelled. It stays on {old machine}, its history is kept, and messages that waited are answered there. | `MV32` |
| Too late to cancel 🔲 | It cannot be cancelled now: {chat} already runs on {machine}. | `MV34` |
| Already there 🔲 | {chat} already runs on {machine}. Nothing was changed. | `MV07` |
| Another move is open 🔲 | {chat} is already moving to {machine}, not to {asked}. Cancel that move first. Nothing was changed. | `MV08` |
| Done 🔲 ({on engine} only when the person asked for another engine) | {chat} now runs on {machine}{on engine}, in a fresh session that read the handoff and the recent history. Messages that waited are answered there. | `MV25` `MV30` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Sync wait 🔲 | How long a move waits for one sync round before the chat stays where it is (`MV19`). | 10 minutes | Board |
| Handoff time 🔲 | How long a move's handoff works before it expires (`MV39`). | 1 hour | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Ask a chat on the main machine, in words, to move to an added machine: it is harvested, a handoff comes, and after a press of **Approve** a message sent meanwhile shows the moving line and is answered on the added machine.
- Ask General to move another chat: the same happens, and the done line comes in General and in the moved chat.
- Send "/move laptop" in a chat: no command answers. The chat's model reads it as words.
- Answer the handoff with a change: a new handoff comes, and nothing moves until a press of **Approve**.
- Press **Withdraw** on a handoff: the move is cancelled, and the chat stays on the old machine with its history.
- Stop the added machine and ask to move a chat there: the line says the move waits for that machine. Start the machine again: the chat moves, and the kept messages are answered there.
- Remove the engine program from the added machine and ask to move a chat there: nothing moves, the chat keeps answering where it is, and the Hub offers **Install**.
- Leave a conflict in a note of the person's vault, then ask to move: the chat is not moved, the line names the vault, and the chat answers its kept messages where it is.
- Ask to move, then say "cancel the move" before the chat starts on the new machine: it stays, with its history.
- Give the two machines different instruction files and different engine builds: the move works.
- Ask "move it to the laptop, on Codex": a preview and a yes come first, then the chat answers there on Codex.
- After a move, deliver one answer on the new machine: the old machine holds none of the chat's session files.
- Ask a chat to write a letter as a PDF, then ask to move it: the handoff names the PDF and says it went to Documents, and after the move a chat on the new machine finds it there.
- Let a handoff wait past the Handoff time: its buttons are gone, it says it expired, nothing moves, and a fresh harvest and a new handoff come.
- Move a chat to a machine whose engine fails to start, then press **Cancel** on the move on the Board: the chat stays on the old machine and answers there.
- Move General to another machine and press **Cancel** on the Board while General is held: the move is cancelled with no agent.
- Switch an added machine off, retire it as gone, then ask to move one of its chats: no harvest runs, a handoff written from the history comes, and the line names the time of the last sync.

<details><summary>Retired rules</summary>

- A typed `/move` command, and lines that tell a person to send it → plain words in any chat, `MV04` (6 Oct)
- A move continues when the sync fails → the chat stays, and the sync's cause is fixed, `MV19` (8 Oct)
- A move is refused over uncommitted, untracked or unpushed code → code folders never stop a move, `MV16` (9 Oct)
- The Hub fetches a missing or old code project on a move → never, `MV16` (9 Oct)
- Moves only between matching engine builds → any builds, `MV15` (9 Oct)
- Every file of the chat travels with it → the vault and the handoff carry the chat, `MV13` (10 Oct)
- The engine's saved conversation carried to the new machine → save and continue, `MV12` (10 Oct)
- A move picks another engine when the new machine lacks one → the move waits and the person decides, `MV29` (10 Oct)
- The chat keeps working on the old machine while the new one is down → the move waits for the new machine, `MV27` (29 Sep)
- Moves on hold → this page, `MV` (6 Nov)
- No cancel once the chat starts on the new machine → cancel while nothing runs for it there, `MV34` (7 Nov)
- A handoff approved at any time → it expires after the Handoff time, `MV39` (7 Nov)
- The handoff approved with the approving reaction → the Approve button, and Withdraw cancels the move, `MV11` [`AP01`](212-approve.md) (8 Nov)
- An approval after the Handoff time does nothing and says so → at the Handoff time the handoff loses its buttons and says it expired, `MV39` [`AP18`](212-approve.md) (8 Nov)
- `MV17` a different engine build never stops a move → folded into `MV15` (29 Nov)
- `MV23` `MV24` a held chat's harvest and a cut-off turn during a move → [`HV29`](104-harvest.md) and [`CT`](206-cut-off-turn.md) (29 Nov)
- `MV28` each machine reports its engine programs every 10 minutes, and a move waits for a report → internal, `MV29` decides by the missing program (29 Nov)
- `MV31` the move waits for an old machine that is not in touch → folded into `MV27` (29 Nov)
- `MV33` a cancel during a finishing turn, `MV38` Cancel on the Board → folded into `MV32` (29 Nov)

</details>
