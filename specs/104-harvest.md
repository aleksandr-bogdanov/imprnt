# Harvest

Draft, checked against commit `89c68f3` · ✅ works (a test proves it) · ⚠️ differs or has no test · 🔲 not built · 📐 a principle, no code test

## In one minute

- A **harvest** saves what a conversation learned into the person's notes. A model reads the new messages, picks out what is worth keeping (a new dose, a booked appointment, a decision), and saves it with the **Save tool**, as it would if asked to save it. Small talk saves nothing. `HV07` `HV11`
- A person or an agent starts it through Core's **Harvest tool**, with `start` and then `finish`. **Code, not the model, decides** whether it worked. `HV20`
- A harvest is **all or nothing**. It writes **its own git branch** of the vault, and Core **merges** the branch only when **everything saved** and the check found no new problem. Otherwise **nothing is merged** and the next harvest reads the same messages. It **never deletes** a note. `HV19` `HV22` `HV33` `HV34` `HV35`
- A person can ask to **harvest again from a point** they name, such as "since Monday". **When a message is older than what a note says, the note stays as it is**, and the model checks the Undo tool for what the person undid before it saves a fact again. `HV37` `HV38`
- **With the Hub**, the Hub harvests **every chat at 3:00**, unless the chat is set to harvest **only before a compact** or **never**, **one chat after another**, and **immediately** when a person asks in any words. A harvest gives its slot to a person's message, and runs again later. The chat shows a line with **Show changes**, and a failure shows on the Board. See the last section. `HV01` `HV02` `HV03` `HV13` `HV39`

Words on this page:
- **Vault**: the person's notes, as files in a git repository. **imprnt Core** (Core) keeps it.
- **Harvester**: the model session that does the harvest.
- **Branch**: a separate line of changes in the vault's git repository. **Core merges** a branch to put its changes into the vault, or **drops** it to throw them away.
- **Start point**: the message a harvest reads from. By default it is the first message after the last harvest.

```mermaid
flowchart TD
  HV02["`A person or an agent **asks to harvest**, maybe **from a point** they name`"] --> HV07{"`Does the conversation have messages since the **last harvest**, or since the **point** named?`"}
  HV07 -- no --> HV12["`Done, **nothing to save**`"]
  HV07 -- yes --> HV11["`Core **checks the vault** and makes the harvest's **branch**. The harvester saves into it with the **Save tool**`"]
  HV11 --> HV17{"`Did the harvester reach **finish** inside the **time limit**?`"}
  HV17 -- no --> HV22
  HV17 -- yes --> HV19{"`Is core free of **unsaved notes**, failed saves and **new check problems**?`"}
  HV19 -- yes --> HV33["`Core **merges** the branch and deletes it`"] --> HV13["`The Harvest tool **names the notes** it saved. Each save can be **undone**`"]
  HV19 -- no --> HV22["`**Failed. Nothing is merged**, and core **drops** the branch. The answer gives the **reason**`"]
  HV22 --> HV22b["`The next harvest **reads the same messages**`"]
```

> [!warning] Not true yet
> - `HV11` Core undoes writes into the shared household folder and fails the harvest.

## Where does it live, and how do I start it?

- **imprnt Core** owns the harvest: it makes the harvest's branch, records it, and after the harvest compares, checks, merges and writes the result.
- **MCP:** Core's **Harvest tool** `harvest`, with `start` and then `finish`. `start` takes a **start point** and a **model**, both optional (`HV38`). A model has no other way to harvest ([`X33`](000-everywhere.md)).
- **Without the Hub**, a person asks their agent to harvest, in any words. The agent carries it out with the Harvest tool.

## What does it read?

- The harvest reads the conversation's messages from its **start point** on: the last harvest by default, or an earlier point a person named (`HV38`). Core keeps no copy of chats: the Harvest tool's `start` says where to begin, and the agent reads its own conversation from there. ✅ `HV07`
- **If** the agent cannot read a message, it skips it and **names it**. ✅ `HV08`
- The harvester has **files, commands and the vault's tools**, like any agent. 📐 `HV09`
- The harvester follows **the Vault Rules** ([`RL`](107-rules.md)) **and Core's harvest steps**, and nothing else. A program that starts a harvest adds no rules of its own. ✅ `HV10`

## What does it save?

- A person's harvest writes **into that person's vault**, with the Save tool ([`IG01`](101-save-a-note.md)). ✅ `HV11`
- A harvest that **saves nothing** is a success. ✅ `HV12`
- A harvest **never deletes a note**. A note is deleted only when a person asks for it ([`X08`](000-everywhere.md)). ✅ `HV34`
- **When** it saves notes, the Harvest tool's answer **names them**, and each save is a commit the **Undo tool** can revert ([`X37`](000-everywhere.md)). ✅ `HV13`
- **When** a harvest a person asked for saves nothing, the agent says **"Nothing worth keeping this time."** ✅ `HV14`
- **When** a harvest meets a fact that conflicts with one already in a note, the harvest's steps tell the model that a message older than what the note says leaves the note as it is, so a morning message harvested at night never overwrites a correction made in the afternoon. Which fact is current is the model's judgement; code never orders facts ([`IG45`](101-save-a-note.md)). 📐 `HV37`
- **When** a person asks, in words, to **harvest again from a point**, such as "since Monday" or "from the message about the car", the agent starts the harvest with that **start point**, and with the **model** the person named, if any. It reads from that point to the newest message, and facts already in the notes are not saved twice. Naming a model is for that harvest only. ✅ `HV38`

## How does it share the vault?

- **A harvest is all or nothing**, through **its own branch** of the vault. Saves made meanwhile never wait for it, and it never waits for them. **When** everything saved, Core **merges the branch** into the vault. **When** anything did not save, or the harvest was cut off before it ended, Core **drops the branch**: nothing is merged, and the next harvest reads the same messages from the same start point. ✅ `HV33`
- The branch has **its own working copy** of the vault. Raw records of **256 KB or more are linked** into it, never copied, so a harvest starts as fast in a vault with gigabytes of scans. ✅ `HV33`
- **If** something else changed the same lines while the harvest ran, the harvest **fails** and merges nothing. The next harvest reads the same messages on top of the new lines. ✅ `HV33`
- The vault's index, tag list and review list are **never merged**. Vault Check rebuilds them after each merge. ✅ `HV33`
- Core runs **Vault Check before the harvest starts**, and again before it merges, on the **joined result**: its branch merged onto the vault as the vault is at that moment, before that result becomes the vault ([`VC09`](103-vault-check.md)). **If** the joined result has a problem the first check did not have, such as a link to a note that does not exist, the harvest **fails** and nothing merges, also when a change on the vault's side caused it. Problems the vault already had do not fail it. Reminders, such as one tag written two ways, never fail a harvest, the same as a save ([`IG05`](101-save-a-note.md)). ✅ `HV35`

> [!note] For the build
> Each of these needs a guard and a test:
> - A machine stops during a merge: the next run finishes it or drops it, and never leaves half a merge.
> - The branch needs its own working copy of the vault, or the harvester's writes land in the files other sessions use.

## When does it stop?

- **Without the Hub**, Core fails a harvest that finishes after its **time limit**, 1 hour. Nothing stops it after silent minutes. ✅ `HV17`

## What if it fails?

- **If** the harvester lists anything **unsaved**, which is only what a save was refused for and could not be redone, never an open question or a remark, or a save returns an error and is not redone, the **whole** harvest fails. A search with no hits is no failure. Core keeps **why it refused** each save that is not redone, in its own words from its last refusal of that save. A note refused only because another note of the same save was refused names that note with its reason. ✅ `HV19`
- **Code** decides from the vault and Core's result, **never from the model's words**. ✅ `HV20`
- It also fails **if** it cannot start, or its branch changes after it finished. A file or folder in the vault it cannot read, which the answer names, or a Vault Check that did not finish fails it too. ✅ `HV21`
- A failed harvest **saves nothing**. The Harvest tool's answer gives **the reason**: something was unsaved, a save failed and was not redone (each save named with why Core refused it, on one line, such as "the new text of life/boiler (The note has no tags, or no title: it has no tags)"), something changed the same lines meanwhile, the branch changed after the finish step, a note could not be read, Vault Check did not finish, the harvest ran past its time limit, or it could not start. ✅ `HV22`

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Time limit | Core fails a harvest that finishes later than this. | 1 hour | Core settings |

## Acceptance tests

The build turns each of these into an automated test.

- Ask an agent to harvest a conversation that decided something: the Harvest tool names a note that holds the decision. A conversation of small talk saves nothing.
- Start a harvest and make one save fail: the harvest fails, and the vault is exactly as it was before it started.
- Start a harvest whose writes link a note that does not exist: it fails, and nothing is merged.
- After a harvest that saved nothing, ask to harvest again since Monday with another model: it reads from Monday's first message, with that model, and names what it saved.
- Save "plumber on Thursday" in the afternoon, then harvest a morning message that said "plumber on Friday": the note says Thursday.
- Save a wrong booking date, undo it with the Undo tool, then harvest that conversation: the date is not saved. Say the date again and harvest: it is saved.
- Let a harvest finish after 1 hour: it fails, and nothing is merged.

<details><summary>Retired rules</summary>

- `HV40` harvest start lists what the person undid, and code leaves out a write that would put an undone line or value back → the harvest's steps tell the model to check the Undo tool, and what it saves again is its judgement (15 Dec)
- `HV37` the fact said later wins by the time the model gives, and an order that cannot be told is no failure → the steps tell the model that an older message leaves the note as it is (15 Dec)

- A harvest never reads the Hub's own lines → it reads them, except progress cards and save lines, so a yes given with a reaction reaches the notes, `HV07` (7 Nov)
- Harvesting turned on with the approving reaction → the Approve button, `HV06` `HV27` [`AP01`](212-approve.md) (8 Nov)

- Harvest a quiet chat, "wrap it up" → daily and on request (12 Oct)
- A fixed phrase "harvest this" the Hub matches → the chat model's call, through the Hub (15 Oct)
- One note per topic → the vault's own rules decide (11 Oct)
- 10 minutes at most → 5 silent minutes, 1 hour in all (12 Oct)
- A judge model → code reads Core's result (12 Oct)
- Household facts only in the private vault → write like the chat (13 Oct)
- UTC midnight → 3:00 household time (13 Oct)
- Update refreshes Core's rules block → Rules the agent reads, [`RL`](107-rules.md) (13 Oct)
- The Hub's 5-minute silence stop for the CLI and MCP → only Core's 1-hour limit, `HV17` (15 Oct)
- `HV23` a banned word in a harvest line → [`X18`](000-everywhere.md) (15 Oct)
- `HV24` a harvest waits for a locked vault, with the lock wait and the hold after stop → its own branch, `HV33` (31 Oct)
- The CLI as a way to harvest → MCP only, [`X33`](000-everywhere.md) (31 Oct)
- A failed harvest keeps what it saved → it saves nothing, `HV22` (1 Nov)
- The plan's pause line → the background work threshold, [`LG15`](208-logins-and-usage.md) (1 Nov)
- At the threshold a harvest waits → the 3:00 harvest is skipped, a requested one runs, `HV25` (1 Nov)
- `HV30` a Hub restart never pays the model twice for the same messages → a restart fails the harvest, and the next one reads the same messages (1 Nov)
- A Vault setting for each person → a person's harvest writes into that person's vault (1 Nov)
- `HV13` the report setting off leaves out the line → it only silences the alert, and the line with Undo stays, [`X32`](000-everywhere.md) (7 Nov)
- A harvest reads only since the last harvest → a person may name an earlier point and a model, `HV38` (7 Nov)
- A message never waits for a harvest → except the harvest before a compact by setting, which a message waits for, `HV33` [`CH49`](204-chats.md) (7 Nov)
- A harvest that gave its slot to a message merges what it saved so far → it drops its branch, merges nothing, and runs again later from the same start point, `HV39` (9 Nov)
- Harvests of different chats run alongside each other → in the Hub, one chat after another, `HV33` (9 Nov)
- The MCP tools ingest, recall and context → save, search and rules, `HV09` `HV11` (9 Nov)
- Vault Check on the harvest's branch before it merges → on the joined result, the branch merged onto the vault as it is at that moment, `HV35` [`VC09`](103-vault-check.md) (10 Nov)
- Every new finding fails a harvest → reminders, such as two tags that look alike, never do, the same as a save, `HV35` [`VC09`](103-vault-check.md) (12 Nov)
- The harvest skips a damaged stored message and says so → without the Hub, Core stores no chat: `start` gives the start point, and the agent reads its own conversation and skips and names a message it cannot read, `HV07` `HV08` (12 Nov)
- The working copy held a full copy of every raw record → large ones are linked, `HV33` (16 Dec)
- A harvest switch for each person, and Approve to turn it back on → harvesting is always on, and never harvest is set only on the chat's Board page, `HV27` `HV31` `HV05` `HV06` (19 Dec)
- A compact by setting harvests every chat first → a chat set to never harvest is never harvested: not before a compact or after an engine change either, `HV05` `HV32` (20 Dec)
- A chat's harvest a two-way switch, harvested or never harvested → three choices: every night, only before a compact, or never, `HV05` `HV01` `HV28` `HV31` (20 Dec)
- A failed harvest named a save that was not redone, without why → with why Core refused it, in the chat, the log and the Board's error, `HV19` `HV22` (21 Dec)
- A harvest that worked after a failed one and saved nothing said nothing unless a person asked → one line says it worked, `HV41` (21 Dec)
- Every night was every chat's own default → the household has a default harvest on Household settings, which each chat follows until it sets its own, `HV42` `HV05` (22 Dec)
- Trimmed to behaviour: the merge guards that repeat `HV33` and the open duplicate question; the branch deleted at the end; why an unreadable file fails `HV21`; `HV37` restating [`IG45`](101-save-a-note.md), with its Hub line and row; the Hub `HV38` line → `HV38` and `HV25`; the compact exception said once in `HV33`; Undo and alert lines → [`X32`](000-everywhere.md) [`X37`](000-everywhere.md); the Approve buttons → [`AP`](212-approve.md); the "What do people see?" paragraph → [`X03`](000-everywhere.md) (29 Nov)

</details>

## With the Hub

The Hub decides **when** a harvest starts, starts and stops the harvester, and **shows the result** in the chat and on the Board. It starts Core's own Harvest tool and Vault Check, never a copy ([`X20`](000-everywhere.md)).

Words with the Hub:
- **Harvest model**: the model that harvests a person's chats, set for each person.
- **Background work threshold**: the share of a plan's usage at which background work, a harvest included, waits ([`LG15`](208-logins-and-usage.md)).

```mermaid
flowchart TD
  HV01["`**3:00**, or a person **asks to harvest**, maybe **from a point** and **with a model** they name`"] --> HV05{"`What is this chat's **harvest** set to?`"}
  HV05 -- "never, or only before a compact, and 3:00 started it" --> HV05b["`**Skipped**`"]
  HV05 -- "never, and a person asked" --> HV06["`The chat says so and points to its **Board page**`"]
  HV05 -- "every night, or only before a compact and a person asked" --> HV25{"`Is it the **3:00** harvest, with the plan at the **background work threshold**?`"}
  HV25 -- yes --> HV25b["`**Skipped** until the next 3:00, and the chat says so`"]
  HV25 -- no --> HV33{"`Is a harvest of **another chat** running?`"}
  HV33 -- yes --> HV33b["`It **waits its turn**`"] --> HV33
  HV33 -- no --> H["`Core's **harvest** runs, as in the first diagram`"]
  H --> HV39{"`Does a **person's message** need the harvest's **slot**, outside a harvest before a **compact**?`"}
  HV39 -- yes --> HV39b["`The harvest **stops**. Core **drops its branch**, nothing is merged. It runs again from the **same point** when a slot is free`"]
  HV39 -- no --> HV15{"`Was the harvester **silent for 5 minutes**, past its **time limit**, or did the hub go down?`"}
  HV15 -- "no, it finished" --> HV19{"`Did core **merge** the branch?`"}
  HV15 -- "yes, the harvest is stopped" --> HV16{"`Has the harvester **really stopped**?`"}
  HV16 -- no --> HV16b["`Error on the Board until it stops`"] --> HV16
  HV16 -- yes --> HV22
  HV19 -- yes --> HV13["`A chat line **names the notes**, with **Show changes**`"]
  HV19 -- no --> HV22["`**Failed. Nothing is merged.** Reason in the chat, error on the Board`"]
  HV22 --> HV36{"`Can trying again **fix the reason**?`"}
  HV36 -- yes --> HV36a["`The next harvest **reads the same messages**`"]
  HV36 -- no --> HV36b["`No more tries until a person presses **Try again** on the Board`"]
```

> [!warning] Not true yet, with the Hub
> - `HV29` a chat cannot move yet, so no harvest waits for a move or runs before one.
> - `HV36` four reasons have no line of their own: the Hub stopped while it ran (the harvest runs again as the Hub starts), the harvester could not be stopped (the Board's error of `HV16`), its vault is not on this machine, and the harvest model's plan is used up (the harvest waits for the plan).
> - `HV15` a chat's longer time limit still meets Core's own time limit, a vault setting of 1 hour: a harvest that finishes past it fails as having run past that time.

### When does it run?

- **When** 3:00 household time passes, every chat set to harvest **every night** that has new messages is harvested. A message still being answered then is the next harvest's, and a chat with nothing else new starts no harvest. **The Board** sets the time. ✅ `HV01`
- **The Hub harvests one chat at a time.** A harvest starts when the one before it has ended, so a chat's harvest may wait for another chat's. ✅ `HV33`
- **When** a person asks a Hub chat to harvest, in any words and any language, the chat's model starts **the Hub's harvest**, with its lines, Board error and stops. ✅ `HV02`
- **When** a person asks for a harvest, the Hub **answers immediately**: **"Harvesting this chat to the vault."** ✅ `HV03` `HV26`
- The harvest before a compact **runs** also when the plan is at the **background work threshold** ([`LG15`](208-logins-and-usage.md)). ✅ `HV25`
- **If** the plan is at the background work threshold, the **3:00 harvest** of a chat is **skipped** until the next 3:00, and the chat says so. A harvest a person asks for **runs anyway**. ✅ `HV25`
- An archived chat is still harvested. While a chat archives, moves or is deleted, its harvest **waits**. A move runs its own harvest first, before it starts, unless the chat is set to never harvest ([`MV`](220-move-a-chat.md)). ⚠️ `HV29`
- **If** the Hub was down at 3:00, it harvests when it starts. ✅ `HV04`
- **Harvesting is always on** for every person, with their harvest model. The only way to harvest a chat less is its own **harvest** choice (`HV05`). ✅ `HV31`
- Each chat's **harvest** is one of three choices, set **only on the chat's page on the Board**, or the household's: ✅ `HV05`
  - **Every night**: the 3:00 harvest, a person's ask, before a compact and after an engine change.
  - **Before compacting**, for a chat whose talk should reach the vault without a harvest every night: no 3:00 harvest. It is harvested when it is about to lose its talk, before a compact ([`CH43`](204-chats.md) [`CH49`](204-chats.md)) and after an engine change ([`EN22`](207-engines-and-presets.md)), and **when a person asks**.
  - **Never**, below.
- The household has a **default harvest**, one of the same three choices, set on **Household settings**; it is **every night** until a person changes it. A chat follows the household's default until its page sets its own, and **Use household default** on its page makes it follow again. A changed default applies from the next harvest to every chat that follows it, and the chat's page shows what the default is now, in grey ([`BD75`](218-the-board.md)). ✅ `HV42`
- A chat set to **never harvest** is **never harvested, by anything**: not at 3:00, not when a person asks, not before a compact ([`CH43`](204-chats.md) [`CH49`](204-chats.md)) and not after an engine change ([`EN22`](207-engines-and-presets.md)). A compact of such a chat leaves its talk out of the vault. ✅ `HV05`
- **When** a person asks to harvest such a chat, the chat says it is set to never harvest and links its Board page. Nothing is harvested. ✅ `HV06`
- **When** a compact by setting is due ([`CH49`](204-chats.md)), a chat not set to never harvest (`HV05`) is **harvested first**, even at the background work threshold. Its saves show in the chat's write line (`HV13`). **If** that harvest fails, the compact does not happen, and the chat says why. ✅ `HV32`

### What does it read and save?

- In a Hub chat, the harvest reads the **person's and agents' messages** and the **Hub's own lines**: questions with their result, approved or withdrawn, by whom and when ([`AP15`](212-approve.md)), results such as a message sent, warnings and errors. It skips only **progress cards** and **save lines**, which repeat what was already saved. ✅ `HV07`
- A person's harvest writes into that person's vault, **the shared zone included**, by the rules of [`SZ09`](221-shared-zone.md). ⚠️ `HV11`
- **When** it saves notes, one chat message **names them**, as after any save, with **Show changes** and **Undo** under the changes ([`X32`](000-everywhere.md) [`X37`](000-everywhere.md)). A harvest by time that kept nothing says so in one small line without a sound: **"Harvested: nothing new to keep."** One before a compact leaves that to the compact's own line. ✅ `HV13`

### How does it share the vault and the slots?

- Chats, the sync and messages **never wait for a harvest**. Only the harvest before a compact by the chat's compaction setting ([`CH49`](204-chats.md)) holds a message, because the chat is full: it never gives up its slot, and the chat says it is compacting ([`MS15`](201-message.md)). ✅ `HV33`
- **When** a person's message needs a slot ([`SL`](205-slots.md)) and the only one is held by a harvest, **the harvest stops**. Core **drops its branch**: nothing it saved is merged, and no line is posted. This is no failure, and the Board shows no error. The harvest **runs again** from the **same start point** when a slot is free ([`SL23`](205-slots.md)), and its line comes when that run ends (`HV13`). ✅ `HV39`

### When does it stop, and what if it fails?

- **If** the harvester is **silent 5 minutes** or runs past **1 hour**, the Hub stops it, and the harvest **fails**. ✅ `HV15`
- Both times are settings, and a chat can set a longer time limit ([`X02`](000-everywhere.md)). ⚠️ `HV15`
- **If** the harvester cannot be stopped, the harvest **fails**. The Board shows an error until the harvester is gone ([`X06`](000-everywhere.md)), and Core drops the branch after that. ✅ `HV16`
- **If** the Hub stops during a harvest, the harvest fails. ✅ `HV18`
- A harvest running when a person approves the delete of its chat **stops and saves nothing**: the page [`CH23`](204-chats.md).
- A failed harvest's **reason** shows in the chat, in the log and in the Board's error. A save Core refused shows with why Core refused it. ✅ `HV22`
- The Board shows an **error** for a failed harvest. The error stays until a later harvest of that chat works ([`X06`](000-everywhere.md)). ✅ `HV22`
- **When** a harvest works after the chat's last harvest failed and saves nothing, one chat line says so: **"Harvested after all: nothing new to keep."** This holds for every harvest, the one before a compact included, so the failure is never the chat's last word. One that saves notes has its Saved line (`HV13`), and one a person asked for its Nothing to save line (`HV14`). ✅ `HV41`
- After a failed harvest, **the next harvest reads the same messages**. ✅ `HV36`
- Each failure reason is either **tries again** or **needs a person**, as the list of failure reasons below says. **Needs attention**: the chat is not harvested again until a person presses **Try again** on the Board's error. ⚠️ `HV36`
- The Board **warns** when a chat's oldest unharvested message is **more than 2 days old**. A chat set to harvest only before a compact, or never, gets no such warning: its talk waits by its own choice. ✅ `HV28`

<details><summary>The failure reasons</summary>

**Tries again:** the harvester ended without its finish step · it showed no sign of life for {time} · it was cut off before it finished · the Hub stopped while it ran · the harvester could not be stopped · it could not save: {what}, where a refused save carries why Core refused it, as Core's answer words it · something changed the same lines meanwhile: {notes} · the vault changed after its finish step · its vault is not on this machine · the harvest model's plan is used up

**Needs a person:** it ran past {time} · Vault Check could not finish · these notes could not be written: {notes} · its notes had problems: {problems} · the harvest model refused the work · the harvest model is not offered · the vault program is missing or too old

The engine's or Core's own words go to the log at error level ([`X29`](000-everywhere.md)). Only what a reason names comes from Core: its saves, notes or problems, and why Core refused a save.

</details>

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| A request, immediately | Harvesting this chat to the vault. | `HV26` |
| A request, never-harvest chat | This chat is set to never harvest. Change it on its Board page: {link} | `HV06` |
| Skipped, plan | Not harvested tonight: the plan is almost used up. Next try at {time}. Ask me to harvest to do it now. | `HV25` |
| Compact, harvest failed | {chat} is not compacted: {reason}. Its conversation is as it was. ({reason}: the harvest did not save its talk to the vault · the harvest cannot run here yet, so its talk would be lost) | `HV32` |
| Saved | A line for each note, as after any save: New note: **{note}** · Saved to **{note}**. Button **Show changes** ([`X32`](000-everywhere.md)) | `HV13` |
| A request to harvest again | Harvesting this chat again from {point}, with {model}. | `HV38` |
| Nothing to save | Nothing worth keeping this time. You can ask me to read it again from any point, with another model. | `HV14` `HV38` |
| Worked after a failed one, nothing to save | Harvested after all: nothing new to keep. | `HV41` |
| By time, nothing to save | Harvested: nothing new to keep. | `HV13` |
| Failed, tries again | The harvest has failed because {reason}. Nothing was saved. The next harvest tries again at {time}. | `HV22` `HV36` |
| Failed, tries again, a chat harvested only before a compact | The harvest has failed because {reason}. Nothing was saved. The next harvest tries again before this chat is compacted. | `HV22` `HV36` `HV05` |
| Failed, needs a person | The harvest has failed because {reason}. Nothing was saved. It will not try again until someone presses Try again on the Board. | `HV22` `HV36` |
| Failed, ran too long | The harvest has failed because it ran past {time}. Nothing was saved. Give this chat a longer time limit on the Board, then press Try again. | `HV15` `HV36` |
| Board, failed | **Harvest failed**, the reason, and a **Try again** button. It goes when a later harvest of the chat works. | `HV22` `HV36` |
| Board, behind | {chat}: unharvested for {age} · with a reason to tell: {chat}: unharvested for {age}, {reason} | `HV28` [`X18`](000-everywhere.md) |

| Setting | What it does | Default | Where |
|---|---|---|---|
| Nightly harvest time | When the daily harvest runs. | 3:00, household time | Board |
| Harvest | When a chat is harvested: every night; only before a compact, after an engine change and when a person asks; or never, not even then (`HV05` `HV42`). | every night | Household settings, and each chat can set its own |
| Harvest model | The model that harvests this person's chats. | the model of their chats | each person, Board |
| Daily report notifications | Whether the line of a daily harvest that saved notes comes with a notification ([`X32`](000-everywhere.md)). | on | each person, Board |
| Stop a silent harvest after | The Hub stops a harvester that is silent this long. | 5 minutes | Board |
| Stop a harvest after ⚠️ | The Hub stops a harvester that runs this long. | 1 hour | Board, and each chat can set more |
| Warn when harvest is behind | How old a chat's oldest unharvested message is before the Board warns. | 2 days | Board |

Acceptance tests with the Hub:

- **The morning after:** each chat that talked has one line naming notes, or none. Open two of those notes: are they worth keeping? A chat of small talk should save nothing.
- Let two chats have new messages before 3:00: the second chat's harvest starts after the first one has ended.
- Ask a chat to **harvest**, in your own words: an answer comes immediately.
- Set a chat to **never harvest** and ask it to harvest: it says the chat is set to never harvest and links its Board page.
- Set a chat to harvest **only before a compact** and let 3:00 pass: it gets no harvest line. Ask it to harvest: it harvests. Fill it past its compaction setting: it harvests, then compacts.
- On the OpenRouter model a household may start on ([`X13`](000-everywhere.md)), on a Raspberry Pi, ask a chat with a day of talk to harvest: it finishes inside the time limit and names its notes.
- Write in a chat while its harvest runs: the answer comes as fast as usual.
- Fill a chat past its compaction setting and write while the harvest before the compact runs: the card says the chat is compacting, and the answer comes after the compact.
- Say "plumber on Friday" in General in the morning, and confirm "plumber on Thursday" in another chat in the afternoon, which saves it. Let the 3:00 harvest read General: the note says Thursday, and Friday is kept as replaced.
- Switch the report alert off and let the 3:00 harvest save a note: the line with Show changes is in the chat, posted without a notification.
- Set a machine to 2 slots, hold one with a kept-running chat, and start a harvest. Write in a per-message chat while it runs: the harvest stops, the answer comes, nothing the harvest saved is in the vault, and the harvest runs again later from the same point and names its notes.
- Ask a chat to save a wrong booking date, press Show changes and Undo on its line, then let the 3:00 harvest read that chat: the date is not saved.
