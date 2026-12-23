# The Mac app

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- The **Mac app** is the Board as a **native Mac app**: a **menu bar item** and a **window**, built with Apple's own frameworks only. No web view. `MA01` `MA04`
- It reads and presses only through the Board's own **API**, which runs the same reads and the same press handlers as the Board's pages, so the app **never disagrees** with the Board ([`BD61`](218-the-board.md) [`BD62`](218-the-board.md)). `MA06`
- It draws **Status, Chats, a chat's page, Activity, Machines, Accounts, Backup, Agent presets, People and Hub settings** natively, with every warning, question and press they hold, as values in columns and rows rather than sentences. A Board page it does not draw yet **opens in the default browser**. `MA24` `MA09`
- Like the Board, it has **no sign-in** ([`X30`](000-everywhere.md)): it needs only the Board's address on Tailscale. `MA05`
- It **notifies** once for each new warning, each new question waiting for a yes, and a Board it cannot reach. Without permission to notify, it works the same, quietly. `MA16` `MA17` `MA19`
- On the Mac it runs on, it also **starts, stops and restarts** the Hub's own programs and shows their **logs** ([`X16`](000-everywhere.md)). `MA20` `MA21`

Words on this page:
- **Board**: the Hub's web page ([`BD`](218-the-board.md)), served by the main machine.
- **API**: the Board's pages and presses as data for a program, at `/api/v1` on the Board's own address ([`BD61`](218-the-board.md)).
- **Press**: a button on the Board that changes something, such as Seen, Stop or Save.
- **This Mac**: the Mac the app runs on. It may run the Hub's programs, or none.

```mermaid
flowchart TD
  MA05["`The app starts and **finds the Board**: its saved address, the machine itself, or a Tailscale machine that answers`"] --> MA07q{"`Does the Board **answer the API**?`"}
  MA07q -- no --> MA07["`One line says why. The last views stay, marked **as of** their time`"]
  MA07q -- yes --> MA08["`The **menu bar** shows the Hub's state: fine, needs you, checking, or cannot reach`"]
  MA08 --> MA16q{"`A **new** warning, question or cut-off turn since the last look?`"}
  MA16q -- yes --> MA16["`**One notification**, with the presses that need no field`"]
  MA16q -- no --> MA08
  MA08 --> MA24["`The **window**: Status, Chats and a chat's page drawn natively; any other page opens in the browser`"]
  MA24 --> MA06["`A press goes to the Board's **same route**, with the same fields, once`"]
  MA06 --> MA24
  MA08 --> MA20["`**This Mac**: the Hub's programs and their logs`"]
```

> [!warning] Not true yet
> - The app's own decisions (finding the Board, the client, the notifier, drafts, This Mac's programs) are tested; what it draws is checked by hand only, so those rules are ⚠️.
> - `MA09` every Board page drawn natively: Status, Chats with a chat's page, Activity, Accounts, Backup, People, and Settings' Machines, Agents, Chats and Household tabs are drawn (`MA24`), and the main machine's Logs on Machines; Watchers comes once the Board has it.
> - `MA22` `MA23` `MA25`: Core's servers, watched jobs, and shipping in the npm package with its install command come after the first version.
> - The window's redesign (`MA08` `MA09` `MA11` `MA14` `MA24` `MA27` `MA28` `MA29`): the Board's API carries every value Status, Chats, a chat, Workers, Accounts, Backup, Logs, People and Settings' Machines, Agents, Chats and Household tabs need, and Status, Chats beside its conversation, Activity, Machines, Accounts, Backup, Agent presets, People, Hub settings, Hub programs and Open Quickly are drawn.

## Where does it live, and how do I get it?

- The app is built with **Apple's own frameworks only**: SwiftUI, AppKit, Foundation and UserNotifications. No web view, no browser engine inside it, no cross-platform toolkit. A page it cannot draw natively, such as Grafana's dashboards, a provider's sign-in, or a Board page it does not draw yet, **opens in the Mac's default browser** at the Board's same address. ⚠️ `MA01`
- It runs on **macOS 15 or newer**, on any Mac of the household, whether or not that Mac runs the Hub. ⚠️ `MA02`
- **One script in the repository** builds the app: one bundle for Apple silicon and Intel Macs, signed ad hoc, ready to open. ⚠️ `MA03`
- It ships **inside the Hub's npm package**. `imprnt hub app` installs it into the person's Applications folder in their home and adds a **login item** that starts it at login, and on a Mac without the Hub first fetches the Hub's package and Bun as the install does ([`IH24`](200-install-hub.md)). Run again, it replaces the app with the installed Hub version's, keeping whether it opens at login. The Hub's own update replaces it too ([`IH17`](200-install-hub.md)). `imprnt hub app --remove` removes it. Neither asks for an administrator password. 🔲 `MA25`
- It is a **menu bar app**. Closing its window keeps it running in the menu bar. While its window is open it also shows in the Dock and the app switcher. **Quit** in its menu ends it. ⚠️ `MA04`

## How does it reach the Board?

- The app keeps **one Board address**. At its first start it looks, in this order: the Board on **this Mac itself** (`127.0.0.1`, port 1337), then each **Tailscale machine** that is online and answers the API on port 1337, from Tailscale's own list on this Mac. One that answers is saved. Several are offered to pick from, with their machine names. None: the person types the address. The address is the Board's own name, as the Board answers to it ([`BD03`](218-the-board.md)): its Tailscale address, `127.0.0.1`, or one of its other names, never `localhost`. ✅ `MA05`
- The app reads and presses **only through the Board's API** ([`BD61`](218-the-board.md)). It never reads the Hub's database, settings file or secret store, and it holds no password. Whatever it shows, the Board shows; whatever it does, a press on the Board does. ✅ `MA06`
- When the Board **does not answer**, the app says why in one line: it cannot reach the address, the address answers but is no Board, or the Board is **older than the app** and has no API yet. The views already shown stay, each marked **as of** the time it was read ([`X19`](000-everywhere.md)), and presses are off until the Board answers again. ✅ `MA07`

## What does it show?

- The **menu bar item** shows the Hub's state as an icon: **fine**, **needs attention** with the number of things waiting, **checking**, or **cannot reach**. "Things waiting" are the warnings that offer a press or a step for a person, the questions waiting for a yes, and the cut-off turns waiting for their person, as Status counts them. Clicking it opens the Mac's own **menu**, drawn by the system with its own highlighting and shortcuts:
  - a line with when the Hub was last **checked**, or checking, or why the Board does not answer; then Status's **Check again**;
  - when things wait, a section headed with **how many** ("1 item needs attention", "3 things need you"), else one line "All good"; then **each thing by its own name and its state**: a warning's title and value, a question's or a cut-off turn's name and value. Each is a submenu with **every press** it offers, worded as on the Board, a press that asks a yes asking it first in a native alert worded as the Board's, and **Show in Hub Control**, which opens the window at it: Status for a warning or a question, the chat's page for a cut-off turn;
  - this Mac's Hub programs in one line while all run, else one line for each one stopped, where this Mac runs the Hub;
  - **Open Hub Control**, **Open in Browser**, **Settings**, which opens App settings in the window, and **Quit imprnt Hub**, with the Mac's usual shortcuts.

  **Show in Hub Control** selects the thing's own row in the window.

  A press from the menu is the window's same press, on Status: its line stands **beside its control in Hub Control**, and since the menu has closed, any line other than done, such as a refusal, is also **notified**, titled with the thing's name. ⚠️ `MA08`
- The **window**, **Hub Control**, has a sidebar ordered by what a person does, not by the Board's menu: **Status**, **Chats** and **Activity** (what agents run now, with Stop, and what happened) at the top; then **Hub**: Machines, Accounts (keys, plan logins and tool logins) and Backup; **Setup**: Agent presets, People and Hub settings (the Board's Chats and Household settings as one page); and **This Mac**: Hub programs with their logs, and **App settings**. Every row selects a page; none acts as a button. A page the app does not draw yet shows its name with **Open in Browser**, in its place and in its sidebar row's menu. A page the app draws stands alone: no Open in Browser in its toolbar or its rows' menus; the Hub menu's Open in Browser (⌘O) and the menu bar item's stay. **Every Board page and every Board press is drawn natively**, each page as a table, an inspector for the selected row, settings applied as they change, and one line of presses. ⚠️ `MA09`
- The app draws natively **Status**, **Chats**, **a chat's page**, **Activity**, **Machines**, **Accounts**, **Backup**, **Agent presets**, **People** and **Hub settings**, each as values under a name, never as sentences, and each value once:
  - **Status**: what needs a person (warnings with their presses, questions waiting for a yes, cut-off turns), each named by its title and its state in a few words, with any step no press does; what is for information, folded; a section per machine, one row per fact; and **Usage**: each plan with its windows' use and when they reset, or that they have not been read, each key with its spend over the Spend period, and the period's totals. Its window subtitle says when the Hub was checked. A machine's name opens it on Machines.
  - **Chats**: the list of chats beside the selected chat's conversation, as Mail shows mail. Beside the conversation and an open inspector the list has room for one column, so it is a list, as Mail's beside a message, not a table: each row is the chat's name with its last message's time on the right and, only when its state is not the normal one, the state under the name. It is sorted by the View menu's **Sort By**: Last message, newest first and a chat with none last, which is the default, Chat or State, worst first; the sort is kept. The window splits in three, as Mail's does: the sidebar, the list and the conversation, the inspector on its trailing edge, and the Mac's own dividers between them set their widths. Until a divider is dragged, the list is as wide as a name of about twenty letters and its time need whole, and never narrower than a name of about fifteen letters and its time; the conversation keeps about 45 characters a line. The window is never narrower than they and an open inspector need: showing the inspector widens a window too narrow for it once, to that width, and never again however often it shows and hides. Last message shows as Mail shows a date: today its time, this year its day and month, before that its date in numbers, the whole time in its tooltip. It is grouped by person, a section each, the open chats first and the archived ones in a disclosure under them, with their count, which opens and closes from anywhere on its row. A chat's state shows only when it is not the normal one, in the same words as the Board's ([`BD70`](218-the-board.md)). Reopen and Reconnect are in each row's menu. Return in the list moves to the conversation; a double-click on a chat, **Open in New Window** in its row's menu, or the Chat menu's **Open in New Window** opens the chat in a **window of its own**, with the same conversation, strip of what needs a person, presses and inspector as beside the list, so two chats can sit side by side. The chat windows left open open again at the next launch, except when the app starts at login, which opens no window. The search sits on top of the list, the Mac's own search field, its prompt saying what it looks through, and while it is in use its scope shows under it: **Chats** finds chats by their name, person, app and state, and **Messages** finds the messages that hold the words typed, across every chat, as the Board's Search messages does ([`BD71`](218-the-board.md)), one row each with its chat, person and time and the words around the match; typing goes on in the field while results come; picking one shows its chat with that message in view, the words found in it marked as a found word is, the older messages before it loaded as needed.
  - **A chat**, beside the list: what needs a person above the conversation, each named by its thing and its state in a few words with its presses, as on Status; the conversation as one selectable text, its older messages loaded as the reader scrolls to its top, the chat's state as the window's subtitle, in the list's words, its presses (Stop, Resume, Reopen or Reconnect, then Pause, Compact and Restart) in the toolbar, with **Find...**, which opens the conversation's find bar as the Edit menu's Find does, and **Copy Conversation** in its More menu, and an inspector with its **Overview** (its name, renamed on Return where a rename can apply ([`BD72`](218-the-board.md)), its agent's state while it has one, machine, platform, engine, provider, the model its preset runs with its effort beside it where the engine has one, the model of its last answer where it differs, when its last message came, its cost over the spend period and over its whole life, each a link to Grafana's spending narrowed to the chat while Grafana answers, permissions, their count opening the rules a row each in a popover tall enough for about twenty rules and never taller than the screen, and tool servers, each that is its person's tool with a sign-in or a key a link that selects that tool on Accounts, with the Board's words for its state, such as Signed out, beside it while it does not work) and its **Settings** (Agent: its preset, the chat's only agent choice, its menu ending with **New Preset**, which opens Add Preset and switches the chat to what it adds ([`EN03`](207-engines-and-presets.md)); Between messages; Notes and harvest: Harvest and Stop a harvest after; Progress in chat: its three choices), under the names Hub settings gives the household's defaults, each applied as it is changed. A choice that follows the household's default ([`BD75`](218-the-board.md) [`EN37`](207-engines-and-presets.md)) shows the value it comes to in its closed pop-up in secondary (grey) text, and a value the chat set in the usual text, with nothing else to mark it. Its menu lists the values, then after a divider **Use Household Default**, and its right-click menu has **Reset to Default** while the chat has its own. Picking the value it follows makes it the chat's own. Stop a harvest after is a menu of longer times than the household's, which it shows in grey while it follows.
  - **Activity**: one table of what runs now, each answer in progress, worker and council, and under it what ran **Earlier**: finished workers and councils and Status's history, newest first, with **Older** for the history before. Its columns are Time, What and Kind, and on request Chat, Machine, Took and Cost, which most events leave empty; What takes the width left and reads whole beside the inspector, a long one on a second line. A state shows only when it is not the normal one, such as Failed or Stopped. A filter picks All, Agents or Events. **Stop** is in the row's menu and on ⌘., and works without the agent ([`BD52`](218-the-board.md) [`BD53`](218-the-board.md) [`BD59`](218-the-board.md)); Open Chat is the row's main action. The inspector shows a worker's **Overview**, its **Commands** with their input, and its **Report**, its result and what its engine reported, as one selectable text; an answer's or an event's facts. The window subtitle says how many run.
  - **Machines**: one table of the household's machines, with role, state, version, memory, disk, load, temperature, agents and last report, the join requests above them with **Approve** and **Refuse**, and **Update all machines** in the toolbar while a newer version waits. The inspector shows a machine's **Overview** (its health, its name, renamed as it is changed, its update with **Retry**), its **Active chats** (the numbers, applied as they are changed, the number recommended with **Use**, and the answers held for memory this week) and, for an added machine, **Remove machine** and **This machine is lost or broken**, each asking first; for the main machine, its **Log**: the Board's Logs ([`BD66`](218-the-board.md)), one log at a time picked by its name, its newest lines last as one selectable text, with a filter and **Pause**, read again while shown.
  - **Accounts**: one table of what the Hub signs in with, in sections **Plans**, **Keys**, **Tool accounts**, **Chat apps** and **Hub**, with its name as it stands alone ([`SE12`](219-secrets.md)), the one Status's Usage gives it too, whose it is, its state only when it is not the normal one (**Not set**, a login broken or not signed in), its use (a plan's windows from Status's Usage, a key's spend) and when it was set. A plan is each plan login the Board sets, by engine and person; the others are the Board's own secret rows, a tool login also its person's tool. The inspector shows its **Overview** (where it is held, when and by whom it was set, what uses it), for a plan its **Logins**, each machine with its state and **Sign In**, and its **Usage** (its windows, and its spend by day). **Sign In** opens a sheet that follows the login: **Open Sign-In Page** in the browser once the machine has the page, a field for the code Claude shows, the code Codex shows, and **Cancel**. **Show** opens the value in a sheet (`MA15`); **Change** a sheet with a hidden field; **Remove** first names every chat and part that uses it, as the Board answers the press ([`SE15`](219-secrets.md)). **Add Subscription Account** asks the engine, the person and the machines; **Add Tool** the person, the tool's name, its address, how it signs in, and a sign-in's client ID and scopes. A tool signs in from its row, and the sign-in finishes in the browser.
  - **Backup**: its **Destination**, with **Change**, a sheet that picks one of the destinations the Board offers, or connects Yandex Disk, whose sign-in runs in the browser and whose address is pasted back in the sheet; its **Copies**, one table of each machine's archives with the last good copy, its kind, the copies kept, and the state only when it is not the normal one, a failed copy's **Retry** in its row's menu; every other failed action with its **Retry**; **What each machine copies**, a row of boxes for each machine; and its **Settings**, each applied as it is changed. In the toolbar: **Back Up Now**; **Restore a File**, a sheet that picks a copy, then a file from a list a search filters, restores it after asking first and shows the Board's line in the sheet, and for a chats copy opens its chat history in a window of its own, as one selectable text ([`BD57`](218-the-board.md)); **Show Recovery File** (`MA15`); and **Restore a Machine**, a sheet with the steps that bring a lost machine back from the recovery file at its terminal ([`BK16`](214-backup.md)), with **Show Recovery File**. A copy picked in Restore a File also offers **Show recovery file for this copy**. Reading the page again starts no backup work; a copy's files and its chat history are read once, when asked for ([`BD65`](218-the-board.md)).
  - **People**: one table of the household's people, with Name, App, Runs on, Machine and Open chats, and **Use household default** in a row's menu where the person has their own. The inspector shows **Setup** (the name, renamed on Return; **Machine**: setup, machine and fallback, saved together with **Save**; harvest; councils, saved with **Save**; and **{n} tool accounts**, which selects that person's tool logins on Accounts), **Quiet hours** (from, until, what still reaches them, and the late warnings folded), and **Plugins** (each plugin with its switch for all chats and for each chat, the chats still on old instructions as a caption, **Edit**, and **Add Plugin**, each a sheet with its name, kind and text). **+** opens a sheet to add a person: the chat app, the account ID, the server ID for Discord, a name and a vault; the Board's line and the bot's invite link show in the sheet.
  - **Agent presets**: one table of the household's presets with Name, Engine, Pays, Model, Effort, Chats and Default, a preset that cannot run saying why (an engine missing on a machine, a key not set). The inspector shows the preset's model, effort and name with **Save**, enabled only when something changed, its key, models offered, compaction, context size and plan lines under **More**, saved with them as one, and when it was made and by whom. Effort offers what the model picked takes, and another model keeps the effort it takes, else medium, else its first, as the web page does; a preset given another model or effort stays selected under its new ID. Beside them each machine its engine is missing on, with **Install**, also in the row's menu; whom it is the default and the fallback for, and how many chats run it; **Make household default**, which asks whether new chats only or every chat moves too, **Switch all chats to this preset** on the household default, and **Remove** on every preset, which asks first and names the chats that move; on the household default the Board's refusal says what to do first. **+** adds a preset in a sheet: one of the four engine and payment combinations, then only what that combination asks.
  - **Hub settings**: the Board's Chats and Household settings as one grouped form, a section per group, in the Board's order ([`BD74`](218-the-board.md)): first the household's defaults of what a chat's own Settings sets, under the names a chat's Settings gives them (Default preset, Between messages, Notes and harvest, Progress in chat), then the rest by subject, each section with its introduction. A section holds what a person changes, then its **advanced** settings. One stock toggle at the top of the form, **Show advanced settings**, kept for this Mac and off at first, shows the advanced rows in their own sections; a section of advanced settings alone shows only with it. Each setting shows its name, its control and its unit, with its help as a tooltip; one that differs from its default has **Reset to Default** in its menu. How long or how much is a pop-up menu of usual values in words, such as 1 hour or 200,000 tokens, ending with **Custom**, which opens a number field under it; a value of the person's own stands among them. A chat's own amount, Backup's, a person's limits and a machine's are the same menus; one that follows the household shows its value in grey, and its menu ends with Use Household Default. How many is a number with its unit, singular beside 1, and the Mac's stepper, and a port a plain number. A time of day is the Mac's time field, in 12 or 24 hours as the Mac is set, on the household's clock. Compact long chats automatically is a menu of its ways with that way's number under it. Numbers use the Mac's number format. What a stepper or the time field changes applies once it rests. A pick that cannot work now says why under its row, with a button that puts it right: Deepgram with no key opens a sheet to type the key, hidden. The preset's menu ends with **New Preset**, as a chat's does. A setting applies as it is changed, its group saved with its tab and the version it was read with ([`BD68`](218-the-board.md)), and a refusal stands under its row. Search filters every row, advanced ones included, by name, help and value; a setting picked in Open Quickly that is advanced turns the toggle on. The Dashboards section shows Grafana's warnings from Status with their presses, **Install** among them while Docker is missing, also while its advanced rows are hidden, and the household's settings of a Board that holds only a copy show, with no control enabled.
  - A provider's name in Status's **Usage** selects it on Accounts, and a tool server's name in a chat's Overview selects that tool's login there.

  Every other Board page opens in the default browser at the Board's same address: every page in the sidebar the app does not draw. A press the Board answers with such a page is sent from the app, and its line shows in the app. ⚠️ `MA24`
- **Every line comes from the text catalog** ([`X18`](000-everywhere.md)). The Board's lines arrive already worded in the API's answers. The app's own lines, such as its menu and the line for a Board it cannot reach, are made from the catalog into the app when it is built, and a check fails on any word the app's code writes itself. ✅ `MA10`
- Times show in the **household's time zone** ([`BD10`](218-the-board.md)): the Board's worded times as it words them, and the times the app formats from the API's exact values in that zone too. The window's foot names the zone when it is not this Mac's own. ⚠️ `MA11`
- A view of **state** (Status, Chats, a chat) reads itself again **every 10 seconds** while it is shown, or sooner when the Board asks for sooner. A typed value applies on Return or when its field is left, as a Mac field commits its edit. A read again **never replaces** a field the person is typing in, and **never starts work** on the Hub ([`BD65`](218-the-board.md)). A form being edited keeps the settings version it was read with, so a save over someone else's newer change is refused as on the Board ([`BD46`](218-the-board.md)). ⚠️ `MA12`
- A read again keeps the person's **place**: the selected row, the scroll position, what is unfolded and the keyboard focus. New messages in a chat never pull the reader away from older history they are reading. ⚠️ `MA26`
- A chat's conversation shows each message's **attachments** as the Board's history does ([`BD73`](218-the-board.md)), fetched through the API and kept in the app's caches folder. A picture is drawn in the text, scaled to the column, and opens in the default app on a click. Any other file, a voice note included, is a row of the file's own icon, its name as a link, and its kind and size; the link opens it in the default app. The app has no player or viewer of its own. A file opened from the app is marked as downloaded, so the Mac asks before it runs anything. A copy across a picture or a file row copies its file name. ⚠️ `MA30`
- Rows have **context menus** with their presses and Copy, and every line of text can be selected and copied. A chat's conversation is selected and copied **across messages**, the whole of what is loaded at once, and each message has **Copy Message**. A table copies its selected rows, a section of facts copies as a whole. ⚠️ `MA27`
- A pressed button is disabled with the Mac's small **spinner** beside it until the Board answers. A press is sent **once**, never again by itself, and waits as long as the press may take. A refusal or failure shows **beside the control** that sent it, in the Board's words; a press from a list's context menu shows its line in the list's footer. ⚠️ `MA28`
- The app is drawn with the Mac's **stock controls** only: forms, lists, tables, sections, menus, toolbars, alerts and links as SwiftUI and AppKit draw them, never a hand-made row, badge, box or link. It follows the Mac's **light and dark** appearance, uses the system's font and **SF Symbols**, and takes the **system accent** the person chose in System Settings for selection, links and the main press, never a brand colour. A state is always said in words beside its symbol, in the system's own green, orange or grey, never by colour alone. A normal state, such as a chat whose channel was deleted, shows no warning mark. Help is a short tooltip, never a sentence beside a control. ⚠️ `MA13`
- Pages and presses have **keyboard shortcuts** where the Mac has a usual one: ⌘1 Status, ⌘2 Chats, ⌘3 Activity, ⌘4 Machines, ⌘5 Accounts, ⌘6 Backup, ⌘7 Hub programs, ⇧⌘O Open Quickly (go to a chat, a page or a Hub setting by its name), ⌘R Refresh, ⇧⌘R Check again, ⌘O open this page in the browser, ⌘0 Open Hub Control from the menu bar item's menu, ⌥⌘I show or hide the inspector and ⌥⌘1 to ⌥⌘3 its tabs, on a chat ⌘. its state's press and ⇧⌘C Copy Conversation, ⌘F the Edit menu's Find, which finds in the conversation when it has the keyboard, as a chat's **Find...** in its More menu does from anywhere, ⌥⌘F the Edit menu's Filter, which puts the keyboard in the list's search, ⌘, App settings in the window, from the app's menu, the menu bar item's menu and the Dock's, ⌘W close the window, ⌘Q quit. A press that needs a yes asks with a native confirmation, worded as the Board's. ⚠️ `MA14`
- A table with column headers **sorts** by any of them, and again in reverse, keeping its sort; the default sort of each is the one a person looks for first. ⚠️ `MA29`
- A value the Board **shows once**, a secret on **Show** ([`SE13`](219-secrets.md)) or the backup's **recovery file** ([`BK16`](214-backup.md)), shows in a sheet with **Copy**, and the recovery file also with **Save** and each of the two archive keys it holds on a line of its own. The recovery file a destination's setup ends with ([`BK39`](214-backup.md)) shows in the same sheet. It is kept nowhere after the sheet closes: the app asks for it with its own press, which no page or press line keeps, and the API marks the answer never to be stored. ⚠️ `MA15`

## When does it notify?

- The app notifies, through the Mac's own notifications, when it sees **for the first time**:
  - a **warning** that asks for a press or a step of a person: its title is the notification's title, its state and any step its text;
  - a **question waiting for a yes** on the Board: a machine that asks to join ([`IH22`](200-install-hub.md)), a new Hub version ([`BD50`](218-the-board.md)), a new version of a changed dashboard ([`GF22`](217-grafana.md));
  - a chat whose **cut-off turn** waits for its person ([`CT20`](206-cut-off-turn.md)).

  A warning that only informs is not notified. Without the person's permission to notify, the app works the same: the menu bar still shows what waits, and App settings say that notifications are off, with **Open System Settings**. ✅ `MA16`
- Each of these notifies **once**. A warning notifies again only after it has gone and come back. What was notified is remembered across restarts, for each Board apart. At the app's very first look at a Board, what is already there is remembered and **not** notified. A summary the Board could not read whole forgets nothing. A notification whose cause is gone is taken out of Notification Centre. ✅ `MA17`
- A notification carries the **presses that need no field and no yes**, such as Seen, Fix with an agent, or Yes on a join under the name the machine asked with, worded as on the Board. Pressing one sends the same press, and a refused one notifies its line, titled with the thing's name. Clicking the notification opens the window at its page. ⚠️ `MA18`
- When the Board has not answered for **10 minutes**, the app notifies once. When it answers again, it notifies once more. ✅ `MA19`

## What does it show about this Mac?

- **This Mac** shows the **Hub's programs** this Mac runs, the database, the Board, the chats and repair on the main machine, the chats and repair on an added machine ([`IH10`](200-install-hub.md)), each with whether it runs. **Start Hub on this Mac** starts them. **Stop Hub on this Mac** stops repair first, so nothing starts the others again ([`SR04`](215-self-repair.md)), then the rest. **Restart** restarts one program. The app asks the Hub's own program for all of this (`imprnt hub services`), which uses the Hub's own service manager and helper ([`IH04`](200-install-hub.md)) and checks first that it may: it never asks for a password, and where the helper would need one it says so in one line and changes nothing. A Mac with no Hub says so. ✅ `MA20`
- **Hub apps** shows this Mac's programs as a table, and below it the selected program's log, its newest lines last, following the file as it grows, with **Pause**, a filter that keeps only the lines with its words, and **Open in Console**. ⚠️ `MA21`
- This Mac also shows **imprnt Core's** memory servers running on it, how many and since when. They belong to the agents that started them, so the app only shows them. 🔲 `MA22`
- The person may name **watched jobs**, background jobs of their own account on this Mac, by their job label. Each shows whether it is loaded and running, its last exit status and its logs, with **Run now** and, while it runs, **Stop**. 🔲 `MA23`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md)). The Board's own lines come in the API's answers ([`BD62`](218-the-board.md)).

| When | The line | ID |
|---|---|---|
| No Board found at first start | Could not find a Board on this Mac or Tailscale. Enter the Board's web address. | `MA05` |
| Several Boards answer | Choose a Board: {machines} | `MA05` |
| An address that answers but is no Board | {address} responded, but it is not an imprnt Board. | `MA07` |
| An address that does not answer | Cannot connect to the Board at {address}: {reason}. | `MA07` |
| A Board older than the app | The Board at {address} is older than this app. Click **Update all machines** on the Board to update. | `MA07` |
| A view not read now | Updated {time} | `MA07` |
| Menu bar, last check | Checked {time} | `MA08` |
| Menu bar, fine | All good | `MA08` |
| Menu bar, needs you | 1 thing needs you / {n} things need you | `MA08` |
| A thing waiting, in the menu | its own name, with its presses and **Show in Hub Control** | `MA08` |
| Menu bar, cannot reach | Cannot reach the Board | `MA08` |
| The menu's items | **Open Hub Control** **Open in Browser** **Settings** **Quit imprnt Hub** | `MA08` |
| This Mac's programs, all running | Hub apps: running | `MA08` |
| The window's name | Hub Control | `MA09` |
| The sidebar | Status · Chats · Activity; Hub: Machines · Accounts · Backup; Setup: Agent presets · People · Hub settings; This Mac: Hub programs · App settings | `MA09` |
| The Go menu | Go, with **Open Quickly** | `MA14` |
| The Edit menu | **Find**, the Mac's own; **Filter** | `MA14` |
| A page the app does not draw yet | its name, button **Open in Browser** | `MA24` |
| Chats, its sort | **Sort By**: Last message · Chat · State | `MA24` `MA29` |
| A chat in its own window | **Open in New Window** | `MA24` `MA14` |
| Chats' search, and a match | Chats · Messages; Search chats · Search messages in all chats; the Board's words for an empty search | `MA24` |
| A chat's inspector | Overview · Settings | `MA24` |
| A chat's Overview | Name · Agent · Machine · Platform · Engine · Provider · Model · Last answer · Last message · Cost, {period} · Cost, all time · Permissions, {n} rules · Allowed · Tool servers, a tool's state beside it | `MA24` |
| A chat's More menu | the quiet presses · **Find...** · **Copy Conversation** | `MA24` `MA14` |
| A chat's Settings | Agent · Between messages · Notes and harvest · Progress in chat; a followed value in grey · **Use Household Default** · **Reset to Default** | `MA24` |
| A chat's conversation | **Show older messages** · **Copy Message** · **Copy Conversation** · No messages yet | `MA24` `MA27` |
| An attachment the Board did not send | Could not open {name}: the Board did not send it. | `MA30` |
| Status's sections | Needs you · For information · Usage; a section per machine, by its name | `MA24` |
| Status's usage | 5 hours {percent} percent · Week {percent} percent · Resets {time} · {spent}, {period} · nearly full; its totals {spent} spent ({atApi} at API rates) | `MA24` |
| Activity, its sections and columns | Running · Earlier · Time · What · Kind; on request Chat · Machine · Took · Cost · **Older** | `MA24` |
| Activity, its kinds and filter | Answer · Worker · Council · Warning · Seen · Cleared · Event; **Show** All · Agents · Events | `MA24` |
| Activity's inspector | Overview · Commands · Report; Started · Took; Command · Input; No commands yet · Nothing reported yet | `MA24` |
| Activity's subtitle | {n} running | `MA24` |
| Activity's row menu, and its table with nothing in it | **Open Chat**; No activity yet | `MA24` |
| Machines' columns | Machine · Role · State · Version · Memory · Disk · Load · Temperature · Agents · Reported; main · added | `MA24` |
| Machines' inspector | Overview · Working chats · Log; Name · Update · Recommended · Held for memory, 7 days | `MA24` |
| Backup's sections and columns | Destination · Copies · What each machine copies · Settings; Machine · Archive · Last good copy · Kind · Kept · State; Notes · Chats; Daily · Full; each machine's Notes · Chats · Settings files | `MA24` |
| Backup's presses | **Change** **Back Up Now** **Restore File** **Show Recovery Key** **Restore Machine** | `MA24` |
| Restore File | Copy · Files · Search · No files in this copy · **Read Chat History** · the Board's line | `MA24` |
| Restore Machine | Use the recovery key to restore a lost machine from backup. · Save the recovery key on the new machine and run the Hub restore in its terminal, as the Board has no button for this. | `MA24` |
| The recovery file shown once | the Board's heading and where to keep it · Notes backup key · Chats backup key · **Copy** **Save** **Done** | `MA15` |
| Machines' Log | Log · the Board's Logs lines | `MA24` |
| Accounts' sections and columns | Plans · Keys · Tool logins · Chat apps · Hub; Name · Whose · State · Usage · Set; Login broken | `MA24` |
| Accounts' inspector | Overview · Logins · Usage; Whose · Held on · Set · Used by; Day · Turns · Tokens · Cost | `MA24` |
| Accounts' presses | **Sign In** **Add Subscription Account** **Add Tool** | `MA24` |
| The Log in sheet | **Open Sign-In Page** · Waiting for the machine to start sign-in · **Close** · **Done** | `MA24` |
| A value shown once | its name as it stands alone ([`SE12`](219-secrets.md)) · **Copy** **Done** | `MA15` |
| People's columns and inspector | Name · App · Runs on · Machine · Open chats; Setup · Quiet hours · Plugins; {n} tool logins; All chats · Each chat | `MA24` |
| People's presses | **Add Plugin** **Add Person** | `MA24` |
| Open Quickly | Open Quickly · Jump to a chat, page, or setting · No match | `MA14` |
| Agent presets' columns | Name · Engine · Pays · Model · Effort · Chats · Default; Plan · Key | `MA24` |
| A preset in the inspector | **Save** · More · Used by · Compaction · Made by · Made · button **Add Preset**; the Board's words for the rest | `MA24` |
| A preset menu's last item, a chat's and Hub settings' | New Preset | `MA24` |
| Hub settings | Show advanced settings · **Reset to Default** · Custom | `MA24` |
| Hub programs' columns | Program · State; Running · Stopped | `MA21` |
| A chat's cost | {amount}, in US dollars with the bare symbol: $1.80 · plan · No price · under one cent | `MA24` |
| Status's machines | online · offline · report late · {used} of {total} GB · {n} C | `MA24` |
| Window subtitle | a chat's state on its page; Checked {time} · Checking · Check did not finish on Status | `MA24` |
| A setting someone changed first | Not saved: changed elsewhere · Now: {value} · button **Save Again** | `MA12` |
| The inspector | **Show Inspector** / **Hide Inspector** · No selection | `MA14` |
| The line of a press sent from a menu or the toolbar | the Board's line · button **Close** | `MA28` |
| Durations | {n} min · {h} h · {h} h {m} min | `MA11` |
| App settings, finding the Board | **Find Board** · Looking · Found | `MA05` |
| Window foot, when the household's zone is not this Mac's | Times in {zone} | `MA11` |
| Notifications refused | Off in System Settings · button **Open System Settings** | `MA16` |
| A cut-off turn notified | {chat}: paused and waiting for {person} to reply. | `MA16` |
| Board gone for 10 minutes | The Board has not responded for 10 minutes. | `MA19` |
| Board back | The Board is back online. | `MA19` |
| This Mac's Hub | This Mac is the main machine. / This Mac is an added machine. / The Hub is not installed on this Mac. | `MA20` |
| Buttons for this Mac's Hub | **Start Hub on this Mac** **Stop Hub on this Mac** **Restart** | `MA20` |
| A program's state | {program}: running / {program}: stopped | `MA20` |
| The helper needs a password | Administrator access is required on this Mac. Run the Hub installer again. | `MA20` |
| A log | buttons **Pause** **Filter** **Open in Console** | `MA21` |
| Core's servers | imprnt Core: {n} memory servers running, the oldest since {time}. | `MA22` |
| A watched job | {label}: running / not running, last exit {status} · buttons **Run now** **Stop** | `MA23` |

## Settings

These are the app's own settings, kept on this Mac only, on the **App settings** page under This Mac: Board (address, state, machine, Hub version, Find the Board), Notifications, and General.

| Setting | What it does | Default | Where |
|---|---|---|---|
| Board address ⚠️ | The Board the app reads and presses through (`MA05`). | found at first start | App settings |
| Warnings ⚠️ | Notifications for new warnings and cut-off turns (`MA16`). | on | App settings |
| Questions ⚠️ | Notifications for questions waiting for a yes (`MA16`). | on | App settings |
| Board offline ⚠️ | Notifications when the Board stops or starts answering (`MA19`). | on | App settings |
| Open at login 🔲 | Whether the app's login item, registered with the Mac's own login items, starts it at login (`MA25`). | on | App settings |
| Watched jobs 🔲 | The job labels shown under This Mac (`MA23`). | none | App settings |

## Acceptance tests

- Build the app with the repository's script, open it on a Mac without the Hub: it finds the Board on Tailscale, and its window shows the same warnings as the Board's Status.
- Press **Seen** on a lost message's warning in the app: the Board's Status no longer shows it, and the app's notification for it is gone from Notification Centre.
- Open Status, Chats and a chat's page in a browser and in the app: every line and every button of the browser's page is in the app's, and no other.
- Open a Settings tab in the app before it is drawn natively: the browser opens at that tab.
- Type in a field on a chat's page in the app without leaving it and wait a minute: the field keeps what was typed, and the history has moved on without moving the reader.
- Send a chat a photo and a voice note, and open the chat in the app: the photo shows in the conversation, scaled to it, and opens in Preview on a click; the voice note is a row that opens in the default player.
- Press **Restart** on a chat twice quickly: one restart is asked.
- Open a chat's Settings in the app: its agent is one Preset picker, with no model, effort or compaction. Pick another preset: the Board's chat page shows it, and the chat's next reply runs on it.
- Pick **New Preset** at the end of a chat's preset menu: Agent presets' own Add Preset sheet opens; once it adds the preset, the chat switches to it. The same at the end of Hub settings' Preset menu makes it the household's default.
- Type a new name in a chat's Overview and press Return: the chat and its Discord channel take the name, and a General's Overview has no name to change.
- Ask a machine to join: the app notifies once with **Yes**. Press it in the notification: the machine joins under the name it asked with, and restarting the app does not notify again.
- Refuse notifications when the app asks: the menu bar still counts what waits, and nothing else changes.
- Stop the Board's machine for 10 minutes: the app notifies once, the menu bar shows **cannot reach**, the views stay marked as of their time. Start it: the app notifies once more.
- On an added Mac that runs the Hub, press **Stop Hub on this Mac**: its chats and repair stop and stay stopped. Press **Start Hub on this Mac**: both run again.
- Point the app at a Board older than the app: it says the Board is older, and nothing is pressed.
- Leave the window on Status for two hours: no check runs other than the hourly one and those pressed.
