# Messages between chats

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A chat's agent can send a **message** to any other chat of the household, also another person's chat. `AM01`
- The sender is told **"queued"**, never "delivered". The other chat reads it as its **next turn**, under a header that says who wrote it. `AM05` `AM07`
- The other chat **shows the message and who sent it**, then its agent's answer, so its person sees both. It can also **reply** to the sender, and the reply is a turn in the sender's chat. `AM10` `AM11`
- A message is **never a person's own words**: it approves nothing and changes no chat. `AM08`
- A **reply to a person's request** keeps that request's priority, so it is not held for hours. **Quiet hours** never hold an errand's reply. `AM15` `AM32`
- A **yes** the receiving chat needs while it handles a message belongs to **that chat's own person**. `AM31`
- While a message waits for a machine that is off or asleep, the person who asked can **withdraw** it. `AM30`
- A chain of messages stops after **8 hops**, so two agents cannot answer each other without end. `AM12`

Words on this page:
- **Message**: text one chat's agent sends to another chat's agent through the Hub.
- **Hop**: one message in a chain. A chain starts with a person's own message, and each message sent from a turn that a message started adds 1.
- **Errand**: a message in a chain that a person's own message started, at every hop, the reply included. It counts as that person's own work.
- **Background message**: any other message, for example one sent from a watcher's turn.
- **Background work threshold**: the share of a plan's usage at which background work waits ([`LG15`](208-logins-and-usage.md)).

```mermaid
flowchart TD
  AM01["`A chat's agent **sends a message**`"] --> AM03{"`Is the target an **open chat**, other than the sender?`"}
  AM03 -- no --> AM03b["`**Refused**, with the list of chats it can reach. Nothing sent`"]
  AM03 -- yes --> AM12{"`Is the chain past **8 hops**?`"}
  AM12 -- yes --> AM12b["`**Refused**. Nothing sent`"]
  AM12 -- no --> AM05["`Sender told: **queued**, not delivered`"]
  AM05 --> AM06{"`Is the target's **machine** off or asleep?`"}
  AM06 -- yes --> AM30w["`**Waits** for the machine. The sending chat's line has **Withdraw**`"] --> AM30{"`Did the person who asked press **Withdraw**?`"}
  AM30 -- yes --> AM30b["`It **never reaches the target**. The line says it was withdrawn`"]
  AM30 -- no --> AM06
  AM06 -- no --> AM14{"`Is it **background work**, with the plan at the **background work threshold**?`"}
  AM14 -- yes --> AM16["`**Held**. One line says until when`"] --> AM07
  AM14 -- no --> AM07["`The target reads it as its **next turn**, under a **header**`"]
  AM07 --> AM10["`The target's chat **shows the message and its sender**, then the agent's **answer**`"]
  AM07 --> AM11["`It may **reply**: a turn in the sender's chat, **1 hop more**`"]
```

> [!warning] Not true yet
> - `AM08` approval without an open turn does not yet consistently retain the approving person at the Core gate.
> - `AM14` `AM15` an onward worker-report errand can lose priority after its originating chat is deleted.
> - `AM30` archiving a target chat while a message waits for its machine keeps the sending chat's waiting line, with Withdraw and its promise to deliver once the machine is back, beside the line that the chat is archived.
> - `AM02` `AM06` `AM22` `AM26`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - Table rows or settings marked for `AM12` `AM25` are not yet verified in full.

## Where does it live, and how do I start it?

- **The Hub** carries every message. The target's machine takes it like any other message ([`X14`](000-everywhere.md)).
- **MCP:** the Hub's tool `hub_message`, with `send` (a target and the text) and `targets` (the chats it can reach). Only a chat's agent calls it.
- **A person** asks their chat in plain words, for example "send this to the other chat". The chat's model decides to call the tool. This is the model's call, never a fixed phrase.
- **The chat's instructions** say: send only when the person asks, or after asking them in one line. A reply to a message needs no ask. The receiving agent decides what to do: answer in its chat, file a note, reply, or a mix. The code does not check these.
- **CLI:** none.
- Workers and council seats are [`WK`](209-workers.md) and [`CO`](210-councils.md).

## Who can send, and to whom?

- **Any chat's agent** can message any other chat of the household, of any person. ✅ `AM01`
- A target is named by its **chat name in any case**, or by its **agent id**: the chat's number written with #, such as #7, which no chat name can be. A bare number is a chat name. Every Discord General is called General ([`CH58`](204-chats.md)): that name is the sender's own person's General, and another person's General is named by its agent id. ⚠️ `AM02`
- **Workers, council seats, archived chats, chats being deleted** and the sender itself cannot be reached. The refusal lists the chats that can. ✅ `AM03`
- **Workers and council seats** cannot send. ✅ `AM04`
- A message holds at most **20,000 characters**. ⚠️ `AM26`

## What does the sender get?

- The sender is told **"queued"**, never "delivered". It tells its person the same. ✅ `AM05`
- **If** the target's machine is not running, the sender is also told that. ⚠️ `AM06`
- **While** a message waits for a machine that is off or asleep, the sending chat has a line that says so, with a **Withdraw** button for the person who asked, the same as [`MS32`](201-message.md). A withdrawn message **never reaches the target**, also not in the history a fresh session reads, and the line says it was withdrawn. The button goes once it is pressed. A recovered message waiting again names the current machine or hold reason, with no Withdraw once the target has read it. When the machine returns, its off-or-asleep reason goes. The line itself goes once the target has taken the message, and loses its button once the target is archived or deleted (`AM28`). The harvest does not read a withdrawn message. ✅ `AM30`
- **When** the target chat is archived, the waiting line goes as it does for a delete, and no new one comes until the chat is reopened. 🔲 `AM30`
- The same send repeated is **one message**. The same key with other words is refused. Moving old history to a backup preserves the key, original target and a fingerprint of the exact words: an identical repeat still returns its original receipt. ✅ `AM23`
- **If** the target is deleted after the send, the sending chat is told it will not be read. **If** it is archived, the sending chat is told it waits for a reopen ([`CH29`](204-chats.md)). ✅ `AM28`
- **When** the target replies with the same tool, the reply arrives in the sender's chat as **a turn of its own**. ✅ `AM11`

## What does the target do with it?

- The target reads it as its **next turn**. A header names the sending chat and its person, calls the sender **the agent of that chat**, and says these are not its person's words. ✅ `AM07`
- A message is **never the person's own words**. It cannot approve, start a council, change a chat or be cited as the person's request. A destructive Core call's yes passes without asking only in the open turn that answers **the chat's own person's own message**, or a carry-on of that message after a cut-off, and only while the chat's session holds no mail text (`ML41`). Every other context asks the chat's person first: another household person's message in the chat, another chat's agent's message, an errand or its reply, a worker report, council news, a starting brief, background work, a **Fix with agent** run (the yes on its plan covers no removal), a handover, a turn whose engine outlived a Hub restart, a kept session between turns, and no open turn. The pass belongs to the one turn making the call: another turn running in the same chat at the same time lends it nothing. ⚠️ `AM08`
- A Hub line pasted into a message is **marked as pasted text**. ✅ `AM09`
- **When** the target takes the message, its chat **shows the message and who sent it**: the sending chat and its person. Hub code posts it ([`X14`](000-everywhere.md)), before the agent's answer. The agent's answer then **appears in the same chat**, so its person sees both. ✅ `AM10`
- **If** the target's turn writes nothing in its own chat, the message **still shows there** (`AM10`), so its person always sees it. ✅ `AM27`
- The chat log names the sender **by its chat and its person**, so later sessions and harvests know who spoke. ⚠️ `AM22`
- **When** a chat needs a yes ([`X08`](000-everywhere.md)) while it handles another chat's message, the question **belongs to that chat's own person**: only they can approve or withdraw it ([`AP04`](212-approve.md)). ✅ `AM31`

## When does a chain stop?

- A chain is **cut after 8 hops**. Nothing is sent, and the sending agent is told why. A person's own message starts a new chain. ✅ `AM12`
- The hop count **goes on through** a worker's or a council's report. ✅ `AM13`
- A chain holds at most **32** messages and workers in all, however wide it spreads. ✅ `AM25`

## When does a message wait?

- An **errand**, the reply included, counts as the person's own message. A worker report keeps its retained asker's priority when the chain's first chat is deleted. It runs in order with their messages, and the background work threshold does not hold it ([`LG15`](208-logins-and-usage.md)). ⚠️ `AM14` ✅ `AM15`
- A **background message** waits behind any later message of the person. At the background work threshold it is held. ⚠️ `AM15`
- **Quiet hours never hold an errand's reply.** During the receiving person's quiet hours ([`X26`](000-everywhere.md)), the receiving chat's turn **runs and replies at once**. Only what that chat **shows its person**, the message and its agent's answer (`AM10`), waits until their quiet hours end. ✅ `AM32`
- A **held** message gets **one line** in the sending chat with the reset time. A second line comes only if the reset moves; a refused retry does not repeat the same reset. An online background quota hold has this line alone, with no second waiting line for the same cause. ✅ `AM16`
- A held message **shows on the Board** until it runs. ✅ `AM17`
- What deleting a chat does to the messages it sent is [`CH36`](204-chats.md).
- Messages queued **before a Hub upgrade** run after it. ✅ `AM21`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| A message arrives, in the target's chat ✅ | **From {chat} ({person}):** {message} | `AM10` `AM27` |
| A message waits for a machine, in the sending chat ✅ | Your message to "{chat}" waits for {machine}, which is off or asleep. It reads the message once {machine} is back. Button **Withdraw** | `AM30` |
| A message withdrawn, edited in place ✅ | **Withdrawn.** "{chat}" will not read this message. | `AM30` |
| A message is held | The message to "{chat}" is held until the {plan} allowance resets at {time}. It has not been read yet. | `AM16` |
| A held message whose chat is gone, in General | The message from "{chat}" to "{chat}" is held until ... It has not been read yet. | `AM16` |
| The target is deleted after the send ✅ | {chat} was deleted, so it will not read your message. | `AM28` |
| The target is archived after the send ✅ | {chat} is archived. Your message waits until someone reopens it. | `AM28` |
| Board, a held message | the held line, with its chat and reset | `AM17` |
| Chat log, the message's speaker ⚠️ | {chat} ({person}) | `AM22` |
| To the sending agent, never to a person | Queued for {chat}, not delivered: it has not read the message yet. It reads it when its chat next takes a turn, and a reply reaches you as a turn here. | `AM05` |
| To the sending agent, chain cut | this turn was itself started by a chain of {count} agent messages, and a chain is cut there so agents cannot answer each other for ever. Nothing was sent. | `AM12` |

An errand's wait line and its reasons are [`MS15`](201-message.md)'s.

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Longest exchange between chats ⚠️ | How many messages in a row a chain may hold before the Hub cuts it (`AM12`). | 8 | Board |
| Most work per exchange ⚠️ | How many messages and workers one chain may hold in all (`AM25`). | 32 | Board |
| Longest message between chats ⚠️ | The longest message the Hub takes (`AM26`). | 20,000 characters | Board |

## Acceptance tests

The build turns each of these into an automated test.

- In your chat, ask it to tell the other person's chat something. Your chat says it is queued. The other chat shows your message with your chat's name and yours, then its agent's answer.
- Have the other chat's agent file the message as a note and write nothing back. The message still shows in that chat.
- Ask that other chat to reply. The reply comes back as a new turn in your chat.
- Ask your chat to message an archived chat. It says it cannot, and lists the chats it can reach.
- With the plan at its background work threshold, ask your chat to get a time from another chat. The other chat's reply comes back without being held.
- Switch off the other chat's machine and ask your chat to message it. Press **Withdraw** on the waiting line, then switch the machine on: the other chat never reads the message, and the line says it was withdrawn.
- Ask your chat to have another person's chat do something that needs a yes there: the question shows in that person's private chat and only their press approves it. An injected press from another person, including a Discord administrator who can see it, does nothing.
- Set quiet hours for the other person that start now, and ask your chat to get a time from their chat: the reply reaches your chat at once. The message and their agent's answer show in their chat when their quiet hours end.

<details><summary>Retired rules</summary>

- Agents of different people cannot reach each other → every chat can message every chat (6 Oct)
- Remove messages between chats → they stay (7 Oct)
- The chain stops after 4 hops → after 8 (7 Oct)
- A typed `/dispatch` starts a job for another chat → removed, go to that chat (6 Oct)
- The spend pause → the background work threshold, `AM14` `AM15` (1 Nov)
- The target's person sees only the agent's answer → the message and its sender show in the receiving chat, `AM10` (7 Nov)
- A line naming the sending chat when the target writes nothing → the message itself always shows, `AM27` (7 Nov)
- A reply to a person's errand is background work → it keeps the request's priority, `AM15` (7 Nov)
- Two chats with one name are refused by name, `AM02` → names are unique, [`CH54`](204-chats.md) (29 Nov)
- The tool names chats and machines by name, `AM29` → [`X03`](000-everywhere.md) (29 Nov)
- A waiting errand says why, `AM18` → [`MS15`](201-message.md) (29 Nov)
- A message moves between machines through the database alone, `AM19` → removed, internal (29 Nov)
- The hop limit is a setting, `AM24` → part of `AM12` and [`X02`](000-everywhere.md) (29 Nov)
- Deleting the sending chat's line does not withdraw → only a button is a choice, [`X10`](000-everywhere.md) (29 Nov)
- An agent id and the button's end left open → an agent id is the chat's number written #7, an agent is named by its chat, and the line goes once the target takes the message, `AM02` `AM07` `AM30` (3 Dec)

</details>
