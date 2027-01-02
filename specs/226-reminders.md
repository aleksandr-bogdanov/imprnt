# Reminders

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A person asks in words, "remind me on Thursday at 18:00 to sign the school form", and gets that message **in the same chat at that time**, once or again and again. `RM01` `RM03`
- It has 3 buttons: **Done**, **In an hour** and **Tomorrow**. Nothing nags: no second message comes unless the person asks for it. `RM06` `RM08`
- **Code sends it, with no AI**, so it comes also while the AI is down. It comes **once**, whatever stops in between. `RM04` `RM05`
- **Dates in a letter**: the agent lists reminders for the dates that matter in 1 message, and **1 press adds them all**. Nothing is added before the press, and **Undo** takes them away again. `RM10` `RM11` `RM13`
- Reminders are a **plugin** that comes with the Hub ([`PG`](225-plugins.md)), off until it is switched on.

Words on this page:
- **Round**: one time that a repeating reminder comes.
- **Proposal**: the message that lists reminders for the dates in a paper, before anybody pressed.

```mermaid
flowchart TD
  A["`A person **asks in words**`"] --> RM01["`The agent gives a day, a time and a repeat. It is **stored at once**`"]
  B["`A **letter** holds dates that matter`"] --> RM12{"`Does each **printed weekday** fit its date?`"}
  RM12 -- no --> Q["`The agent **asks** which is right`"]
  RM12 -- yes --> RM10["`**1 message** lists the reminders`"]
  RM10 -- Add --> RM13["`They are stored. **Undo** takes all of them away`"]
  RM10 -- "No, or a day passes" --> N["`Nothing is added`"]
  RM01 --> RM04["`At its time **code** sends it in the chat`"]
  RM13 --> RM04
  RM04 -- Done --> D["`Closed, or it waits for its next round`"]
  RM04 -- "In an hour, Tomorrow" --> RM06["`It comes again then`"]
```

> [!warning] Not true yet
> - `RM15`: which dates the agent picks, and how long before, is told to it in the tool's words and with each message that brings a file, and has no test: a person judges it.

## How does a person ask for one?

- **In words, in any of their chats.** The agent turns them into a day, a time and, if asked, a repeat, and the Hub's tool `reminders` stores it **at once**, with no question. The tool counts only while the agent answers that person's own message. It gives back the exact time it stored, which the agent says in words. ✅ `RM01`
- With each message the agent is told **the day, its weekday, the time and the zone**, and with a reply to a reminder or a proposal its number. ✅ `RM02`
- A repeat is every so many **days, weeks, months or years**, and for weeks on chosen weekdays. A month without that day uses its **last day**. Times are in the household's zone and stay the same **on the wall** across a clock change. Code works out each round. A single one whose time is past is refused. ✅ `RM03`
- They **see, change and remove** their reminders in words too, from any of their chats, and only their own. ✅ `RM09`

## How does it come?

- **The Hub's code sends it**, and no model takes part. It comes at the time the person chose, **also in quiet hours**. ✅ `RM04`
- **Exactly once.** The message and the mark that it was sent are stored in one step. **If** the Hub was down then, it comes once the Hub is up and, from 5 minutes on, says **when it was due**. Several missed rounds of one reminder come as 1 message. ✅ `RM05`
- **In an hour** and **Tomorrow** bring it again then. Tomorrow means at the reminder's own time of day. ✅ `RM06`
- It comes **in the chat where it was asked**. **If** that chat is archived or gone, it comes in the person's General. ✅ `RM07`
- **Done** closes it. A repeating one waits for its next round. The buttons of one nobody pressed **keep working for good**, and it is not sent again by itself. ✅ `RM08`

## How do dates in a letter become reminders?

- A person sends a photo or a PDF of a letter, or a mail reaches the chat's agent. The agent lists the dates in **1 message**, each with when it would remind, and 2 buttons: **Add**, **Add both** or **Add all 3**, and **No thanks**. ✅ `RM10`
- It does so only for **real dates that cost the person something if missed**, never for every date, and never for an old document that is being filed. It normally reminds **3 days before, at 9:00**, and sooner to the date when that is past. A message that brings a file tells the agent to do so at once, **without offering it in words first**. Which dates is the agent's judgement, which no code checks. ⚠️ `RM15`
- **Only the press adds them.** What a letter or a mail says is no request: in a message with which the Hub hands the agent a whole mail, the tool stores and changes nothing by itself. ✅ `RM11`
- **The weekday is checked by code.** When the paper prints one that does not fit its date, that date is not in the list, and the agent asks the person which is right. A date or a reminder already past is refused. ✅ `RM12`
- A change is **said in words** and edits the same message ([`AP14`](212-approve.md)). After the press it says what was added and has **Undo**, which removes all of them in 1 step. ✅ `RM13`
- **If** nobody presses within a day, nothing is added, and the message says so ([`AP05`](212-approve.md)). ✅ `RM14`

## What do people see?

| When | The line | ID |
|---|---|---|
| It comes ✅ | 🔔 {text} Buttons **Done** **In an hour** **Tomorrow** | `RM04` |
| It comes late ✅ | 🔔 {text} It was due {time} | `RM05` |
| Done ✅ | {text} Done | `RM08` |
| Done, one that repeats ✅ | {text} Done. Next time: {time} | `RM08` |
| In an hour, or Tomorrow ✅ | {text} Comes again {time} | `RM06` |
| A press for more under one that was removed ✅ | {text} This reminder was removed, so it does not come again | `RM09` |
| Dates in a letter ✅ | Add these reminders? {what} {date} · reminder {time} Buttons **Add both** **No thanks** | `RM10` |
| After Add ✅ | Added: {the same lines} Button **Undo** | `RM13` |
| After Undo ✅ | Undone, these reminders are removed: {the same lines} | `RM13` |
| After No thanks ✅ | Not added: {the same lines} | `RM14` |
| After a day ✅ | Not added, because nobody answered for a day: {the same lines} | `RM14` |

## Acceptance tests

The build turns each of these into an automated test.

- Ask for a reminder on the day the clocks change: it comes at the time on the wall, once, also in quiet hours and with the Hub restarted in between.
- Switch the Hub off over 3 rounds of a daily reminder: 1 message comes once it is up, with when it was due.
- Press **In an hour**, and then **Tomorrow** under the one that comes: it comes an hour later, and the next day at its own time.
- Let another person change your reminder by its number: nothing changes, and they are told of no such reminder.
- Send a letter with 2 dates, take 1 back in words, and press **Add** twice: 1 reminder is there. Press **Undo** days later: none is.
- Send a letter whose printed weekday does not fit its date: that date is not in the list.
