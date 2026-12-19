# The Mac app

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- The **Mac app** is the Board as a **native Mac app**: a **menu bar item** and a **window**, built with Apple's own frameworks only. No web view. `MA01` `MA04`
- It shows **every Board page** and offers **every Board press**, through the Board's own **API**. It never reads the database or the settings file, so it **never disagrees** with the Board ([`BD61`](218-the-board.md) [`BD62`](218-the-board.md)). `MA06` `MA09`
- Like the Board, it has **no sign-in** ([`X30`](000-everywhere.md)): it needs only the Board's address on Tailscale. `MA05`
- It **notifies** once for each new warning, each new question waiting for a yes, and a Board it cannot reach. `MA16` `MA17` `MA19`
- On the Mac it runs on, it also **starts, stops and restarts** the Hub's own programs and shows their **logs** ([`X16`](000-everywhere.md)). `MA20` `MA21`
- It ships **inside the Hub's npm package**. One command installs it and makes it start at login. `MA03`

Words on this page:
- **Board**: the Hub's web page ([`BD`](218-the-board.md)), served by the main machine.
- **API**: the Board's pages and presses as data for a program, at `/api/v1` on the Board's own address ([`BD61`](218-the-board.md)).
- **View**: what one Board page shows and offers, as data: its lines already worded, its presses each with their route and fields ([`BD62`](218-the-board.md)).
- **Press**: a button on the Board that changes something, such as Seen, Stop or Save.
- **This Mac**: the Mac the app runs on. It may run the Hub's programs, or none.
- **Watched job**: a background job of this Mac that the person names in the app's settings, shown and controlled beside the Hub's programs.

```mermaid
flowchart TD
  MA05["`The app starts and **finds the Board**: its saved address, the machine itself, or a Tailscale machine that answers`"] --> MA07q{"`Does the Board **answer the API**?`"}
  MA07q -- no --> MA07["`One line says why. The last views stay, marked **as of** their time`"]
  MA07q -- yes --> MA08["`The **menu bar** shows the Hub's state: fine, needs you, checking, or cannot reach`"]
  MA08 --> MA16q{"`A **new** warning, question or cut-off turn since the last look?`"}
  MA16q -- yes --> MA16["`**One notification**, with the presses that need no field`"]
  MA16q -- no --> MA08
  MA08 --> MA09["`The **window**: every Board page, drawn natively from the Board's views`"]
  MA09 --> MA06["`A press goes to the Board's **same route**, with the same fields`"]
  MA06 --> MA09
  MA08 --> MA20["`**This Mac**: the Hub's programs, their logs, and watched jobs`"]
```

> [!warning] Not true yet
> - Nothing on this page is built: every rule is 🔲.

## Where does it live, and how do I get it?

- The app is built with **Apple's own frameworks only**: SwiftUI, AppKit, Foundation and UserNotifications. No web view, no browser engine inside it, no cross-platform toolkit. A page it cannot draw natively, such as Grafana's dashboards or a provider's sign-in, **opens in the Mac's default browser**. 🔲 `MA01`
- It runs on **macOS 14 or newer**, on any Mac of the household, whether or not that Mac runs the Hub. 🔲 `MA02`
- It ships **inside the Hub's npm package** as a ready-built app: one bundle for Apple silicon and Intel Macs, signed ad hoc. `imprnt hub app` installs it into the person's **Applications folder in their home** and adds a **login item** that starts it at login. On a Mac without the Hub, it first fetches the Hub's package and Bun as the install does ([`IH24`](200-install-hub.md)), and installs no Hub program. Run again, it replaces the app with the one of the installed Hub version. The Hub's own update replaces it too, on a Mac where it is installed ([`IH17`](200-install-hub.md)). `imprnt hub app --remove` removes the app and its login item. Neither asks for an administrator password. 🔲 `MA03`
- It is a **menu bar app**. Closing its window keeps it running in the menu bar. While its window is open it also shows in the Dock and the app switcher. **Quit** in its menu ends it until the next login. 🔲 `MA04`

## How does it reach the Board?

- The app keeps **one Board address**. At its first start it looks, in this order: the Board on **this Mac itself** (`127.0.0.1`, port 1337), then each **Tailscale machine** that is online and answers the API on port 1337, from Tailscale's own list on this Mac. One that answers is saved. Several are offered to pick from, with their machine names. None: the person types the address. The address is the Board's own name, as the Board answers to it ([`BD03`](218-the-board.md)): its Tailscale address, `127.0.0.1`, or one of its other names. 🔲 `MA05`
- The app reads and presses **only through the Board's API** ([`BD61`](218-the-board.md)). It never reads the Hub's database, settings file or secret store, and it holds no password. Whatever it shows, the Board shows; whatever it does, a press on the Board does. 🔲 `MA06`
- When the Board **does not answer**, the app says why in one line: it cannot reach the address, the address answers but is no Board, or the Board is **older than the app** and has no API yet. The views already shown stay, each marked **as of** the time it was read ([`X19`](000-everywhere.md)), and presses are off until the Board answers again. 🔲 `MA07`

## What does it show?

- The **menu bar item** shows the Hub's state as an icon: **fine**, **needs you** with the number of things waiting, **checking**, or **cannot reach**. "Things waiting" are the warnings that offer a press or a step for a person, the questions waiting for a yes, and the cut-off turns waiting for their person, as Status counts them. Clicking it opens a small panel: the last check with **Check again**, the things waiting with each one's first press, this Mac's Hub programs with their state, and **Open window**, **Open in browser**, **Settings** and **Quit**. 🔲 `MA08`
- The **window** has a sidebar of the Board's pages, in the Board's order and under its names, with the Settings tabs under Settings, and a **This Mac** group. **Every Board page and every Board press is in the app**: a chat's page, a worker's page, a provider's page, a person's page, Add a setup, Add a person, the shared notes' rules, Keys and logins, Machines, Backup and Logs. A Board page the app has no native drawing for is drawn from its view's sections, never left out. 🔲 `MA09`
- **Every line comes from the text catalog** ([`X18`](000-everywhere.md)). The Board's lines arrive already worded in its views. The app's own lines, such as its menu and the line for a Board it cannot reach, are made from the catalog into the app when it is built, and a check fails on any word the app's code writes itself. 🔲 `MA10`
- Times show as the Board words them, in the **household's time zone** ([`BD10`](218-the-board.md)), and the window's foot names the zone. 🔲 `MA11`
- A view of **state** (Status, Chats, a chat, Workers, a worker, Logs) reads itself again **every 10 seconds** while it is shown, or sooner when its view asks for sooner. Every other view reads itself again when it opens, after a press, and on **Refresh**, and also on its view's own time while its view asks for one, as a sign-in that waits does. A read again **never replaces** a field the person has changed and not saved, and **never starts work** on the Hub: no check, no backup job and no engine check ([`BD65`](218-the-board.md)). 🔲 `MA12`
- The app follows the Mac's **light and dark** appearance. It uses the system's font and **SF Symbols**, and **one accent**, the Board's teal, for selection, links and the main press. A state is always said in words beside its symbol, never by colour alone. No gradients, no decorative glass cards, no coloured side bars. 🔲 `MA13`
- Every press and page has a **keyboard shortcut** where the Mac has a usual one: ⌘1 to ⌘6 for Status, Chats, Workers, Backup, Logs and Settings, ⌘7 for This Mac, ⌘R Refresh, ⇧⌘R Check again, ⌘O open this page in the browser, ⌘[ back, ⌘F find, ⌘, the app's settings, ⌘W close the window, ⌘Q quit. A press that needs a yes asks with a native confirmation, worded as the Board's. 🔲 `MA14`
- A value the Board **shows once**, a secret on **Show** ([`SE13`](219-secrets.md)) or the backup's **recovery file** ([`BK16`](214-backup.md)), shows in a sheet with **Copy**, and the recovery file also with **Save**. It is kept nowhere after the sheet closes. 🔲 `MA15`

## When does it notify?

- The app notifies, through the Mac's own notifications, when it sees **for the first time**:
  - a **warning** that asks for a press or a step of a person: its line is the title, what to do is the text;
  - a **question waiting for a yes** on the Board: a machine that asks to join ([`IH22`](200-install-hub.md)), a new Hub version ([`BD50`](218-the-board.md)), a new version of a changed dashboard ([`GF22`](217-grafana.md));
  - a chat whose **cut-off turn** waits for its person ([`CT20`](206-cut-off-turn.md)).

  A warning that only informs is not notified. 🔲 `MA16`
- Each of these notifies **once**. A warning notifies again only when it goes and comes back with a new time. What was notified is remembered across restarts. At the app's very first look, what is already there is remembered and **not** notified. A notification whose cause is gone is taken out of Notification Centre. 🔲 `MA17`
- A notification carries the **presses that need no field and no yes**, such as Seen, Fix with an agent, or Yes on a join, worded as on the Board. Pressing one sends the same press, and a refused one notifies its line. Clicking the notification opens the window at its page. 🔲 `MA18`
- When the Board has not answered for **10 minutes**, the app notifies once. When it answers again, it notifies once more. 🔲 `MA19`

## What does it show about this Mac?

- **This Mac** shows the **Hub's programs** on this Mac, the database, the Board, the chats and repair, each with whether it runs, and whether this Mac is the main machine or an added one. **Start the Hub here** starts them all. **Stop the Hub here** stops repair first, so nothing starts the others again ([`SR04`](215-self-repair.md)), then the chats, the Board and the database. **Restart** restarts one program. The app asks the Hub's own program for all of this (`imprnt hub services`), which uses the Hub's own service manager and helper ([`IH04`](200-install-hub.md)); it never asks for a password, and where the helper would need one it says so in one line and changes nothing. A Mac with no Hub says so. 🔲 `MA20`
- **Logs** under This Mac shows this Mac's Hub logs, one log at a time, its newest lines last, following the file as it grows, with **Open in Console**. The Board's own Logs page ([`BD66`](218-the-board.md)) shows the main machine's logs from any Mac. 🔲 `MA21`
- This Mac also shows **imprnt Core's** memory servers running on it, how many and since when. They belong to the agents that started them, so the app only shows them. 🔲 `MA22`
- The person may name **watched jobs**, background jobs of their own account on this Mac, by their job label. Each shows whether it is loaded and running, its last exit status and its logs, with **Run now** and, while it runs, **Stop**. 🔲 `MA23`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md)). The Board's own lines come in its views ([`BD62`](218-the-board.md)).

| When | The line | ID |
|---|---|---|
| No Board found at first start | No Board answered on this Mac or on Tailscale. Type the Board's address, as you open it in a browser. | `MA05` |
| Several Boards answer | Pick the Board to use: {machines} | `MA05` |
| An address that answers but is no Board | {address} answers, but not as an imprnt Board. | `MA07` |
| An address that does not answer | Cannot reach the Board at {address}: {reason}. | `MA07` |
| A Board older than the app | The Board at {address} is older than this app. Update the Hub with **Update all machines** on the Board. | `MA07` |
| A view not read now | As of {time} | `MA07` |
| Menu bar, fine | Nothing needs you. Checked {time} | `MA08` |
| Menu bar, needs you | {n} things need you | `MA08` |
| Menu bar, cannot reach | Cannot reach the Board | `MA08` |
| The panel's buttons | **Open window** **Open in browser** **Settings** **Quit** | `MA08` |
| Window foot | Times are {zone} | `MA11` |
| A cut-off turn notified | {chat}: a turn was cut off and waits for {person}'s answer. | `MA16` |
| Board gone for 10 minutes | The Board has not answered for 10 minutes. | `MA19` |
| Board back | The Board answers again. | `MA19` |
| This Mac's Hub | This Mac is the main machine. / This Mac is an added machine. / The Hub is not installed on this Mac. | `MA20` |
| Buttons for this Mac's Hub | **Start the Hub here** **Stop the Hub here** **Restart** | `MA20` |
| A program's state | {program}: running / {program}: stopped | `MA20` |
| The helper needs a password | Not done: the Hub's helper on this Mac needs an administrator. Run the Hub's install on this Mac again. | `MA20` |
| A log | button **Open in Console** | `MA21` |
| Core's servers | imprnt Core: {n} memory servers running, the oldest since {time}. | `MA22` |
| A watched job | {label}: running / not running, last exit {status} · buttons **Run now** **Stop** | `MA23` |
| A watched job not loaded | {label} is not loaded on this Mac. | `MA23` |

## Settings

These are the app's own settings, kept on this Mac only.

| Setting | What it does | Default | Where |
|---|---|---|---|
| Board address 🔲 | The Board the app reads and presses through (`MA05`). | found at first start | the app's settings |
| Open at login 🔲 | Whether the login item starts the app at login (`MA03`). | on | the app's settings |
| Notify warnings 🔲 | Notifications for new warnings and cut-off turns (`MA16`). | on | the app's settings |
| Notify questions 🔲 | Notifications for questions waiting for a yes (`MA16`). | on | the app's settings |
| Notify Board reachability 🔲 | Notifications when the Board stops or starts answering (`MA19`). | on | the app's settings |
| Watched jobs 🔲 | The job labels shown under This Mac (`MA23`). | none | the app's settings |

## Acceptance tests

- Install the app with `imprnt hub app` on a Mac without the Hub, log out and in: the app starts, finds the Board on Tailscale, and its window shows the same warnings as the Board's Status.
- Press **Seen** on a lost message's warning in the app: the Board's Status no longer shows it, and the app's notification for it is gone from Notification Centre.
- Open every page of the Board in a browser and the same page in the app: every line and every button of the browser's page is in the app's.
- Save a setting in the app while the Board's Settings page is open in a browser, then save there: the browser's save is refused with **Show current values**, as for two browsers.
- Ask a machine to join: the app notifies once with **Yes**. Press it in the notification: the machine joins, and restarting the app does not notify again.
- Stop the Board's machine for 10 minutes: the app notifies once, the menu bar shows **cannot reach**, the views stay marked as of their time. Start it: the app notifies once more.
- On a Mac that runs the Hub, press **Stop the Hub here**: every Hub program stops and stays stopped, repair included. Press **Start the Hub here**: all four run again.
- Name a watched job, press **Run now**: it runs, and its log shows its new lines.
- Point the app at a Board older than the app: it says the Board is older, and nothing is pressed.
- Leave the window on Status for two hours: no check runs other than the hourly one and those pressed.
