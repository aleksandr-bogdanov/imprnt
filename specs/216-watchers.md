# Watchers

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

> [!note] Out of scope for now
> Watchers and the morning digest are in the backlog. Nothing on this page is built.

> [!note] Not in the first build
> The first build builds the Hub's architecture, not watchers. This page stays as the watchers' design, and its unbuilt rules wait for a later build.

## In one minute

- A **watcher** checks 1 source on a schedule and tells a chat what is new. It is **code with no hands**: no model runs while it checks. `WA01` `WA05`
- There are 2 kinds. The **Sentry digest** is 1 message each morning about app errors. **Hunts** search a market. `WA22` `WA28`
- In a hunt, **code sorts** every listing first. Every drop names **the exact rule** that dropped it. `WA09` `WA18`
- What code cannot sort goes to the **triage master**, a model with no tools. Its "tell" reaches the person's chat. `WA13` `WA15`
- When a model plan **pauses background work**, only triage waits. The checks and the price alerts **keep running**, because they need no model. `WA41`
- The **Board** shows every watcher, and a person **pauses** it or changes its **schedule** there. `WA02` `WA03` `WA29`

Words on this page:
- **Hub**: the program that runs the household's chats and their assistants. The **Board** is its web page.
- **Watch file**: 1 file per search. It holds what to look for, the hard rules, the tell line, and notes for the master.
- **Hard rule**: a number or a word list that code applies, for example a maximum price.
- **Tell line**: the price at or under which a listing goes straight to the person.
- **Owner**: the chat a watch file names. It gets the finds.
- **Triage master**: a model with no tools. It answers each listing with tell, ignore or draft.
- **Audit**: every listing of every run, with what happened to it and why. It is a file and a message in the audit chat.

```mermaid
flowchart TD
  WA01["`The **schedule** time passes`"] --> WA03{"`Is the watcher **paused** on the Board?`"}
  WA03 -- yes --> WA03b["`**Nothing runs**`"]
  WA03 -- no --> WA26{"`Did the source give an answer the watcher **can read**?`"}
  WA26 -- no --> WA26b["`**Nothing posted**, nothing forgotten. Status warns once it is late`"]
  WA26 -- yes --> WA22q{"`Is it the **Sentry digest**?`"}
  WA22q -- yes --> WA22["`**1 morning message**: new issues, issues that grew or fell`"]
  WA22q -- "no, a hunt" --> WA07{"`Is the **watch file** valid?`"}
  WA07 -- no --> WA07b["`**Refused**. The audit and Status say why`"]
  WA07 -- yes --> WA09{"`Does the listing fail a **hard rule**, or was it seen at this price **since the watch last changed**?`"}
  WA09 -- yes --> WA18["`**Dropped**. The rule and the margin go into the audit`"]
  WA09 -- no --> WA04{"`Is it at or under the **tell line**?`"}
  WA04 -- yes --> WA04b["`The owner's chat gets it **in this run**`"]
  WA04 -- no --> WA40{"`Does the watch file say **tell only**?`"}
  WA40 -- yes --> WA18
  WA40 -- no --> WA34{"`Is there a **triage master**?`"}
  WA34 -- no --> WA34b["`The owner's chat gets it as a **look**. No model runs`"]
  WA34 -- yes --> WA13{"`Does the triage master say **tell**?`"}
  WA13 -- yes --> WA15["`The owner's chat gets **1 line**`"]
  WA13 -- "no, ignore or draft" --> WA15b["`**Kept in the audit**`"]
```

> [!warning] Not true yet
> - `WA01` to `WA42` are not built. The Board has a placeholder page, but no watcher runtime.

## Where does it live, and how do I start it?

- **The Hub** owns watchers. It runs each one on its own timer on its machine, keeps what each saw, and delivers its lines.
- **The Board** shows every watcher: what it watches, its schedule, machine, which chats it tells, last run and last finds. A person pauses it and changes its schedule there (`WA02` `WA03`). 🔲 `WA29`
- **MCP:** the Hub's watchers tool, read only. A chat lists the watchers, their finds and the audit of 1 watcher.
- A person does not start a watcher by hand. The schedule starts it.

## When does it run?

- A hunt runs **every 30 minutes** by default. The Sentry digest runs **once each morning**. 🔲 `WA01`
- A person changes the **schedule** on the Board, to one of a **fixed set of intervals** or **once a day** at a set time. Any other value is refused. The new schedule works from the Hub's next round. 🔲 `WA02`
- A person **pauses** and **resumes** a watcher on the Board. A paused watcher runs nothing and keeps its schedule. 🔲 `WA03`
- **When** a listing is at or under the tell line, the owner's chat gets it **in the same run**. No model runs in between. 🔲 `WA04`

## What does a hunt read, and how does code sort it?

- A watcher is **code with no hands**: it fetches, compares with its last run, and writes lines. 🔲 `WA05`
- Each search is **1 watch file**. The hunt reads every file of its folder on every run. 🔲 `WA06`
- A file with an unknown rule or a wrong value is **refused whole**. It never runs, and the audit and Status say why. 🔲 `WA07`
- Hard rules are a **closed list**: lowest and highest price, distance, excluded words, seller kind, deal temperature, wanted ads, rental ads. 🔲 `WA08`
- Code applies the hard rules first. The first rule a listing fails **drops** it, with the rule's name and the number it missed by. 🔲 `WA09`
- A wish that is not on the closed list is a **note for the master**, never a drop. 🔲 `WA10`
- A listing that lacks the fact a rule needs **passes** that rule: an unknown price is not too high. 🔲 `WA31`
- A watch file can say **tell only**: a listing above the tell line is then dropped, never judged. 🔲 `WA40`
- A **price change** since the last run is tracked: the listing's row carries the old price and the new one. 🔲 `WA11`
- A listing already told comes back only on a fall of **5%** or more. A fall across the tell line also brings it back. 🔲 `WA32`
- A listing missing from complete runs for **14 days** leaves the records. 🔲 `WA36`
- Text from a listing reaches the triage master only **as data**. Each labelled field is 1 line, cut to length, with no control characters. 🔲 `WA12`

## Who judges a listing, and who is told?

- What code cannot sort goes to the **triage master** in **1 batch per run**. It has **no tools**. It answers each listing with **tell**, **ignore** or **draft**. An answer in any other shape counts as **no verdict**, never as a guess. 🔲 `WA13`
- A **tell** reaches the owner's chat as 1 line. An ignore and a draft stay in the audit. Nobody sends a draft without the person. 🔲 `WA15`
- With **no triage master**, a listing code cannot sort goes to its owner as a **look**. No model runs. 🔲 `WA34`
- **If** the triage master gives no verdict **3 times** in a row, finds go to their owner as looks. General is told **once**. 🔲 `WA35`
- The owner's chat is a **full master**: it reads, discusses and acts on a find like on any message. 🔲 `WA16`
- A watcher's lines are **never read as instructions**: they stay out of the conversation each chat's model is given. 🔲 `WA17`
- **At a plan's background work threshold** ([`LG15`](208-logins-and-usage.md)), **only triage waits**, and Status says why. The checks, the tells at or under the tell line and the Sentry digest run as usual, because no model runs in them. 🔲 `WA41`

## What does the audit show?

- Every listing of every run goes into the **audit file**, dropped ones too. Each row has its outcome, the exact rule, and who was told. 🔲 `WA18`
- The **audit chat** gets 1 readable message per run: each listing, what happened, and **which chat** was told. 🔲 `WA19`
- A repeat of the last run's drop goes into the audit file, **not the audit chat**. So does a listing seen before. 🔲 `WA33`
- A person reads the finds and the audit **from any chat**. The chat's model reads them with the watchers tool. 🔲 `WA20`
- A person asks a chat to **change or remove** a watch, and the change stays. 🔲 `WA21`
- **After** a watch changes, its next run **checks again every listing it already knows**, and reports each one that fits now as if it were new. 🔲 `WA42`

## What does the Sentry digest say?

- **Each morning** the digest chat gets **1 message**: the new issues, and the issues that **grew or fell**. 🔲 `WA22`
- A new Sentry issue gets its own line at **10 events** or more. Fewer are counted in 1 line. An issue still open after **7 days** gets 1 line, once. 🔲 `WA39`
- The digest goes to a chat whose machine is **always on** at that hour. 🔲 `WA23`
- A person reads the digest and **asks the chat to fix** an issue. The chat starts workers ([`WK`](209-workers.md)) and reports back in plain words. 🔲 `WA24`
- A person approves a fix with **1 press** ([`AP`](212-approve.md)), and the chat hands the finding to a worker by itself. 🔲 `WA25`

## What if it fails?

- **If** a run fails, it posts nothing and keeps what it knew. Status warns once the watcher is late by its interval and a grace. 🔲 `WA26`
- **If** 1 search of a hunt fails, the run keeps the other searches' finds and **removes nothing**. 🔲 `WA37`
- A source that **answered normally with no listings** is a normal run: nothing is for sale. Only an **error** or an answer the watcher **cannot read** counts as a failure. 🔲 `WA38`

## Who can add a source?

- The Hub ships **1 reader**, for Sentry. Every hunt source is a **module of the household's own** in its plugin folder, never part of the Hub. 🔲 `WA28`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| A hit 🔲 | {watch}: {title} - {price} (was {old price}) {link} | `WA04` [`X03`](000-everywhere.md) |
| A tell | {watch}: {why} - {title} {price} {link} | `WA15` |
| A look 🔲 | {watch}: look - {title} - {price} {link} ({reason}) | `WA34` [`X03`](000-everywhere.md) |
| The audit chat 🔲 | {source} {time}: {n} listings, {n} notified, {n} to triage, {n} dropped. Then 1 line per listing. | `WA19` |
| The Sentry digest | Sentry, {weekday} {date}: {n} new, {n} changed, {n} still open after a week. {n} more under 10 events. | `WA22` `WA39` |
| Triage keeps failing 🔲 | Deal triage for {watch} ({master}) has given no verdict {n} times in a row. Until it answers again, finds go to their owner without a verdict. | `WA35` |
| Status, refused file 🔲 | {watcher}: hunt spec {file} is refused; fix it | [`X07`](000-everywhere.md) |
| Status, module missing 🔲 | {watcher}: source module {source} is not here; fix it | [`X07`](000-everywhere.md) |
| Status, triage late 🔲 | {watcher}: triage unanswered for {age}; check the log | [`X07`](000-everywhere.md) |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Schedule 🔲 | How often the watcher runs: 15 or 30 minutes, 1, 2 or 6 hours, or once a day at a set time (`WA02`). | every 30 minutes for a hunt, once each morning for the digest | Board |
| Paused | Stops the watcher until a person resumes it. | off: it runs | Board |
| Watch files | 1 per search: what to look for, the hard rules, the tell line, notes for the master. | none: the hunt searches nothing | the person's watch folder |
| Triage master | The chat that judges what code cannot sort. | none: such listings go to their owner as a look | Board |
| Audit chat | The chat that gets each run's audit message. | none: the hunt cannot start | Board |
| Digest chat | The chat that gets the Sentry message. | none: the digest cannot start | Board |
| New issue line | How many events a new Sentry issue needs for its own line. | 10 | Board |
| Reminder | When an open Sentry issue gets 1 "still open" line. | 7 days | Board |
| Sentry search | Which issues the digest asks Sentry for. | unresolved issues | Board |
| Told again on a fall 🔲 | How far a told listing's price must fall before it is told again (`WA32`). | 5% | Board |
| Triage tries 🔲 | Missed verdicts in a row before finds go to their owner as looks (`WA35`). | 3 | Board |
| Missing listing kept 🔲 | How long a listing missing from complete runs stays in the records (`WA36`). | 14 days | Board |
| Late grace 🔲 | How long past its interval a watcher may run before Status warns (`WA26`). | 5 minutes | Board |
| Plugin folder | Where this machine keeps its hunt modules. | none: no hunt runs on this machine | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Open the Board's watchers: every watcher shows its last run and its last finds.
- Pause a watcher, wait past its schedule: its last run does not change. Resume it.
- Ask a chat "what did the watchers drop today, and why?": each answer names a rule and a number.
- Bring a plan to its background work threshold: a listing under the tell line still reaches its owner in that run, and only triage waits.
- Let a hunt drop a listing at 250 for a highest price of 200, then raise the highest price to 300: the next run reports that listing.
- Let the source answer normally with no listings where the last run had some: the run counts as normal, and Status shows no warning.

<details><summary>Retired rules</summary>

- Watchers stay loud, nothing silenced → a person pauses each on the Board (7 Oct)
- A marker symbol around listing text → code wraps it as data (13 Sep)
- Agents with tools never read watcher text → masters read the finds (27 Sep)
- Sentry digest in a laptop chat, fixed by a pasted issue id → an always-on machine's chat, no paste step (27 Sep)
- No listings where the last run had some is a failure → an empty answer is a normal run, only an error or an unreadable answer fails, `WA38` (7 Nov)
- `WA14` an answer in another shape is unreadable → folded into `WA13` (29 Nov)
- `WA27` a watcher's warning names the one thing to do → [`X07`](000-everywhere.md) (29 Nov)
- `WA30` the schedules the Board offers → folded into `WA02`, the values in its setting (29 Nov)
- The Board's confirmation lines, a watcher's card and the finds it shows → left to the design (29 Nov)

</details>
