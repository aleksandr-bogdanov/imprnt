# Approve with a button

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- When a chat needs a person's yes, it shows **exactly what it will do** in **one message** with **two buttons**: **✅ Approve** and **❌ Withdraw**. It is the same on Discord and on Telegram. Nothing is typed. `AP01` `AP12` [`X24`](000-everywhere.md)
- Only the **person who asked** can approve or withdraw. Anyone else's press does nothing, and only they see a short note about it. `AP04` `AP16`
- **If** what the question would change **changed since it was posted**, Approve runs nothing, and the agent asks again with what is there now. `AP19`
- After the **first press** the buttons are **removed**, and the message shows the result: **approved or withdrawn, by whom and when**. `AP15`
- **No press within a day is a no**: the question loses its buttons and says it expired. A **delete** preview and a move's **handoff** expire after an hour. A mail still to be dealt with, an Undo and work that is stuck keep their buttons. `AP05` `AP18`
- **If** the Hub is offline, a press on **Discord** fails where the person sees it and the buttons stay. A press on **Telegram** reaches the Hub when it is back. `AP17`
- **Any agent**, a worker too, can ask the person a question with buttons through the **Ask tool**. The press comes back to the agent. `AP21`

Words on this page:
- **Question**: a message from the Hub that shows a piece of work and asks for a yes, with two buttons under it.
- **Approve** and **Withdraw**: the two buttons under every question. Approve says yes. Withdraw takes the question back, so nothing of it is done.
- **Person who asked**: the person whose request the question shows. For an idea of the agent's own, the last person who wrote in that chat. For a question raised while a chat handles another chat's message, that chat's own person ([`AM31`](211-agent-messages.md)). For a harvest's offer to share a note too, the chat's own person, whose notes it harvests ([`SZ09`](221-shared-zone.md)). For a Vault Maintenance proposal, the person whose notes it changes, and for the shared zone, any person.

```mermaid
flowchart TD
  AP12["`**Question**: exactly what will be done, with **✅ Approve** and **❌ Withdraw**`"] --> AP01{"`Did someone **press a button**?`"}
  AP01 -- no --> AP05{"`Does the question have a **time limit**, and has it passed?`"}
  AP05 -- no --> AP05w["`It **waits**`"] --> AP01
  AP05 -- yes --> AP18["`The buttons are **removed**. The question says it **expired**. Nothing is done`"]
  AP01 -- yes --> AP17{"`Is the Hub **online**?`"}
  AP17 -- no --> AP17b["`**Discord**: the press **fails** where the person sees it, and the buttons **stay**. **Telegram**: the press **arrives** when the Hub is back`"] --> AP01
  AP17 -- yes --> AP04{"`Did the **person who asked** press it?`"}
  AP04 -- no --> AP04b["`**Nothing happens**. Only the person who pressed sees that the question is **not theirs**`"]
  AP04 -- yes --> AP04q{"`Is it **Approve**?`"}
  AP04q -- no --> AP16b["`**Withdrawn**. The buttons are **removed**, the message says **by whom and when**, and nothing is done`"]
  AP04q -- yes --> AP07{"`Is it the **newest version** of the question?`"}
  AP07 -- no --> AP07b["`**Nothing happens**`"]
  AP07 -- yes --> AP18q{"`Did the question **expire** before the press?`"}
  AP18q -- yes --> AP18
  AP18q -- no --> AP19{"`Did what it would change **change since** it was posted?`"}
  AP19 -- yes --> AP19b["`**Nothing runs**. The buttons are **removed**, the message says it **changed**, and the agent **asks again**`"]
  AP19 -- no --> AP15["`**Approved**. The buttons are **removed**, the message says **by whom and when**, and the work runs`"]
```


> [!warning] Not true yet
> - `AP05` `AP07` `AP13` `AP15`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - Table rows or settings marked for `AP16` are not yet verified in full.

## Where does it live, and how do I start it?

- **The Hub** owns it: it posts the question with its two buttons on Discord and Telegram, reads the presses, and runs the work once approved.
- A question appears by itself when a flow needs a yes. Nobody starts it.
- No CLI command and no MCP tool approves a question. A model can ask, with the Hub's **Ask tool** (`AP21`), but only a person's press approves.

## What waits for a yes?

- A **new chat**, with its setup and the request it gets: the page [`CH`](204-chats.md).
- **Deleting** a chat: the page [`CH`](204-chats.md).
- A **move's handoff**: the page [`MV`](220-move-a-chat.md).
- A **council** the agent proposes: the page [`CO`](210-councils.md). A council a person asks for starts immediately: [`X11`](000-everywhere.md).
- A **worker** the chat proposes by itself: the page [`WK`](209-workers.md). A worker a person asks for starts immediately: [`X11`](000-everywhere.md).
- An action a **worker** takes that needs a yes ([`X08`](000-everywhere.md)): the worker asks with the Ask tool (`AP21`), in its chat's channel ([`WK34`](209-workers.md)).
- **Everything else that needs a yes** in [`X08`](000-everywhere.md), when a chat does it: deleting a person's message or note, changing a setting or a chat's setup, and spending money. ⚠️ `AP13`
- **Sharing** a note, or taking it back, after the person asks, and a harvest's offer to share a linked note too: the page [`SZ`](221-shared-zone.md). Its button says **Share**.
- A **Vault Maintenance** proposal: the page [`VU`](109-vault-maintenance.md). Its buttons say **Yes** and **No**.
- A flow may name its buttons in its own words, such as **Share**, or **Yes** and **No**. **Every rule on this page holds for them**: one message, only the person who asked, the first press final. ✅ `AP20`
- Messages to people outside the household come later: a mail is the page [`ML`](224-mail.md), other ways come with plugins ([`PG`](225-plugins.md)). Each one is sent only after a yes on a button ([`X08`](000-everywhere.md)).
- A question with more than one choice, such as a stopped turn's, has **a button for each choice** ([`X10`](000-everywhere.md)): the page [`CT`](206-cut-off-turn.md).

## How does a person approve?

- A question shows **exactly what will be done**, and the yes approves **only that**. ✅ `AP12`
- Every question that needs a yes is **one message with two buttons** under it: **✅ Approve** and **❌ Withdraw**. Two actions are two questions ([`X24`](000-everywhere.md)). Nothing is typed: [`X10`](000-everywhere.md). The buttons work the same on Discord and Telegram, in **private chats and in groups**, with no administrator rights for the bot and no group setting. ✅ `AP01`
- **When** a request is corrected before anyone answers, the Hub **edits that same message**. It never posts a second one. ✅ `AP14`
- **Approve** and **Withdraw** work only for the **person who asked**. Anyone else's press does nothing, and only they see a short note that the question is not theirs. ✅ `AP04`
- **After the first press** the Hub **removes both buttons** and edits the message to show the result: **approved** or **withdrawn**, by whom, and when. So a second press is impossible. An **Undo** button's line never says approved: it says **Undoing...** by whom and when while the undo runs, also while another machine's copy has not run it yet, then **Undone**, or **Undo failed:** with why and that nothing was changed. It never says something changed since it was asked unless that is why. If the final edit fails, the question stays live until the shown state and version match the current decision, even when its action is complete and its decision harvested. A question whose message was deleted has nothing left to edit: the Hub lets it go at the first try and posts nothing in its place. When many messages of a chat wait to be edited, one a person pressed comes first, and then the newest. ⚠️ `AP15`
- On Discord a press **shows at once**: the Hub's first answer to it, sent before anything is read from the store, greys out the buttons and turns the pressed one into **⏳**, which is never longer than what it said, so the message keeps its height and a busy machine never looks like a dead button. A press that decides nothing gives the buttons back. ✅ `AP17`
- A **new-chat preview** is long, so once decided its whole text becomes one line that follows the chat ([`CH07`](204-chats.md)). ✅ `AP15`
- A question waits **24 hours** for its press; after that, no press is a **no** (`AP18`). A **delete** preview works for the Delete preview time ([`CH60`](204-chats.md)), 1 hour by default. What keeps its buttons until it is pressed: a line that only tells, such as a save with its **Undo**; a **mail** still to be dealt with ([`ML`](224-mail.md)); a **reminder** ([`RM`](226-reminders.md)); and work that stays stuck without the press, which is a channel that is gone, a failed step of a chat, and a council's missing seat or Finish. A move's **handoff** would work for the Handoff time ([`MV39`](220-move-a-chat.md)), but moving a chat is not built. ⚠️ `AP05`
- **When** a question expires, the Hub **removes its buttons** and edits it to say it expired. A press that reaches the Hub after that, such as a late one from Telegram, does nothing. ✅ `AP18`
- The **person who asked** can **withdraw** any question nobody answered yet, a delete preview and a setup change included, with the **Withdraw** button. A withdrawn question **approves nothing**. A new request is a new question. A line that tells what the Hub **already did** asks nothing: it has no Withdraw, and its buttons, such as **Undo** or **Show changes**, are plain. ✅ `AP16`
- A question keeps **what it would change, as it was** when it was posted: a setting's value, a note's last commit, a chat's setup. **When** someone presses Approve and that has changed since, **nothing runs**: the Hub removes the buttons, edits the message to say what changed, and the agent asks again with what is there now. ✅ `AP19`
- A newer version of a question replaces the old one. A press on the old version, such as one made while the message was being edited, approves nothing. ⚠️ `AP07`
- **When** the Hub is offline, a press on **Discord** fails where the person sees it, and the buttons stay, so the person presses again later. A press on **Telegram** reaches the Hub when it is back, if Telegram still keeps it for the bot ([`MS27`](201-message.md)). An older press is lost, and the buttons stay to press again. ✅ `AP17`

## How does an agent ask?

- **Any agent**, a chat's or a worker's, asks the person a question with the Hub's **Ask tool**. The question shows in **its chat's channel**, with a button for each choice, or **Approve** and **Withdraw** for a yes. Every rule on this page holds for it. The press **comes back to the agent** as the person's answer. ✅ `AP21`
- An action that **needs a yes** ([`X08`](000-everywhere.md)) runs only after a press that **Hub code checks**, never on the agent's word that the person said yes. ✅ `AP21`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)). Each flow's own question is on its page. The note Discord shows when a press fails while the Hub is offline is Discord's own, not a line of the Hub.

| When | The line | ID |
|---|---|---|
| Under every question ✅ | Buttons **✅ Approve** **❌ Withdraw** | `AP01` |
| Approved, edited in place ⚠️ | **Approved** by {person}, {time}. | `AP15` |
| Undo pressed, while it runs, edited in place over the line ([`X32`](000-everywhere.md)) ⚠️ | **Undoing...** by {person}, {time}. | `AP15` |
| Undo done, edited in place ⚠️ | **Undone** by {person}, {time}. | `AP15` |
| Undo could not be done, edited in place ⚠️ | **Undo failed:** {reason}. Nothing was changed. ({reason}: {person} changed {note} since · the change could not be taken back as it is now) | `AP15` |
| Withdrawn, edited in place ⚠️ | **Withdrawn** by {person}, {time}. | `AP15` `AP16` |
| Expired, edited in place ✅ | the flow's own expired line, such as [`CH60`](204-chats.md)'s | `AP18` |
| Someone else presses a button, only they see it ✅ | Only {person} can answer this. | `AP04` `AP16` |
| Approve, but it changed since ✅ | Not done: {what} changed in the meantime. | `AP19` |
| An agent asks ✅ | {question} Buttons: one per choice, or **✅ Approve** **❌ Withdraw** | `AP21` |

## Settings

This page has no settings of its own. Its one time limit is the Delete preview time ([`CH60`](204-chats.md)). The Handoff time ([`MV39`](220-move-a-chat.md)) belongs to moving a chat, which is not built.

## Acceptance tests

The build turns each of these into an automated test.

- On **Discord**, ask for a new chat: the question shows its setup with **✅ Approve** and **❌ Withdraw**. Press **Approve**: the chat appears, the buttons are gone, and the question says you approved it and when.
- On **Telegram**, ask a chat for another model: the question has **Approve** and **Withdraw**, and the chat keeps its model. Press **Approve**: the next reply uses the new model, the buttons are gone, and the question says you approved it and when.
- On **Discord**, ask to delete a test chat and press **Withdraw**: the preview says you withdrew it, the buttons are gone, and nothing is erased.
- On **Telegram**, ask a chat for another effort and press **Withdraw**: the question says you withdrew it, and the effort stays as it was.
- On **Discord**, let someone else press **Approve** and then **Withdraw** on your question: nothing happens, only they see a note that it is not theirs, and the buttons stay for you.
- On **Telegram**, in a group, let someone else press **Approve** and then **Withdraw** on your question: nothing happens, only they see the note, and the buttons stay for you.
- On **Discord**, stop the main machine and press **Approve**: Discord shows the press failed, and the buttons stay. Start the main machine and press again: the work runs.
- On **Telegram**, stop the main machine, press **Approve**, then start the main machine again a few minutes later: the work runs with no second press.
- Let the agent ask to change a setting, change that setting on the Board, then press **Approve**: nothing changes, the question says it changed, and a new question shows the setting as it is now.
- Ask a chat to share a note and let someone else press **Share**: nothing happens, only they see the note, and the button stays for you.
- Ask for a delete and wait past the delete preview time: the buttons are gone, the preview says it expired, and nothing is erased.
- Let a worker ask a question with two choices: it shows in its chat with a button for each. Press one: the worker goes on with that choice. Let a worker claim a yes for deleting a note with no press: the note stays.

<details><summary>Retired rules</summary>

- Approve by typing a command → a reaction (13 Sep)
- Only new chats, deletions, archives, councils and harvesting need a yes → every action of [`X08`](000-everywhere.md) that needs one, `AP13` (29 Oct)
- A worker starts only after the person's reaction → the chat asks in one line, and the person's own request is the yes (6 Oct)
- An archive the agent proposes, approved with a reaction → an archive is only asked in words, [`CH`](204-chats.md) (7 Nov)
- Every question waits with no time limit → a delete preview expires, `AP05` (7 Nov)
- Every other question waits with no time limit → 24 hours, `AP05` (1 Jan)
- Approval by an approving reaction, ✅ on Discord, ❤️ by default on Telegram, `AP02` → an Approve button, `AP01` (8 Nov)
- Each person picks their approving reaction for Telegram on their Board card, `AP03` → the same two buttons for everyone, `AP01` (8 Nov)
- Only the first approving reaction counts → after the first press the buttons are removed and the message shows the result, `AP15` (8 Nov)
- Removing the reaction before the Hub acts approves nothing, `AP06` → a press is final, and the buttons are removed after it, `AP15` (8 Nov)
- A question keeps the reaction it named, `AP08` → removed: there is no reaction to name (8 Nov)
- The Hub puts the approving reaction on its own question, `AP11` → the question carries its two buttons, `AP01` (8 Nov)
- Approve by the person the question is for, Withdraw by the person who asked → both by the person who asked, `AP04` `AP16` (29 Nov)
- Reactions read on Telegram in private chats and groups → the buttons work in both, `AP09` (8 Nov)
- A Telegram group that hides reactions from the bot, or bans the approving one, is named in the chat and on the Board, `AP10` → removed: buttons need no group setting, `AP09` (8 Nov)
- Another person's or a bot's reaction does nothing → another person's press does nothing, and only they see a note, `AP04` (8 Nov)
- After a restart the Hub reads the reactions on every open question once → a press on Discord fails visibly and the buttons stay, a press on Telegram arrives when the Hub is back, `AP17` (8 Nov)
- A withdrawn question is edited to say a reaction on it does nothing → a withdrawn question loses its buttons, `AP16` `AP15` (8 Nov)
- The buttons work in Telegram private chats and groups, `AP09` → part of `AP01` (29 Nov)
- A worker the chat proposes is asked in one line → a question with Approve and Withdraw, [`WK07`](209-workers.md) (29 Nov)
- Only a flow on another page posts a question → any agent, a worker included, asks with the Ask tool, and Hub code still checks a yes, `AP21` (29 Nov)
- The person who asked, for a question raised while a chat handles another chat's message → that chat's own person, `AP04` [`AM31`](211-agent-messages.md) (29 Nov)
- A pressed Undo's line said Approved over what it took back → Undone, by whom and when, `AP15` (4 Dec)
- A line with Undo had Withdraw too, which took nothing back → no Withdraw and plain buttons on a line that tells what was done, `AP16` (25 Dec)
- A pressed Undo said Approved until it was done, and one that failed said it changed since it was asked → Undoing... until done, then Undone or Undo failed with why, `AP15` (5 Dec)

</details>
