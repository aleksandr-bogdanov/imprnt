# Plugins

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A **plugin** gives the Hub something new to do, such as looking after mail. Take it out and the Hub works as before. `PG01`
- It is **one folder**. [Mail](224-mail.md) and [reminders](226-reminders.md) come with imprnt; a household's **private ones lie in a folder of the Hub's home**, outside imprnt's code. `PG02`
- Each has **a switch and its own settings** on the **Plugins** page, on the Board and in the Mac app. A new plugin needs no change to either. `PG03` `PG06`
- What it can bring: its own tables, work at a time, messages with buttons, a tool for the agent, words for the agent beside a person's message, secrets, and lines on Status. `PG04` to `PG12`
- A person's **personas and standing instructions** are no plugins: they are [`PL`](222-instructions.md).

```mermaid
flowchart TD
  A["`The Hub starts`"] --> PG02["`It loads each folder: its own plugins, then the **household's**`"]
  PG02 -- its code breaks --> B["`Left out, with why on **Status** and on the Plugins page. The rest goes on`"]
  PG02 --> PG03{"`Is its **switch** on?`"}
  PG03 -- no --> O["`Nothing of it runs. Its data stays`"]
  PG03 -- yes --> R["`Its work runs, its tool is offered, its settings show`"]
```

## What is a plugin?

- **One folder whose `index.ts` exports one description** of all it brings. The Hub names no plugin in its own code: with a plugin's folder deleted, the Hub builds, starts and passes its tests. ✅ `PG01`
- The Hub loads its own plugins, then those in **`plugins` in the Hub's home**, each when a program of the Hub starts. A folder there may be a link to where the plugin's own repository is. The folder's name is the plugin's: small letters and digits. Nothing private is ever in imprnt's code. One that cannot be loaded, or has a name taken already, is left out with why, and stops nothing. ✅ `PG02`
- **The switch is the household's.** It works at once, with no restart. Off, nothing of the plugin runs, its tool is not offered, and a press under one of its old messages says that it is off. **Its data stays.** Every plugin is off until it is switched on. ✅ `PG03`

## What can it bring?

- **Lines on Status**, under its name, which the Plugins page shows beside it too, and warnings of its own. When its work fails, Status says so with why, until it runs well again. ✅ `PG04`
- **Messages in a chat**, and messages **with buttons** of its own. A button may open a box to write in. Its work runs once, however often it is pressed. **A message can change in place**, such as to say how far a long job has come, or be **taken away** once the result is there. It can send **a file**, such as a picture or a small copy of a video, and link to it from a later message. It can offer the chat's agent **a tool**. ✅ `PG05`
- **Settings for each person**, declared as fields, switches and buttons, which the Hub draws and keeps. A plugin that needs more, such as a list of accounts, draws its own from the same parts. ✅ `PG06`
- **Tables of its own**, made when the Hub starts. It says for each which backup it goes in, or that no backup may hold it. **Files of its own**, such as a database it brings, lie in its folder in the Hub's home, which is backed up with the notes. What is large or can be made again belongs elsewhere. ✅ `PG07`
- **Work at a time**: every so many minutes, or once a day at a time in the household's zone. A Hub that was down does today's once it is up. ✅ `PG08`
- **Secrets**, kept like every other ([`SE`](219-secrets.md)): a file of the main machine, in no row, no log and no backup, and never shown. For a person it works for, a plugin may use **that person's own sign-in** to one of their tools, which the Hub renews. ✅ `PG09`
- **Words for the agent**: what it adds to a person's message, and whole files it puts in a chat as that person, where a long passage that several of them hold stands once. **Words from outside**, such as a mail's or a website's, reach an agent marked as data. A harvest reads none of a plugin's messages. A folder `skills` beside its code holds **Agent Skills** that every chat is told of while it is on. ✅ `PG10`
- **An answer from a model**, with no tools, on the preset of the person it is for, through the same limits as every other run. ⚠️ `PG11`
- **Lists in its settings**: a table for each thing that has one, such as each mailbox's folders. Every row has a name, and may have a menu that says what it gets and **a text**. A person **adds a row, takes one off, or ticks what is there already**, each where the plugin allows it. A list may also be **1 long text**, with a standard one to go back to, and an empty one says what will stand there. A plugin may have several such tables, and one may open from a form. The Hub draws them on the Board and in the Mac app from the plugin's data alone. **A text someone changed meanwhile is not overwritten**: the save is refused, what was typed stays, and a second save puts it there. ✅ `PG12`

A plugin **names the programs it needs**, such as `ffmpeg`. One that is missing on the machine is named on the Plugins page.

What goes out in a person's name, such as a mail or a post, goes only on that person's press ([`X08`](000-everywhere.md)).

## How do I add one?

1. Make a folder in `plugins` in the Hub's home, or a link to one, on the main machine, and on each added machine whose chats use its tool.
2. Give it an `index.ts`. Everything it may use comes from one place, `imprnt-hub/plugin`.
3. Restart the chats and the Board. It is on the Plugins page: switch it on.

```ts
import { buttons, settingsOf, type ChatRow, type HubPlugin } from "imprnt-hub/plugin";

const water = buttons("plants", "water", [{ label: "Watered", pressed: async (d, q) => `${q.shows} Done.` }]);

export default {
  name: "Plants",
  about: "Says when a plant wants water",
  settings: { fields: [{ name: "plant", label: "Plant", kind: "text" }] },
  jobs: [{ name: "the morning round", at: "09:00", async run(d) {
    for (const chat of await d.sql`select * from chats where general` as ChatRow[]) {
      const { plant } = await settingsOf(d, Number(chat.person));
      if (plant) await water(d, chat, `Water the ${plant}.`);
    }
  } }],
} satisfies HubPlugin;
```

`hub/src/plugins/plugin.ts` lists every part a plugin may have, and `hub/plugins/mail` is one that uses nearly all of them.

## What do people see?

| When | The line | ID |
|---|---|---|
| A plugin that is off ✅ | Off. Nothing runs, and its data is kept | `PG03` |
| A private one ✅ | From your own folder, not included with imprnt | `PG02` |
| One that cannot be loaded ✅ | Could not start: {reason} | `PG02` |
| A press under an old message ✅ | That button belongs to {plugin}, which is switched off. Switch it on in Plugins to use it again | `PG03` |
| A program it needs is missing ✅ | Install {programs} on {machine}: it does not work without | `PG02` |
| Status, when its work fails ✅ | {plugin} did not finish {work}: {reason} | `PG04` |

## Acceptance tests

The build turns each of these into an automated test.

- Delete the mail plugin's folder: the Hub builds, starts and passes its tests.
- Put a plugin in a folder outside imprnt: it gets its switch, its settings, a message with a button and work at a time, and no file of the Hub changes.
- Switch a plugin off: its work stops at once, its tool is gone from the next session, and its old buttons say why they do nothing.
- Put a plugin with an error in it beside a good one: the good one works, and the other is listed with why.
