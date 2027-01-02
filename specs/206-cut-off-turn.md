# A cut-off turn

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A **turn** is one answer of a chat's agent to one message. A turn is **cut off** when it ends with no answer. Causes: a restart of the Hub or the machine, a dead engine, no memory, no database, or a stop. An update waits for running turns first ([`IH29`](200-install-hub.md)). `CT04` `CT09`
- The original message is **never sent to the model again**. `CT03`
- **If** the turn only **read, searched or planned**, it **carries on by itself**, and one chat line says what broke. A turn the person **stopped** never carries on by itself. `CT04`
- **If** it **may have changed files or sent something**, the chat **asks, with two buttons**: **Carry on** and **Leave it** ([`AP`](212-approve.md)). `CT09` `CT11` `CT12`
- **If** the turn's machine is **retired as gone**, the turn counts as over, each person is told once for all their chats, and the chat is **archived with its history**. A person can open a new chat. `CT23`

Words on this page:
- **Record**: what the Hub knows about every tool call of the turn, written before each call runs. It is **complete** when it covers the whole turn.
- **Tool action**: anything the agent did besides talking: read a file, run a command, write, search the web.
- **Carry on**: the Hub gives the agent a new message that holds the original and says it was cut off. The agent checks the current state before it repeats anything.

```mermaid
flowchart TD
  CT03["`A turn ends with **no answer**. The original is **never sent again**`"] --> CT01{"`Was the answer **already written down**?`"}
  CT01 -- yes --> CT01b["`**Delivered**. The model is not asked again`"]
  CT01 -- no --> CT17{"`Is the turn **shown to be over**?`"}
  CT17 -- no --> CT23{"`Was the turn's machine **retired as gone**?`"}
  CT23 -- yes --> CT23b["`The turn **counts as over**. One line says so, and the chat is **archived with its history**`"] --> CT06
  CT23 -- no --> CT17b["`**Nothing else** of the chat starts. The chat says why`"] --> CT17
  CT17 -- yes --> CT06{"`Was the turn **stopped by user**, or by its chat's **archive**?`"}
  CT06 -- by user --> CT09
  CT06 -- by the archive --> CT06b["`It **ends there**. Nothing is asked`"]
  CT06 -- neither --> CT04{"`Does a **complete record** show only **reads, searches or plans**?`"}
  CT04 -- yes --> CT05{"`Did it **already carry on by itself** once in a row?`"}
  CT05 -- no --> CT04b["`**Carries on by itself**. One line says what broke`"]
  CT05 -- yes --> CT09
  CT04 -- no --> CT09["`The chat **asks**, with **Carry on** and **Leave it**`"]
  CT09 --> CT11q{"`Did the person press **Carry on**?`"}
  CT11q -- yes --> CT11["`Carries on **once**`"]
  CT11q -- no --> CT12q{"`Did the person press **Leave it**?`"}
  CT12q -- yes --> CT12["`**Nothing runs again**. New messages run`"]
  CT12q -- "no, no answer yet" --> CT16["`The question **waits a day**, then it is left as it is. New messages still run`"]
```

> [!warning] Not true yet
> - [`X25`](000-everywhere.md) a completed Leave it decision can still retain the cut-off message’s history.
> - `CT04` `CT06` `CT09` `CT11` `CT12` `CT13` `CT18`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - Table rows or settings marked for `CT05` `CT17` are not yet verified in full.

## Where does it live, and how do I answer?

- **The Hub** finds the cut-off turn, decides whether it carries on, asks, and starts the new message. The engine plays no part in the decision, so every engine judges the same tool call the same way.
- **The chat** is where the person answers, with the **Carry on** or **Leave it** button on the question, which follows [`AP`](212-approve.md).
- **The Board** shows a chat with a question waiting on Status, with **Open**. ✅ `CT20`
- A cut-off council seat, worker or harvest is [`CO`](210-councils.md), [`WK`](209-workers.md) and [`HV`](104-harvest.md). Moving a chat to another machine is [`MV`](220-move-a-chat.md).

## What happens first?

- An answer that was **written down before the cut** is delivered. The model is not asked again. ✅ `CT01`
- A message the engine **never received** is sent again after 30 s. That turn never started, so nothing is cut off. ✅ `CT02`
- The original message is **never sent to the model again**, whatever the person answers. ✅ `CT03`
- **If** nobody knows whether the cut-off turn still runs, **nothing else of that chat starts** until it is shown over. Every engine launch records its **process-group ID, machine, boot, owning Hub process and inherited marker**, including handovers, merge agents, image readers, kept sessions and conversation lookups without a turn event record. The group ID commits before the engine is allowed to run. Before admitting work on startup, the Hub ends saved launches' groups on **this machine and this boot** whose leaders are gone while a member of the group still carries the launch's marker, using TERM, a 500 ms grace period, then KILL, and then sweeps the saved marker for children that escaped the group, even when the group is already gone. A gone leader's group whose members show no marker is never signalled: its number may since be another program's group. On macOS that also leaves any of the launch's own programs whose environment `ps` hides. A kept session stays associated with the turn it is answering, and a conversation lookup has its own launch record without replacing the session’s process identity. Recovery and Stop wait for every associated launch’s group and marker cleanup before releasing the turn or job, including jobs without turn event records. Associations are resolved by the job and turn record even after the initial group has gone. A completed turn releases its job while its kept session remains idle. Recovered harvests and workers finish this same cleanup before removing their folders, reporting completion or returning from Stop or shutdown. A job preserved after restart with recorded groups on this known boot and no surviving owning Hub receives a stopper for those groups, so Stop, archive and shutdown can still end it. This includes the answering turn of a kept session and jobs held by the supervisor, which ends their engines on a Stop, whether or not other work of its own runs, and on its own stop, and ends such a job once its engine ends by itself. A refused ownership check is retried on a later Stop. A live leader, a surviving owning Hub process, an active writer or an unknown boot is never swept as an orphan. An unknown boot does not retain an orphan whose owning process, group and marked descendants are all shown gone, including after a reboot; that check sends no signal. When recovery shows a launch gone, the launch settles the turn's record: a group never written means the engine never started and its message goes again (`CT02`); a written one shows the turn over, and the record never takes that group's number, which another program may hold by now. On startup, a turn of this machine and boot whose group no saved launch names any more is shown over the same way, and that group is never signalled. Every recovery path checks the surviving owning Hub before signalling a group or settling its record or folder. A recovered Stop or shutdown signals only a group a saved launch still vouches for: none once no launch is saved, a live leader only while it carries its launch's marker, and a gone leader's group only while a member carries it. A number another process has taken since is never signalled, never written onto a turn's record, and its launch counts as gone. ✅ `CT17`
- **When** the turn's machine is **retired as gone** ([`IH33`](200-install-hub.md)), each of its cut-off turns **counts as over**, so `CT17` releases the chat. Each person is told **once**, in one line that names every chat it touches ([`X35`](000-everywhere.md)). Each of those chats is **archived with its history** ([`CH`](204-chats.md)), and a person can open a new chat. The **Hub archives them without the chat's agent**, which is on the gone machine, so the archive does not wait for it to stop ([`CH15`](204-chats.md)). A **reopen** starts the chat on the **main machine**, from its history. ✅ `CT23`

## When does it carry on by itself?

- **If** a complete record shows only **reads, searches or plans**, the turn **carries on by itself**. One chat line says what broke. ⚠️ `CT04`
- A turn the person **stopped** never carries on by itself: the chat asks (`CT09`). One stopped by its chat's **archive** ends there, and nothing is asked. ⚠️ `CT04` ⚠️ `CT06`
- It carries on by itself **at most once in a row**. A turn cut off again asks. ✅ `CT05`
- The new message **keeps the original's place** in the chat's queue. Later messages wait behind it. ✅ `CT08`

## When does it ask?

- **If** a tool action may have **changed a file or sent something**, or the turn has no complete record, the chat **asks, with the two buttons**. The question says **what broke** and names the **last thing started** in plain words. ⚠️ `CT09`
- **When** the person presses **Carry on**, the turn carries on **once**. ⚠️ `CT11`
- **When** the person presses **Leave it**, nothing runs again and the chat takes new messages. ⚠️ `CT12`
- **While** nobody answers, the question waits **24 hours** ([`AP05`](212-approve.md)). New messages still run beside it. After that the turn is **left as it is**, as with **Leave it**, and the chat **says nothing new**: only the question itself changes. ✅ `CT16`
- **If** the engine **cannot pick the conversation up again**, the chat says why once. New messages wait until it can, or until the person presses **Start fresh**: the chat drops its memory of the conversation, and the cut-off work is not continued. ⚠️ `CT18` ⚠️ `CT13`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Carries on by itself | {agent} was cut off ({broke}) after only reading and talking, so it carries on by itself. | `CT04` |
| Asks | "{what}" was cut off because {broke}. {effects} | `CT09` |
| Asks, stopped on request | You stopped "{what}" before it was finished. {effects} | `CT09` |
| Machine retired as gone ✅ | {machine} was retired as lost, so the cut-off answers there count as over. Archived with history: {chats}. You can open a new chat. | `CT23` |
| Asks, may still run | "{what}" was cut off because {broke}. {effects} {agent} may still be running, so nothing else starts here until it has ended. | `CT17` |
| {effects}, no action | It may already have changed something. | `CT09` |
| {effects}, the last action | Its last step may not have finished: {action}. | `CT09` |
| After Carry on | Carrying on with "{what}". | `CT11` |
| After Leave it | "{what}" stays as it is. Nothing more will happen with it. | `CT12` |
| To the agent, a message the cut-off turn had read | [The work you were on when you first read the next message was cut off ({broke}). Do not carry on with it unless the next message asks for that. Answer the next message.] | `CT09` [`MS34`](201-message.md) |
| After Start fresh | Started fresh: {agent} has forgotten this conversation. What it already changed stays. | `CT13` |
| Cannot pick it up | {agent} cannot pick this conversation up yet: {why}. Until it can, neither a new message nor the cut-off work starts. ... Or press Start fresh ... | `CT18` |
| Status card on the message | the "Turn stopped" card line of [`PC`](202-progress.md) | `CT09` |

<details><summary>What broke: the words for {broke}</summary>

the Hub restarted · the Hub or the machine stopped while it worked · the chat was restarted · the Hub lost its connection to its database · it ran out of memory · the engine's login was refused · the plan's usage limit was reached · the engine refused the turn · it was stopped on request · the agent stopped unexpectedly

</details>

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Retry after | How long the Hub waits before it sends a message again that the engine never received (`CT02`). | 30 s | each machine, Board |
| Continue cut-off replies ⚠️ | How many times in a row a cut-off turn carries on by itself before the chat asks (`CT05`). | 1 | Board |
| Look again every ⚠️ | How often the Hub looks again at a turn whose end is not known (`CT17`). | 5 s | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Ask a chat to read a few files, and restart its machine half way. After the restart the chat says it was cut off and carries on by itself.
- Ask a chat to write a file, and restart the Hub half way. The chat asks. Press Carry on: it carries on once.
- Press **Leave it** on such a question, then send a new message. It is answered.
- Ask a chat to read a few files and stop it half way: it does not carry on by itself. The chat asks, and nothing runs until you press a button or write.
- Cut a chat's turn off by switching its added machine off for good, then retire that machine as gone: the person gets one line, the chat is archived with its history, and a new chat can be opened. Reopen it: it answers on the main machine, from its history.

<details><summary>Retired rules</summary>

- A typed `/recover <ids>` → a plain answer in the chat (5 Oct)
- Continue and Leave it buttons on the Board → the chat asks (5 Oct)
- Every cut-off turn asks first (29 Sep) → ask only when files or sends may have changed (5 Oct)
- A typed yes or no read by code → only a button is a choice, `CT14` (29 Oct)
- A stopped turn that only read carries on by itself → a stopped turn never carries on by itself, `CT04` (7 Nov)
- Trimmed to behaviour: a typed reply is an ordinary message and a press answers only the newest question → [`AP`](212-approve.md) and [`X10`](000-everywhere.md), `CT14` `CT15`; how each engine resumes → [`EN`](207-engines-and-presets.md); the end written once the database is back, `CT22`; a chat that archived itself asks nothing, `CT19`; the Board's chat state line, `CT21`; `CT07` and `CT10` folded into `CT09` (29 Nov)
- A retired-as-gone machine's chats can move → until moves ship, they are archived with their history by the Hub, without their agent, and a reopen starts them on the main machine, `CT23` (29 Nov)

</details>
