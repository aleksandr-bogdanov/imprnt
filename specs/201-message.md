# A message and its answer

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- Every message is **stored before anything else happens**, and every step it passes gets a **stamp**. [`X14`](000-everywhere.md) `MS04`
- A chat runs **one turn at a time**: a person's messages first, then background work, oldest first. `MS08`
- What a person writes **while the agent works** on their message **reaches it in that turn**, and one answer covers both. `MS34`
- **A file that does not download never holds up the chat.** After **60 s** the message goes on without it, and the file goes with the person's **next message** when it arrives. `MS30`
- A **fresh session** reads the chat's recent history before it answers: the last **24 hours**, and at least the last **messages** of the chat however old. A **reply** always carries the message it replies to. `MS11` `MS31`
- If a step is late, the **status card** says why, from a fixed list. `MS13` `MS14` `MS15`
- **The Hub posts the answer**, never the model, and keeps trying while the chat and its channel exist. `MS20` `MS21`
- A message that waits for a machine that is off or asleep can be **withdrawn** with a button. Deleting it in Discord or Telegram **does not withdraw it**. `MS32`

Words on this page:
- **Chat**: one Discord channel, one Telegram chat or one topic of it ([`CH02`](204-chats.md)), with its own agent. A person's **entry chat** is the one where the Hub reaches them first.
- **Turn**: one message in, one answer out, with what the person adds while it runs.
- **Session**: the model process that answers a chat. A **fresh** session starts with no memory of the chat.
- **Stamp**: a time the Hub writes when a message reaches a step: received, acked (the session took it), started (its first real step), answered (the answer is stored), delivered (the platform took every part).
- **Status card**: one small line under the message that shows the work. The page [`PC`](202-progress.md) owns it.
- **Late limit**: how long a person waits for the next stamp before the card says why.

```mermaid
flowchart TD
  MS02{"`Is the sender **one of the household's people**?`"} -- no --> MS02b["`**Alarm**: the attempt is logged, the Board raises its top warning, and every person is told. No answer`"]
  MS02 -- yes --> MS04["`**Stored**. Stamp: received`"]
  MS04 --> MS30{"`Are all its **files** saved?`"}
  MS30 -- no --> MS30q{"`Has the **file wait** passed?`"}
  MS30q -- no --> MS30w["`**Waits** for the file. Later messages **wait behind it**`"] --> MS30
  MS30q -- yes --> MS30b["`Goes on **without the file**, marked as missing it. **1 line**: the file is being retried`"] --> MS08
  MS30 -- yes --> MS08{"`Is the chat **busy** with a turn?`"}
  MS08 -- yes --> MS08w["`**Waits**: people first, then oldest first`"] --> MS08
  MS08 -- no --> MS10{"`Is the chat's **machine** in touch?`"}
  MS10 -- no --> MS10w["`**Waits** for the machine. The card has **Withdraw**`"] --> MS32{"`Did the person press **Withdraw**?`"}
  MS32 -- yes --> MS32b["`It **never reaches the agent**. The card says it was withdrawn`"]
  MS32 -- no --> MS10
  MS10 -- yes --> MS11["`A fresh session reads the **recent history** first`"]
  MS11 --> MS13{"`Is the next stamp **late**?`"}
  MS13 -- yes --> MS14["`The **status card** names the reason`"] --> MS13
  MS13 -- "no, answered" --> MS18["`The hub **posts the answer**, in parts if long, never cutting a quote`"]
  MS18 --> MS20{"`Did the platform **take it**?`"}
  MS20 -- no --> MS20b["`**Retries**, while the chat and its channel exist`"] --> MS21["`After **5** failed tries: **1 line** to the person, and the card says not delivered. The tries go on`"] --> MS20
  MS20 -- yes --> MS04b["`Stamp: **delivered**`"]
```

> [!warning] Not true yet
> - `MS15` `MS10` not built: the wait lines Chat moving, Work paused, Session starting and Session starting again. No code shows them.
> - `MS01` `MS03` `MS04` `MS06` `MS08` `MS11` `MS12` `MS13` `MS15` `MS20` `MS21` `MS24` `MS25` `MS26` `MS27`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - Table rows or settings marked for `MS32` are not yet verified in full.

## Where does it live, and how do I start it?

- **The Hub** owns all of it: it reads Discord and Telegram, stores the message, runs the session and posts the answer. imprnt Core plays no part.
- **The way in** is a message in a chat. Any wording goes to the chat's model.
- No CLI command and no MCP tool sends a message as a person. Messages between chats are the page [`AM`](211-agent-messages.md).
- Moving a chat to another machine: the page [`MV`](220-move-a-chat.md).

## How does a message get in?

- A message the platform sends twice is **stored once and answered once**, and the Board warns that it came twice. ⚠️ `MS01`
- **If** the sender is not one of the household's people, the Hub answers nothing and keeps the message out of every chat. It **logs the attempt** (platform, account, chat, time, text), using the chat's name when known and raises an **alarm**: the Board's top warning, and a line to every person's General. A stranger writing to the bot means someone found it or joined any of the household's servers. A Discord message from a household person is accepted only in a chat that person owns, regardless of which server holds it. Another person's message and attachments are discarded before storage, typing or agent work, even if Discord delivers them. ✅ `MS02`
- **If** a person edits or deletes a message, the chat keeps the first version. Edits are never followed. ⚠️ `MS03`
- The Hub reads new messages **fast enough that typing shows within 1 to 2 s**, without holding a connection open for message reads. One gateway connection for the household's Discord bot receives interactions from every server it is in. Channel lists and message reads cover every server the household uses, and rate-limit waits stay per route. On Discord it reads chats **side by side**: a chat with a message in the last **15 minutes** every **1 s**, every other chat every **5 s**, measured from the start of the preceding read. On Telegram it **waits on the platform** for the next message, so a message arrives as soon as it is sent. ✅ `MS29`
- **Every file the platform lets a bot fetch reaches the chat**, whatever it is: a voice note, a photo, a file sent as a file. A file over the platform's limit for bots, such as Telegram's 20 MB, reaches the agent as a line that names it. Voice notes and photos: the page [`VN`](203-voice-photos.md). Documents: [`DC`](106-documents.md). ⚠️ `MS26`
- A message in an archived chat: the page [`CH`](204-chats.md).
- **When** the main machine comes back after being down, the Hub fetches each chat's messages sent meanwhile. On Discord none is lost. **Telegram keeps a bot's unread messages for at most 24 hours**, so after a longer outage some may be gone: **General** then tells each person which hours may be missing on Telegram, so they can send those messages again. ⚠️ `MS27`

## What does the Hub record?

- Each message gets **5 stamps**, each written **once and in order**: received, acked, started, answered, delivered. It also keeps the **time the person sent it**, as the platform gives it, so a wait before the Hub received it can be shown ([`GF11`](217-grafana.md)). ⚠️ `MS04`
- **Only the Hub** writes a stamp. A stamp from a model is refused. ✅ `MS05`
- The Hub records **only the stamps**. The dashboards work out the times from them (time to ack, to start, to delivered, per person and per chat), so the Hub keeps no figures of its own ([`GF`](217-grafana.md)). ⚠️ `MS06`
- **If** a message misses its person's late limit, the Board warns **"A late message"** until the stamp lands. ✅ `MS07`

## In what order does a chat answer?

- A chat runs **one turn at a time**, for one message. Messages sent meanwhile that the turn did not read (`MS34`) wait, and each gets its own turn. The next turn takes a **person's message before background work**, then the **oldest** first. A message whose file is still downloading: `MS30`. ⚠️ `MS08`
- **While** the agent works on a person's message, what that person writes next in the chat **goes into the running turn**, in order, once its files are saved and its voice notes have their words. The agent reads it **at its next step** and **one answer covers both**. ✅ `MS34`
- A message counts as read **only when the engine says it read it**. One that came too late to be read, and one whose turn was stopped, cut off or refused before its answer, **waits and gets its own turn** as if it had not been handed over. None is lost and none is answered twice. **If** the agent had read it before its turn was cut off, the new turn tells the agent **not to carry on with that work** unless the message asks for it. ✅ `MS34`
- Only the person's **own message** goes into a turn, and only into a turn on **their own message**. Background work, a message a plugin puts in the chat, a chat that is paused, compacting or changing its setup, and a photo that another model has to describe first all **wait for the next turn**. ✅ `MS34`
- **Within** the **file wait** (60 s by default) order is kept, so a question sent right after a photo is never answered before the photo. **If** the file is still not saved when the file wait passes, the message goes to the agent **without that file**, marked as missing it, the later messages go on behind it, and the person gets **1 line** that the file is being retried. A voice note whose words are not ready follows the same rule ([`VN36`](203-voice-photos.md)). An added-machine copy that fails within this wait is retried during the time left. The Hub keeps trying in the background, by the rules of [`VN16`](203-voice-photos.md), and the Board shows the download. ✅ `MS30`
- **When** that file arrives later, it is **not sent to the chat on its own**: it goes with the person's **next message** in that chat, and 1 line tells the person it arrived and will go with their next message. ✅ `MS30`
- Messages stored while the chat's machine is down are **answered when it returns**. None is dropped. ✅ `MS10`
- **While** a message waits for a machine that is off or asleep (`MS10`), its card has a **Withdraw** button for the person who sent it. A withdrawn message **never reaches the agent**, also not in the history a fresh session reads (`MS11`), and the card says it was withdrawn. The button goes once the agent has taken the message. The harvest does not read it either. ✅ `MS32`
- Deleting a waiting message **in Discord or Telegram does not withdraw it**, because the Hub never follows edits or deletes (`MS03`). Only the Withdraw button does. ✅ `MS32`
- **If** an added machine that runs the chat is down, the main machine says so on the card **immediately**. ⚠️ `MS24`
- **While** a login or a key is refused or a plan window is used up, **no message is dropped**. Each is answered once the login or key works or the window resets. A turn already cut off follows [`CT`](206-cut-off-turn.md). ⚠️ `MS25`
- How many chats a machine answers at the same time: the page [`SL`](205-slots.md).

## What does a fresh session read first?

- **When** a session starts fresh, it first reads the chat's last **24 hours**, and at least the chat's last **messages**, however old, so a quiet chat still has context. It reads at most **5% of the preset's room** ([`EN`](207-engines-and-presets.md)), newest first. The last messages win over the size: a small model may read more than 5% to get them. ⚠️ `MS11`
- The history **includes messages that got no answer**, marked as unanswered, so the session knows they were missed. It leaves out lines from watchers. ⚠️ `MS12`
- **When** a person replies to a message, on Discord or on Telegram, the agent gets **the message replied to, with its files**, whatever the history limits leave out. A reply to a recipe from last week still shows the recipe. A Discord quotation from another person is excluded, with its files, just like their direct message. A queued reply keeps its original live, including an answer the bot posted. If the original has moved to a backup, the original supplied by the platform is still quoted, with the words of any voice note whose files are still retained. Loading those words for a reply does not reopen the archived exchange. ✅ `MS31`

## What if the answer is slow?

- A person waits at most **30 s** for acked and **60 s** for started. After that there is **no time limit** while the chat keeps taking steps: the card says why only when the chat has taken **no step for 10 minutes**, because a long task may run for hours. Each limit is set per person. ⚠️ `MS13`
- **When** a limit passes, the chat's **status card** appears or changes, and names the reason. No other chat line is posted. ✅ `MS14`
- The reason comes from the **fixed list** in "What do people see?". The first one that holds wins. ⚠️ `MS15`
- Each limit speaks **once per message**, also after a Hub restart. ✅ `MS16`
- **If** no fact explains the wait, the card says so, and the Board warns **"A wait with no known reason"**. ✅ `MS17`
- Every wait says why: [`X04`](000-everywhere.md). A cut-off turn: the page [`CT`](206-cut-off-turn.md).

## How does the answer get out?

- The Hub posts a long answer in parts: at most **2000** characters on Discord, the limit for every bot, and **4096** on Telegram. No part cuts a line, a word or a link. On Telegram an answer's bold, links, inline code, code blocks and quotes show as Telegram's own, without their marks. Discord has no horizontal rule, so an answer's `---` line is left out there. ✅ `MS18`
- **A quote is never cut.** A quote that fits in 1 message starts a new message when it would cross a limit. A quote too long for 1 message fills messages of its own, and each piece is a **complete quote**, so it copies in 1 tap on a phone, where a copy takes the whole message. The same holds for a code block. A quote with empty lines stays **1 unbroken quote**. A fresh session's start text asks the agent to put a text the person will copy or send in a code block on its own. ✅ `MS28`
- The posted answer excludes **reasoning**, including a leading `<thinking>…</thinking>` block sent as answer text. An unclosed reasoning block stays out too. If no answer remains, the **empty answer** becomes a line that says so. ✅ `MS19`
- **If** a post fails, the Hub **keeps trying while the chat and its channel exist**. The first wait is 30 s, and each wait doubles, to at most 15 minutes. ⚠️ `MS20`
- After **5** failed tries, one line tells the person, in that chat or their entry chat, and the card says **"Answer not delivered yet."** The tries go on. ⚠️ `MS21`
- **If** the platform refuses a post for **its own form**, such as Discord's Invalid Form Body, no later try can land it. The post is kept undelivered, **tried no more**, and holds up nothing behind it. One short line takes its place in its chat: **"A Hub message could not be posted here."** **If** that line is refused too, it is only logged, and no line follows it. ✅ `MS33`
- Parts arrive in order. Nothing overtakes a part that is not delivered yet. ✅ `MS22`
- The Hub's own lines are **small grey lines** on Discord, with a **bold lead** when they matter. On Telegram they are plain short lines. ✅ `MS23`

## What do people see?

Each wait reason shows on the status card, after the time. The first that holds wins, in this order. This page owns every wait line: other pages cite `MS15` and name the cause here.

| When | The line | ID |
|---|---|---|
| Chat paused on the Board | this chat is paused. Press Resume on its Board page | `MS15` |
| Chat moving 🔲 | this chat is moving to {machine}, and your message is kept and answered when the move ends. | `MS15` |
| Chat being archived ([`CH`](204-chats.md)) | this chat is being archived, so no answer comes here | `MS15` |
| Work paused ([`CT`](206-cut-off-turn.md)) 🔲 | work in this chat is paused ({cause}). Your message is kept and answered when it resumes. | `MS15` |
| Machine out of touch ⚠️ | {machine} is off or offline. I answer once  {machine} is back Button **Withdraw** ⚠️ | `MS24` `MS32` |
| Hub update ([`IH29`](200-install-hub.md)) ✅ | the Hub is updating. Your message is kept and I answer right after | `MS15` |
| Session starting again 🔲 | this chat is not running on {machine} now, and the Hub there is starting it again. Your message is kept. | `MS10` |
| Card, withdrawn ✅ | **Withdrawn.** The agent will not see this message. | `MS32` |
| Effort refused by the engine ([`EN25`](207-engines-and-presets.md)) | its engine does not take the effort {effort} for model {model}. {fix} Your message is kept. ({fix}: Choose one of {efforts} on the Board. · Choose Default (none) on the Board. · Change the preset's effort in Settings > AI presets. {efforts} never holds the refused effort.) | `MS15` `MS25` |
| Login refused, a plan ([`LG`](208-logins-and-usage.md)) | signed out. Sign in again on the Board | `MS15` `MS25` |
| Key refused, a key ([`LG`](208-logins-and-usage.md)) | the provider refused the key. Set it again on the Board | `MS15` `MS25` |
| Plan used up ([`LG`](208-logins-and-usage.md)) | the plan is used up until {date} | `MS15` `MS25` |
| Out of credit ([`LG40`](208-logins-and-usage.md)) | the key is out of credit. Top it up and I answer | `MS15` `MS25` |
| Last try failed ([`CT`](206-cut-off-turn.md)) | {cause}. Trying again in {seconds} s | `MS15` |
| Machine full ([`SL19`](205-slots.md)) | the machine that runs this chat is already answering as many chats as it can ({count}): {holders}. Your message is kept. | `MS15` |
| Session starting ([`SL06`](205-slots.md)) 🔲 | this chat is starting, up to a minute. | `MS15` |
| Compacting first ([`CH`](204-chats.md)) | saving this chat to the vault and compacting it first | `MS15` |
| Compacting, never harvested ([`HV05`](104-harvest.md)) | compacting this chat first | `MS15` |
| Session has it | the agent is thinking | `MS15` |
| Earlier message first | still on your previous message | `MS08` |
| Nothing explains it | starting the agent | `MS17` |
| Empty answer | the agent said nothing. Please try again. | `MS19` |
| A file is still missing ✅ | {kind} is still downloading, so your message went without it. | `MS30` |
| A missing file arrived ✅ | {kind} has arrived. It goes with your next message. | `MS30` |
| To the agent, a file missing ✅ | [{kind} {name} not downloaded yet. It comes with a later message.] | `MS30` |
| To the agent, a late file ✅ | [{kind} {name} from an earlier message, downloaded late] | `MS30` |
| To the agent, a reply ✅ | [a reply to {sender}, {time}: {text}] and its files | `MS31` |
| General, after a long outage ✅ | The Hub was down from {start} to {end}. Telegram messages you sent between {start} and {lost until} may be lost, so send them again. | `MS27` |
| 5 failed tries | An answer in {chat} is stuck: {cause}. Still trying. | `MS21` |
| 5 tries, the post may have landed | An answer in {chat} may show twice: {cause}. | `MS21` |
| Card, not delivered | **Answer not delivered yet.** the answer is kept in the Hub and it keeps being tried | `MS21` |
| A post refused for its form | A Hub message could not be posted here. | `MS33` |
| Board, late stamp | **A late message**: A message has waited longer than its person's limit. | `MS07` |
| Board, no reason | **A wait with no known reason**: A message is waiting and the Hub found no known reason for it. | `MS17` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Accounts | The one Discord or Telegram account of this person. A second account on the other app is refused ([`IH26`](200-install-hub.md)). | none: nobody's messages are stored for this person | each person, Board |
| Late limits | How long this person waits for acked and started, and how long a chat may take no step, before the card says why. | 30 s, 60 s, 10 minutes with no step | each person, Board |
| Delivery limit | How long after the answer a missing delivery shows as "A late message". | 60 s | each person, Board |
| Wait for attachments up to ✅ | How long a message waits for its files before it goes on without them (`MS30`). | 60 s | Board |
| Check busy chats every ✅ | How often Discord chats with a recent message are read, and what counts as recent (`MS29`). | every 1 s, for 15 minutes | Board |
| Check quiet chats every ✅ | How often every other Discord chat is read (`MS29`). | every 5 s | Board |
| Catch up on the last | How many hours of the chat a fresh session reads. | 24 ⚠️ | Board |
| Always re-read at least 🔲 | The fewest messages a fresh session reads, however old. | 30 | Board |
| Most room for catching up | The most a fresh session reads, as a share of the model's context, newest first. | 5% ⚠️ | Board |
| Retry an unsent reply after | The wait after the first failed post. | 30 s | Board |
| Longest wait between tries | The longest wait between two tries. | 15 minutes | Board |
| Report an unsent reply after | Failed tries before the person gets a line. | 5 | Board |

## Acceptance tests

The build turns each of these into an automated test.

- **Send a message while the agent works** on a task of several steps, with something the task needs: the agent uses it, and one answer covers both.
- **Send a message while the agent writes its last words**: it gets its own answer right after, once.
- **Pause a chat on the Board** and write to it: after 30 s its card says it is paused.
- **Ask for an answer with a quote longer than 2000 characters** on Discord: every message holds a complete quote.
- **Write to the bot from an account that is not a person's**: the Board shows the alarm and every General gets a line.
- **Send a photo that takes 5 s to download, then "what is this?"**: the answer is about the photo.
- **Send a photo whose download fails, then a text**: nothing is answered for 60 s. Then the photo's message goes on marked as missing it, the person gets 1 line, and the text is answered next. Let the download work: 1 line says it arrived, and the agent gets it with the next message.
- **Reply to a photo older than the history** and ask about it: the answer is about that photo.
- **Switch off the machine that runs a chat and write to it**: the card has **Withdraw**. Press it and switch the machine on: the agent never answers that message, and the card says it was withdrawn. Write again and delete the message in Discord instead: the agent answers it when the machine is back.
- **Stop the main machine for 30 hours with a Telegram chat**: when it is back, General names the hours that may be missing.
- **Open a chat's stats** in the dashboards: time to ack and time to delivered are there per person.

<details><summary>Retired rules</summary>

- A chat line when a late limit passes → the reason on the status card, one message per turn (4 Oct)
- A refused sender only shown on the Board → an alarm to everyone, `MS02` (6 Nov)
- The Hub keeps time figures → only stamps, the dashboards compute, `MS06` (6 Nov)
- History without unanswered messages → with them, marked, `MS12` (6 Nov)
- 15 minutes for an answer → 10 minutes with no step, `MS13` (6 Nov)
- 8000 tokens of history → 5% of the model's context, at least the last 30 messages, `MS11` (6 Nov)
- A message waits for its files without a limit, and later messages wait behind it → at most the file wait, then it and the later messages go on, `MS08` `MS09` `MS30` (7 Nov)
- Every missed message fetched when the main machine returns → on Telegram only the last 24 hours, and General names the hours that may be missing, `MS27` (7 Nov)
- Trimmed to behaviour: the order of turns → `MS08`, `MS09`; the file wait said three times → `MS30` only; the "No memory free" line → none, a full machine holds new per-message answers under memory pressure ([`SL15`](205-slots.md)); the old "Session not running" line → "Machine out of touch" (29 Nov)
- 5% of the model's context → 5% of the preset's room, `MS11` (30 Nov)
- A refused key shown with the plan's Login refused line, and a refused effort with no line of its own → the Key refused and Effort refused lines, `MS15` (4 Dec)
- A person's Discord and Telegram accounts → one account on one chat app, [`IH26`](200-install-hub.md) (3 Dec)
- Every message sent during a turn waits for its own turn → it goes into the running turn, `MS08` `MS34` (30 Dec)
- Every failed post tried again with no end → a post refused for its own form tried no more, with one line in its place, `MS20` `MS33` (21 Dec)

</details>
