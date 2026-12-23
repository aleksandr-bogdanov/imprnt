# Councils

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A person asks a chat **in plain words** for a council. The chat asks **several seats the same question** and gives **one answer**. `CO01` `CO29`
- With **no seats named**, the person's own **default council** sits, never someone else's setup. `CO07`
- Debate is **opt-in**. Once it is on, the chat decides how many rounds. After each round, the status message shows **where the seats agree** and **what is still disputed**. At the **checkpoint**, 10 minutes by default, the chat says **whether another round is worth it**, and another round needs the person's OK. `CO13` `CO15` `CO16` `CO42`
- **If** a seat gives no answer, the chat says **who and why**, and **waits for the person's choice**. Nothing reruns by itself. `CO19` `CO20`
- **One status message** shows the council's progress and its **cost so far**. The person keeps talking with the chat meanwhile. `CO23` `CO25` `CO43`
- On a **used-up plan**, seats run on the person's **fallback setup**, if they set one. `CO44`
- A person can **stop a council on the Board**, also when its chat is asleep or busy. A council whose seats all answered but whose chat wrote no answer can be **finished from the saved answers**. `CO38` `CO39`
- A **follow-up** goes to the same seats for **24 hours**. After that the chat offers a **fresh council** that starts from the saved question and answers. `CO31` `CO40`

Words on this page:
- **Council**: one question, put to several seats at the same time, with one answer at the end.
- **Chat**: the person's chat that runs the council. Lines a person sees call it **the master**.
- **Seat**: one helper agent on the council. It is a worker (see [`WK`](209-workers.md)), made for this council and removed after it.
- **Agent setup**: an engine, a model, its effort and who pays. Also called a preset (see [`EN`](207-engines-and-presets.md)).
- **Angle**: a short brief for one seat, for example "argue against it".
- **Round**: every seat answers once. **Debate**: further rounds in which seats read and answer each other.
- **General**: each person's main chat, where everything that needs them shows.
- **Checkpoint**: the mark the Council round check setting sets, 10 minutes into a council by default. After it, another round waits for the person.

```mermaid
flowchart TD
  CO01["`A person **asks for a council** in plain words`"] --> CO07{"`Did the chat **name the seats**?`"}
  CO03["`The chat **wants one by itself**`"] --> CO03b["`It shows the **setup** and waits for a press of **Approve**`"] --> CO07
  CO07 -- no --> CO07b["`The person's **default council** sits`"] --> CO06
  CO07 -- yes --> CO06{"`Can **every seat run**?`"}
  CO06 -- no --> CO06b["`**Refused** in plain words, with what would work`"]
  CO06 -- yes --> CO23["`**Status message** posted. Each seat answers **alone**`"]
  CO23 --> CO19{"`Is a seat **without an answer**?`"}
  CO19 -- yes --> CO20["`**Waits for the person**: a button to wait, retry, replace, use the answers or stop`"]
  CO20 --> CO19
  CO19 -- no --> CO42["`The status message shows **where the seats agree** and **what is still disputed**`"]
  CO42 --> CO13{"`Is debate **on**, and is another round **useful**?`"}
  CO13 -- yes --> CO16{"`Has the **checkpoint** passed?`"}
  CO16 -- no --> CO14["`Seats **read each other** and answer again`"] --> CO19
  CO16 -- yes --> CO16b["`The chat says **whether another round is worth it**, and **waits for the person's OK**`"] --> CO14
  CO13 -- no --> CO29q{"`Did the chat write **the one answer**?`"}
  CO29q -- yes --> CO29["`**The one answer** is the chat's reply`"]
  CO29q -- no --> CO39["`**Council stuck closing**. **Finish with saved replies** writes it. No seat runs again`"] --> CO29
  CO29 --> CO31q{"`A **follow-up** comes. Are the **seats still kept**?`"}
  CO31q -- yes --> CO31["`It goes to **the same seats**`"]
  CO31q -- no --> CO40["`The chat says the **seats expired** and offers a **fresh council** from the saved question and answers`"]
```

> [!warning] Not true yet
> - `CO03` `CO04` `CO11` `CO21` `CO25` `CO26` `CO33` `CO36` `CO41`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - Table rows or settings marked for `CO07` `CO29` `CO39` are not yet verified in full.
> - `CO33` seat answers to the old question that ended just before a correction stay queued and reach the chat as news, which starts an extra summary before the corrected answers.

## Where does it live, and how do I start it?

- **The Hub** owns councils: it makes the seats, runs them as workers, and shows the status message. No engine's own council or helper runs (see [`EN`](207-engines-and-presets.md)).
- **In a chat:** the person asks in plain words, in any language. The chat's model reads the request. There is **no fixed phrase and no command**.
- **MCP:** the Hub's tool `hub_council`, with `start`, `continue`, `inspect` and `stop`. The chat's model uses it, never a person.
- **Board:** the Settings page sets each person's **Default council** and **Named councils**. A council on the Background tasks page has a **Stop** button (`CO38`).
- **CLI:** none.

## How does a council start?

- **When** a person asks for a council in plain words, the chat's model starts one. ✅ `CO01`
- **When** the person asked, the council **starts immediately**, with no second approval. ✅ `CO02`
- **When** the chat wants a council **by itself**, it shows the whole setup first. **Only a press of Approve** starts it, and **Withdraw** means it never starts ([`AP`](212-approve.md)). ⚠️ `CO03`
- **Any chat** can run a council, **General** included. ⚠️ `CO04`
- A council works **the same in a Telegram chat** as on Discord. ⚠️ `CO41`

## Who sits on it?

- The chat names seats **in plain words**: any mix of agent setups, models and machines, each with an optional angle. ✅ `CO05`
- **If** a seat cannot run, the start is refused **in plain words**, with what would work. Nothing is swapped. ✅ `CO06`
- **With no seats named**, the person's **default council** sits. Without one, **3 seats** of their own default agent setup sit, each with its own angle. A person **never gets another person's setup**, and the Hub never picks a mix by itself. **If** no default exists for the person anywhere, nothing starts, and the chat says so. ✅ `CO07`
- A person **asks for a named council** by its name, for example "the money council". ✅ `CO09`
- A council has **at most 12 seats**. ⚠️ `CO11`
- The chat writes **the question and each seat's brief**. Each seat answers **alone** and never sees another's answer in round 1. ✅ `CO12`

## How do the rounds go?

- Debate is **opt-in**: at the start, or later on the person's word. ✅ `CO13`
- In a debate, each seat reads the **other answers word for word**, in its **same conversation**. ✅ `CO14`
- Once debate is on, **the chat decides** whether another round is useful. No fixed number of rounds. ✅ `CO15`
- **When** the checkpoint passes, the round in progress **finishes**. Another round **waits for the person's OK**, in words: more minutes or a number of rounds. Another round is the person's own request ([`X11`](000-everywhere.md)), not a yes of [`X08`](000-everywhere.md), so words are fine there. ✅ `CO16`
- The checkpoint is **10 minutes** by default. At it, the chat says **whether another round is worth it, and why**, from where the seats agree and what is still disputed (`CO42`). ✅ `CO16`
- **After each round**, the chat writes **where the seats agree** and **what is still disputed**, and the status message shows it. ✅ `CO42`
- **If** a seat shows **no output for 5 minutes**, or runs **30 minutes** on one attempt, the chat gets one line. **Time alone never stops** a council or a seat. Only the person stops it. ✅ `CO17`

## What if a seat gives no answer?

- **If** a seat fails, is cut off or is refused, the council **waits for the person**. One line names **who, why and a next step**, with **a button for each choice** ([`X10`](000-everywhere.md)). ✅ `CO19`
- The other seats **keep working**, and every answer is **kept**. Nothing reruns, is replaced or left out **without the person's word**. ✅ `CO20`
- A fallback setup the person set is **their word** for a seat on a used-up plan (`CO44`). ✅ `CO20`
- The person chooses with a button: **wait, retry** (same seat, same conversation), **replace, use the answers in**, or **stop**. ⚠️ `CO21`
- **While** the plan a seat runs on is used up ([`LG14`](208-logins-and-usage.md)), the seat runs on **its chat's person's fallback setup** ([`EN32`](207-engines-and-presets.md)), if they set one, and the council's **one line** in the chat says so. **When** the fallback runs on another engine, the seat starts a **fresh conversation** that holds the round's answers so far, since another engine cannot keep the same one (`CO14`). ✅ `CO44`
- With **no fallback set**, a seat that waits for its **plan window** has not failed (see [`LG`](208-logins-and-usage.md)). It starts by itself once the window allows it. Meanwhile the person may choose with a button: wait, use the answers in, or stop. ⚠️ `CO26`
- **When** a council needs the person, **General** gets one line too, with a link on Discord. ✅ `CO22`

## While it runs

- **One status message**, posted at the start and **edited in place**, shows the council's progress (see [`PC`](202-progress.md)). ✅ `CO23`
- The status message shows the council's **cost so far**: the cost of its seats' turns ([`LG19`](208-logins-and-usage.md)), marked **at API prices** on a plan. With no price known it says **"no cost recorded"**, never 0. The cost is **shown only** and limits nothing. ✅ `CO43`
- While a council runs, the chat's machine **keeps 1 slot free** for the chat, so it still answers ([`SL`](205-slots.md)). ✅ `CO27`
- The person **keeps talking** with the chat. A question or another topic changes nothing about the council. ⚠️ `CO25`
- Council news reaches the chat **one turn at a time**, in order with the person's messages. A later message cannot jump ahead. ✅ `CO28`
- **When** the person corrects the question, the chat **stops the outdated seat work** at **its next turn**, after the turn it is in, and keeps the answers the correction does not touch. ⚠️ `CO33`
- Answers to the outdated question that are already **queued** for the chat are dropped by the correction and never reach the chat as news. 🔲 `CO33`
- **When** the person says stop, nothing new starts and running seats are asked to end. The answers stay. ✅ `CO35`
- A person can stop a council with its **Stop** button on the Board ([`BD53`](218-the-board.md)). It needs no agent, so it works while the chat's machine is asleep or the chat is busy. The council stops as if the person said stop (`CO35`), and the chat gets one line that says it was stopped on the Board. ✅ `CO38`
- **When** the chat that runs a council is **archived**, the council stops as if the person said stop (`CO35`), and its seats go immediately (`CO32`). An archive is the person's stop too ([`CH17`](204-chats.md)). ✅ `CO37`

## What comes out?

- The council's answer is **the chat's one reply** in its own chat. A reply that does not close the council completes nothing, and the status message says so. ✅ `CO29`
- **When** every seat has answered but the chat wrote no answer, the council is **stuck closing**. The line in the chat and the Board warning offer a **Finish with saved replies** button. It writes the council's one answer from the answers already in, and **no seat runs again**. ✅ `CO39`
- Seat answers stay **out of the chat's history and its harvest**. The council's answer goes in both. ✅ `CO30`
- **When** the person asks a follow-up **while the seats are kept** (`CO32`), it goes to **the same seats**, in their same conversations, and a new checkpoint period starts. ✅ `CO31`
- **When** a follow-up comes after the seats were removed (`CO32`), the chat says the **seats expired** and offers a **fresh council** that starts from the saved question and answers. The person's yes starts it ([`X10`](000-everywhere.md)). ✅ `CO40`
- Seats stay **24 hours** after a council completes, for a follow-up. A stopped council's seats go **immediately**. Removing them is the Hub's **Delete finished workers' files** permission ([`X08`](000-everywhere.md)). ✅ `CO32`
- The person **never starts, stops or removes a seat**. Seats never show among chats or warnings on the Board. Where they show on the Background tasks page is [`WK15`](209-workers.md). ⚠️ `CO36`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| The chat proposes one | A council is proposed. Question, Context, Participants (Seat {n} · Model · Machine · Brief), Debate. Press Approve to start this council. Otherwise it does not start. Buttons **✅ Approve** **❌ Withdraw** ✅ | `CO03` |
| Status message | **Council:** {question} / round {round} · question v{revision} · {stage} · {answered} of {required} answered · {time} / • {seat}: {state} | `CO23` |
| Status message, after a round ✅ | Agree: {points} · Still disputed: {points} | `CO42` |
| Status message, cost ✅ | Cost so far: {cost} · {cost} at API prices · no price recorded | `CO43` |
| Seats on the fallback ✅ | Council "{label}": {names} run on {fallback}, because the plan for {provider} is used up. | `CO44` |
| A seat gives no answer | Council "{label}": no answer from {names}. {causes}. The other participants keep working. Nothing is rerun, replaced or left out without your word. Buttons: Wait, Retry, Replace, Use the answers in, Stop the council. ✅ | `CO19` |
| In General | Council "{label}" needs you: {need}. {link} | `CO22` |
| 5 silent minutes | Council "{label}": no output observed from {name} for {minutes} min. It is still running and nothing was stopped. Say stop if you want the council ended. | `CO17` |
| 30 minutes on one attempt | Council "{label}": {name} has been on its current attempt for {minutes} min. It is still running and nothing was stopped or rerun. Say stop if you want the council ended. | `CO17` |
| Checkpoint passed | Council "{label}": the {minutes}-minute checkpoint has passed. The round in progress may finish, but another round waits for your OK. Say how far to go: another interval, or a number of further rounds. | `CO16` |
| Plan window ⚠️ | Waiting for your choice. The seat starts by itself once its plan window allows it, and nothing is rerun. Buttons: Wait, Use the answers in, Stop the council. | `CO26` |
| No answer written ⚠️ [`X03`](000-everywhere.md) | The master's turn has ended and the council's result was not recorded. Nothing will be sent again. Button **Finish with saved replies** ⚠️ | `CO29` `CO39` |
| Board warning ⚠️ [`X03`](000-everywhere.md) | {chat}: council could not finish closing. Button **Finish with saved replies** ⚠️ | `CO39` [`X03`](000-everywhere.md) |
| Stopped on the Board ✅ | Council "{label}" was stopped on the Board. Nothing new starts, and the answers already in are kept. | `CO38` |
| Follow-up after the seats expired ✅ | Council "{label}": its seats were removed {hours} hours after it completed, so they cannot be asked more. A fresh council can start from its saved question and answers. | `CO40` |

<details><summary>Why a seat has no answer (the fixed list)</summary>

its attempt was interrupted after it started · it is not shown that its process has ended · its attempt was stopped · it failed before it received the task · its job was refused before it ran · the earlier council gave up on this seat · its configured worker, model or machine no longer matches what was approved · the approved seat was no longer free at the approval · its job is no longer in the queue · it waits for its plan window, which is paused for seat work or used up until it resets; nothing has failed · the reason is not recorded

</details>

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Default council | The seats a council gets when the chat names none: one row per seat, with its setup, machine and angle. | none: 3 seats of the person's own default agent setup | each person, Board Settings |
| Named councils | Saved seat lists a person asks for by name. | none | each person, Board Settings |
| Council asks to continue after | After this long, the chat says whether another round is worth it, and another round waits for the person's OK (`CO16`). | 10 minutes | Board |
| Report a silent worker after | A seat with no output this long gets one line in the chat. Nothing stops. | 5 minutes | Board |
| Report a long attempt after | A seat on one attempt this long gets one line in the chat. Nothing stops. | 30 minutes | Board |
| Follow-up questions for | How long seats stay after a council completes, for a follow-up. | 24 hours | Board |
| Most members in a council ⚠️ | The most seats one council may have (`CO11`). | 12 | Board |
| Default seats ⚠️ | How many seats of the person's own default agent setup sit when they have no default council (`CO07`). | 3 | each person, Board |

## Acceptance tests

The build turns each of these into an automated test.

- Ask a chat for "a council of three on this question". A status message appears immediately, and one answer comes at the end.
- Let a chat propose a council by itself and press **Approve**: the council starts. Let it propose another and press **Withdraw**: that one never starts.
- Ask without naming seats: the seats on the status message use your own default setup.
- Ask for a debate, then keep chatting: the chat answers you while the status message changes.
- Start a council, then archive its chat. The seats stop, and the Background tasks page shows them stopped.
- Start a council, put the chat's machine to sleep, and press **Stop** on the council on the Board. The seats stop, and the chat has a line that says the council was stopped on the Board.
- Let every seat answer, then end the chat's turn without an answer. Press **Finish with saved replies**: the one answer appears in the chat, and no seat ran again.
- Ask a follow-up 25 hours after a council completed. The chat says the seats expired and offers a fresh council. Say yes: it starts with the saved question and answers.
- Correct the question while the chat is in a turn: the chat acts on it at its next turn.
- Ask for a council in a Telegram chat: a status message appears, and one answer comes at the end.
- Ask for a debate on a question the seats split on: after round 1 the status message shows where they agree and what is still disputed. At 10 minutes the chat says whether another round is worth it and why, and no new round starts until you say so. Nothing is stopped by time.
- Run a council on a key and one on a plan: each status message shows a cost so far, the plan's marked at API prices.
- Set a fallback setup, use up the plan of a default council's seats, and ask for a council: the seats run on the fallback, and one line in the chat says so.

<details><summary>Retired rules</summary>

- `/council <question>` with fixed seats on one machine → a request in plain words, seats made per council (28 Sep, 5 Oct)
- Seats as hand-written agents in the settings file → throwaway workers (5 Oct)
- The chat always asks who sits → a per-person default council (7 Oct)
- The Hub picks a mix of engines → the person's default, never a fixed mix (7 and 8 Oct)
- A 15-minute limit → 30 minutes for all rounds, then ask (28 Sep)
- An automatic stop on time → a line only, the person stops it (28 Sep)
- A failed council ends with nothing to choose → a missing seat waits for the person's choice (6 Oct)
- A council read private notes and is marked sensitive → fell with the access rules (6 Oct)
- A council keeps running when its chat is archived → it stops, [`CH17`](204-chats.md) `CO37` (7 Nov)
- A typed choice when a seat gives no answer → a button for each choice, `CO19` `CO21` `CO26` (29 Oct)
- A follow-up always goes to the same seats → after the seats are removed, the chat offers a fresh council, `CO31` `CO40` (7 Nov)
- Seats show on the Workers page as rows of their own → only inside their council's card, `CO36` (7 Nov)
- A council the chat proposes starts with the approving reaction → the Approve button, `CO03` [`AP01`](212-approve.md) (8 Nov)
- A person never gets another person's setup, `CO08`, and no default anywhere starts nothing, `CO10` → part of `CO07` (29 Nov)
- Time alone never stops a council, `CO18` → part of `CO17` (29 Nov)
- The status message pace, `CO24` → the edit pace of [`PC05`](202-progress.md) (29 Nov)
- A worker cannot start a council, `CO34` → [`WK19`](209-workers.md) (29 Nov)
- A message that starts with "/council" is an ordinary message → [`X10`](000-everywhere.md) (29 Nov)
- A checkpoint at 30 minutes → at 10 minutes by default, where the chat says whether another round is worth it, `CO16` (29 Nov)
- The status message shows progress only → also where the seats agree, what is still disputed, and the cost so far, `CO42` `CO43` (29 Nov)
- A seat on a used-up plan waits for its window → it runs on its person's fallback setup, which counts as their word, and waits only with none set, `CO20` `CO26` `CO44` (29 Nov)

</details>
