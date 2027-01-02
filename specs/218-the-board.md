# The Board

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- The **Board** is the Hub's web page. It opens in a browser over **Tailscale**, with **no password**. `BD01` `BD03` [`X30`](000-everywhere.md)
- After the install, the Board, the chats and the **Mac app** are **the only controls** of the Hub. The Mac app reads and presses through the Board's **API**, which runs the same reads and press handlers as the pages, so the two never disagree ([`MA`](223-mac-app.md)). `BD61` `BD62`
- Some Board buttons work **without the chat's agent**: **stop** a worker or a council, **cancel** a move, **change a chat's preset**, **rename a chat**, **stop or restart a chat**. [`X16`](000-everywhere.md) `BD52` `BD53` `BD54` `BD72` `BD55` `BD59`
- **Status** answers 2 questions: what needs action **now** (warnings), and how the **providers and machines** do over time. `BD15`
- A **warning** stays until its cause is gone. Nothing clears itself. `BD23`
- **Chats** lists every chat. Each chat has its **own page** with its setup, history and **cost**. `BD26` `BD35` `BD58`
- **Settings** adds a **person**, **renames** one, **updates** the Hub on every machine, and **retires** an added machine. `BD49` `BD60` `BD50` `BD51`
- This page says what the Board **does**. How it looks is left to the design, and is not a rule. 📐

Words on this page:
- **Hub**: the program that runs the household's chats and their assistants.
- **Tailscale**: the private network that joins the household's machines, which the Hub needs ([`IH25`](200-install-hub.md)).
- **Main machine**: the machine that holds the Hub's database. It runs the Board. **Added machine**: any other machine of the household.
- **Check**: the Hub's own health check. It finds what is wrong and makes the warnings.
- **Warning**: an entry on Status: what is wrong, its facts, and what to do.
- **Provider**: a model plan or a paid key the Hub uses, for example a Claude plan.
- **Retire**: remove an added machine from the household for good.

```mermaid
flowchart TD
  BD01["`A person **opens the Board** over Tailscale`"] --> BD03{"`Does the request use the **Board's own name**, and not come from another website?`"}
  BD03 -- no --> BD03b["`**Not found**. Nothing changes`"]
  BD03 -- yes --> BD44{"`Is the last check **older than 10 minutes**?`"}
  BD44 -- yes --> BD17["`**A check starts**. Status says Checking now`"]
  BD44 -- no --> BD15["`**Status**: warnings, providers, machines`"]
  BD17 --> BD15
  BD15 --> BD23{"`Is the **cause gone**, or was **Seen** pressed on a lost message since its last failed retry, or on a gone machine's warning?`"}
  BD23 -- no --> BD23b["`The warning **stays**`"]
  BD23 -- yes --> BD23c["`The warning **goes**, and the Board's history says so`"]
  BD01 --> BD46{"`A save: did the settings **change since the page opened**?`"}
  BD46 -- yes --> BD46b["`**Not saved**. What was typed stays`"]
  BD46b -- "Show current values" --> BD56["`The **current settings** show, with what was typed **next to them** to copy`"]
  BD46 -- no --> BD12["`**Saved**`"]
```

> [!warning] Not true yet
> - `BD55` chat moves are not built, so there is no running move to cancel.
> - `BD01` `BD06` `BD10` `BD14` `BD26` `BD29` `BD31` `BD36` `BD37` `BD43` `BD75`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - `BD35` a chat's page showing its setup as the chat really runs it has tagged tests, but is not yet verified in full; a value nothing records saying "not recorded" is done.
> - `BD62` the two-way test covers Status, Chats, each chat, Background tasks, each worker, Settings' Machines, AI presets (with its add pages), Household settings, Sign-ins and keys and People tabs, each person's page, Add a person, each provider's page, Backup with a copy picked and its chat history, Logs and the message search of a seeded Board; Grafana's questions on Status are not seeded, so they are not held to the page yet.
> - `BD61`: the API has Status, Chats, a chat's page, Background tasks, a worker's page, Settings' Machines, AI presets, Household settings, Sign-ins and keys and People tabs, a person's page, Add a person, a provider's page, Backup, Logs, the message search and the summary, and the presses those pages offer ([`MA24`](223-mac-app.md)); the rest come next.

## Where does it live, and how do I open it?

- **The Hub** serves the Board from the **main machine** ([`IH10`](200-install-hub.md)). It reads the Hub's database and settings, and saves settings through the Hub's own writer.
- **Browser:** the Board's address on Tailscale.
- **Mac app:** the same pages and presses, drawn natively from the Board's API ([`MA`](223-mac-app.md)).
- After the install, a person controls the Hub **only through the Board, the chats and the Mac app** ([`X16`](000-everywhere.md)).
- **CLI:** `imprnt hub check` runs the same check and prints the same warnings.
- **MCP:** no tool shows a Board page. A chat reads watchers with the watchers tool ([`WA`](216-watchers.md)).

## Who can open it?

- The Board listens **only on the machine's Tailscale address and on the machine itself** ([`IH20`](200-install-hub.md)), never on every address. **Nobody signs in** ([`X30`](000-everywhere.md)). ⚠️ `BD01`
- It answers on **port 1337**, unless the settings name another. Port **8443** is reserved for HTTPS tool sign-ins; settings refuse it as the Board port with one line asking for another port. ✅ `BD02`
- A request under another host name, or a press sent from another website, gets **"not found"** and changes nothing. Every route checks its caller before reading a body. Ordinary request bodies are bounded at 1 MiB. A vault push and a file transfer have no total-size ceiling. A push is streamed to disk as it arrives, so the Hub's memory stays bounded while the disk keeps up with the network. A fetch's answer is written to disk as git makes it, then sent from there at the network's pace, so memory stays bounded while the disk keeps up with git; it is sent once git has made all of it, and takes its size on disk until it is older than **Longest run on one copy** ([`SY17`](213-vault-sync.md)), when the Board removes it within a minute, with or without a later git request and whichever Board process made it, while a send already under way still arrives whole; a full-disk warning names that size as room the Hub gives back itself ([`SR16`](215-self-repair.md)). What a push or a fetch left on disk when its Board stopped is removed at the Board's next start. ✅ `BD03`
- A press from the **Board's own machine** counts like any other press. ✅ `BD04`

## What is on it?

- It has a page for **Status, Chats, Background tasks, Dashboards, Backup** and **Settings**. Dashboards shows only with Grafana set up, and Watchers ([`WA`](216-watchers.md)) once they are built. ⚠️ `BD06`
- **Every page and every button works from a phone's browser.** ✅ `BD08`
- Every page and every line, outage lines included, shows its times in the **household's time zone** ([`X`](000-everywhere.md)) and names the zone. ⚠️ `BD10`
- A chat is called **by its name**, never by an id. ✅ `BD32`
- A value nothing records says **"not recorded"**. The Board never guesses one. ✅ `BD35`

## What happens when I save?

- A save from a page opened **before another change** is refused, and what was typed stays. ✅ `BD46`
- **After** a save is refused that way, a **Show current values** button shows the settings as someone else saved them, with what the person typed **next to them**. The person copies over what they still want and saves again. ✅ `BD56`
- A Board on an added machine, which holds **only a copy** of the settings, shows them and saves nothing. ✅ `BD47`
- A saved setting works **from the next message**, with no restart. ⚠️ `BD14`
- Each setting says in **plain words** what it does, in **75 characters at most**, so a program shows it as a tooltip, and none where its name, its choices and its section's introduction already say it. Each section opens with an **introduction** of one to three sentences, which its settings' lines do not repeat. ⚠️ `BD43`
- Each setting has **the control its value asks for**, and none is typed as a small language. **How long or how much** (a time, a percentage, memory, tokens, characters) offers its usual values, and any other may still be typed, for a chat's own setting, Backup, a person's limits and a machine's as for the household's. **How many** (attempts, messages, seats) is a number to step, its unit singular beside 1. A **time of day** is a time field. A **choice with a number of its own**, as Compact long chats automatically, is the choice, then that number alone. Wait between attempts is one row for each wait. A row that does nothing under another setting's value shows only when it does something: Move messages older than with Move old messages to backups on, Transcription model with Deepgram, Split long voice messages every with a recogniser, and Describe photos with while some preset cannot see images. The web page types an amount beside its unit. ✅ `BD43`

## What does Status show?

- Status answers 2 questions, in this order: **Warnings** (act now), then **Providers** and **Machines** (over time). ✅ `BD15`
- It shows the time of the **last check**, with a **Check again** button. ✅ `BD16`
- **Check again** answers immediately and never holds the Board. Status says **"Checking now"** until the check ends. ✅ `BD17`
- The check also runs by itself **every 60 minutes**. ✅ `BD18`
- A Status page opened on a check **older than 10 minutes** starts a new check. ✅ `BD44`
- Each warning says **what is wrong and what to do**, with its facts. It is named first by its **title**, the thing and where it is, and its **state** in a few words, for example "OpenCode on mac: not installed"; its whole line, and the step a person takes where no press does it, follow. Every kind of warning has its title and state, and a title keeps each name as written, for example "reading-list harvest: not harvested for 3 days". ✅ `BD21`
- A warning from an added machine says **"as of {machine}'s last check"**, with its time. ✅ `BD45`
- A lost message's warning stays until its media arrives or a person presses **Seen** ([`VN19`](203-voice-photos.md)). Every other warning follows [`X06`](000-everywhere.md). ✅ `BD23`
- The warning of a machine retired as gone, which names what it held ([`SE20`](219-secrets.md)), also stays until a person presses **Seen**. ✅ `BD23`
- **Machines** shows each machine's health: runner, memory used of total, agents running, load, free disk, temperature, last report. ✅ `BD24`
- Status has a **history list** for repairs, announcements and warnings. A line about a warning names what happened to it, then the warning by its **title** and its **state**, as its card names it (`BD21`), for example "Cleared: OpenCode on mac: not installed"; its whole line is its tooltip. A stored line is worded by the catalog of the Hub that shows it: a line that catalog no longer words as it was stored, or never had, because an older Hub stored it or another machine runs a newer Hub, shows as from another Hub version, and the page around it still shows. ✅ `BD25`

## What do Chats and a chat's page show?

- **Chats** lists every chat with its **state** and **what it runs on**. Archived chats show **only under Archived**, with **Reopen**. A deleted chat and a council seat never show. ⚠️ `BD31` ⚠️ `BD26`
- A chat's state has **one set of words**, the same on the Chats list, a chat's page and in the Mac app: **Stopped early**, **Not responding**, **Channel deleted**, **Paused until {time}** (or **Held**), **Answering**, **Switching**, **Reopening**, **Reconnecting**, **Paused**, **Creating**, **Archiving**, **Deleting**, and for the normal ones **Open** and **Archived**. When several hold, the first in that order shows. A chat whose channel was deleted, open or archived, is in a normal state, never one that needs a person, and never Not responding, since its machine answers nothing for it until it is reconnected; an open one the Board can reconnect still offers **Reconnect**. ✅ `BD70`
- The Chats table and a chat's page show **the chat's own name**. Names are unique in the household ([`CH54`](204-chats.md)) except the Discord Generals, which are all called **General** ([`CH58`](204-chats.md)); each row shows its person beside the name, so no 2 rows look the same. ✅ `BD33`
- The **model** shown is the model the chat **really ran on**. ⚠️ `BD29`
- A chat's page shows its **setup as the chat really runs it**: machine, engine, model, effort where the engine has one for the model, platform, mode, provider, and the **real lists** of permissions and MCP servers its engine starts with. ⚠️ `BD35` ⚠️ `BD36` ⚠️ `BD37`
- The chat's **mode, pause and status in chat** change on its page. ✅ `BD38`
- Each choice on a chat's page that has a household default, its preset ([`EN37`](207-engines-and-presets.md)), Between messages, Harvest, Stop a harvest after and the two Progress in chat choices, shows the value it comes to. A value the chat follows from the household shows in **grey**, a value the chat set in the page's usual ink, and nothing else marks it: no words such as "household default" beside the value. Each has **Use household default** to follow again: the last of its buttons, or a list's first group, headed **Household default**, whose one entry is the value it comes to. Picking the value it follows, under **This chat**, makes it the chat's own. Stop a harvest after shows the household's time in grey, as its empty field's hint on the page, and offers only longer times, the only ones with an effect. Each setting's name, and its section's where both have one, is the one Household settings gives the household's default ([`BD74`](218-the-board.md)). ⚠️ `BD75`
- The page shows the chat's **history**, newest first. ✅ `BD40`
- A message in the history shows its **attachments**: what the person sent with it, and under its answer what the chat sent back ([`VN26`](203-voice-photos.md)). A PNG, JPEG, GIF or WebP picture, known by its own bytes, is drawn in the history, scaled to the column, and opens whole on a click. Anything else, a voice note, a PDF or a picture of another format, is a row with its file name, its kind and its size, which downloads the file. A file shows while the Hub holds it: one still downloading, or deleted by **Stored files** ([`VN33`](203-voice-photos.md)), shows nothing. Each file comes from the chat's own address followed by `/files/` and the attachment's id, which the Board looks up by its message and its chat, under the same rules as the history it shows on; it never takes a path from the request. A picture is served as a picture and anything else only as a download, so no file a chat holds opens as a page of the Board. ✅ `BD73`
- **When** older messages have moved to the backups ([`X25`](000-everywhere.md)), **Older** shows what is still in the database and ends with one line that says when older history moved to the backups. **View chat history** links to Backup, where a selected chats copy opens its transcript on request. The picker includes retained copies at earlier destinations and names their destinations. **Show recovery key for this backup** selects the copy for whole restore ([`BK16`](214-backup.md)). Older itself reads only live history. ✅ `BD57`
- The page shows the chat's **slowest answers**, each with how long it took, its times and what the Hub said meanwhile, each at its time. ✅ `BD41`
- A chat's page and **Status** show **each chat's cost** over the spend period, for example this week, from the cost its turns record ([`LG19`](208-logins-and-usage.md)), and a chat's page also its cost over its **whole life**. An amount is in US dollars, written with the bare symbol: $1.80. On a plan it is marked **at API prices**. With no price known it says **"no cost recorded"**, never 0. The cost is **shown only** and limits nothing ([`LG17`](208-logins-and-usage.md)). ✅ `BD58`
- **Search messages**, linked from Chats, finds the messages that hold **every word typed**, wherever each stands, in what a person wrote or the chat answered, across every chat: each match with its chat, its person, its time and the words around the match, which is where the words stand together, else the first of them, the newest first, at most 50, saying so when there are more. Letters match in any case, in Russian as in English, and ё and е are one letter. A match opens its chat's page at that message. It searches what the chats' pages show, so history moved to the backups is not searched, and a search starts nothing ([`BD65`](218-the-board.md)). The API has it as a read at `/api/v1/chats/search?q=` ([`MA24`](223-mac-app.md)). ✅ `BD71`

## What does the API give a program?

The API is how the Mac app ([`MA`](223-mac-app.md)) reads and presses. It is added beside the Board's pages and changes none of them.

- A Board page answers as data at **`GET /api/v1` followed by the page's own address**, with the same query, for example `/api/v1/chats/12?before=-300`. A Board press answers at **`POST /api/v1` followed by the press's own address**, with the **same fields** as the Board's form, sent as JSON, `version` included where the form has it ([`BD46`](218-the-board.md)). A press is answered with the page the Board answers that press with, as data, its line in it. An answer is marked never to be stored, since a press of **Show** answers with a value ([`SE13`](219-secrets.md)). A page or press the API does not have yet answers "not found" before anything runs. The routes a machine uses to join, sync or fetch ([`IH22`](200-install-hub.md) [`SY01`](213-vault-sync.md) [`SE04`](219-secrets.md)) and a browser's sign-in returns are not part of the API. ⚠️ `BD61`
- An API answer is drawn from the **same reads and the same press handlers** as its page, so what it says and what a press does cannot differ from the page. Its lines are the catalog's, worded as the page words them, its times worded in the household's zone beside their exact value, and each press it offers carries its label, its route and its fields. Where a page still decides in its HTML which presses it offers or how it words a line, a test holds the API's answer to the page **both ways**: every line and press of the answer is on the page, and every press of the page is in the answer, with the same fields. A group of boxes that posts one name once per box is one input of its own kind, `checks`, with its choices. Two kinds of line are a program's own and not on the page: an input's **tip**, the short tooltip a program shows for it, and a press's **confirm**, the yes it asks first. Both are catalog lines. ⚠️ `BD62`
- The API checks its caller **as every route does** ([`BD03`](218-the-board.md)): the Board's own name in the request, and no press sent from another website. A browser says where a press comes from; a program that is no browser, such as the Mac app, sends neither `Origin` nor `Sec-Fetch-Site`, and is served when it uses the Board's own name. A press is taken only as JSON, which a page of another website cannot send without asking first, and the Board never says yes to that. Anything refused gets **"not found"** and changes nothing, and a test keeps a press from another website refused. ✅ `BD63`
- An attachment's route ([`BD73`](218-the-board.md)) answers with the **file's own bytes**. Every other answer that is no page carries **a code and one catalog line**: `missing` with "not found" for a route, a chat or a press that is not there, and `unavailable` with the store's line while the database does not answer, to be tried again. A press the Hub refuses is answered with its page and its line, and the code `stale` for a save over a newer change ([`BD46`](218-the-board.md)) or `invalid` for a value refused. ✅ `BD64`
- The API has a **summary** for a program that looks often: the last check and whether one runs, the warnings as Status words them with their presses, the questions waiting for a yes, and the cut-off turns waiting for their person. The summary, and any read a program marks as a read again, **start nothing**: no check, no backup job, no engine check and no backup tool. Opening Status still starts a check older than its limit (`BD44`). A summary that could not read the database says so, and never says that nothing is wrong. ✅ `BD65`
- The Board has a **Logs** page: the main machine's Hub log and each of its programs' logs, one at a time, their newest 500 lines, read from at most the last 256 KiB of the file. It shows the lines as the log holds them. A log is picked by its name from the page's own list, never by a path. The main machine's card on Settings' Machines tab links to it. ✅ `BD66`
- Beside its worded lines, an API answer carries **the values behind them**, so a program sorts, groups and formats them itself in the household's zone: exact times, amounts as numbers, kinds as fixed names. In the first version:
  - **Chats**: every chat in one list, with its person's id and the household's people in order, its platform (`discord` or `telegram`), whether it is archived, its state as a kind with its line and, while it answers or switches, since when, what it runs on as engine, model, preset and machine, and its cost over the Spend period as an amount, and whether that is at API prices for a plan.
  - **A chat's page**: its state as the Chats list words it; its presses in one list, the state's press first; what needs a person, each named by its thing and its state in a few words; its overview facts, its agent's state among them, its permissions as tool and rule, its tool servers, its person's id; each choice's value and, when it follows the household's, the value it comes to (`BD75`); the setup change asked and not yet applied; each slow answer's message, when it came, how many seconds it took, each of its times, and each line said meanwhile with its time; and each message's attachments and its answer's, each with its id, its file name, its kind (`image`, `voice` or `file`), its size in bytes, its route, and for one that is no picture its kind and size worded ([`BD73`](218-the-board.md)).
  - **Status and the summary**: each warning's title, state and step; each cut-off turn's chat name and state; each question waiting for a yes, the same on Status as in the summary; each machine's facts as numbers (used and total, load, agents, degrees, when it reported, and which it did not report) and whether it is online, offline or late; each provider's use, a plan's windows with the share used, when each resets and whose login it is, and a line for a login whose windows have not been read, and a key's spend over the Spend period, marked bad when a login of it is broken or the key is out of credit; the period's cost totals; the gap count as a number; and each history line's event (`raised`, `seen` or `cleared`) with the warning's title and state.
  - **Background tasks**: each worker and council once, running or finished, as values: its kind, task, chat, setup, machine, state as a fixed name with its line, when it started and ended, its cost as an amount and its tokens; and on a worker's own page every command with its input, its result and why it has none, and what its engine reported, each redacted as the page redacts it ([`X27`](000-everywhere.md)).
  - **Household settings**, in two parts, the chats' (`/settings/chats`) and the rest (`/settings/household`), each read and saved apart: each setting in the page's groups, with its key, its value and its default as the settings file holds them, its help, whether it is advanced (`BD74`), a timer or limit the Hub settles well by itself, or one whose help belongs under its name ([`MA24`](223-mac-app.md)), whether the Board holds only a copy (`BD47`), the usual values of an amount and what it measures, when its row applies, and why its pick cannot work now with the form that puts it right (`BD43`); the chats' part's household default preset with the press that sets it.
  - **Settings' AI presets tab**: each preset's engine, payer, provider, model, effort and compaction as values, when it was made and by whom, whom it is the default and the fallback for by the person's id, how many chats run on it, whether it is the household's, what keeps it from running, the efforts each of its models takes, and the preset a press landed on, under its new ID when a save gave it one (`EN04`); and each of the four engine and payment combinations with the form its add page shows.
  - **Settings' Machines tab**: each machine with its role (`main` or `added`), version, when it was last seen, its update's state, its working chats' numbers as a form, the number recommended and the answers held for memory this week; each join request with when it asked; and the version every machine can update to.
  - **Backup**: the destination and the switch to a new one; each machine's archive with its last good copy as an exact time, the kind of that copy and how many copies of it are kept; each failed action with its Retry; what each machine copies and the settings, each as a form a program applies as it changes; the copies a file is restored from, each with its machine, archive, kind and time, and a picked copy's files; the restores asked in the last day with their outcome; and the recovery file a press shows, once.
  - **Logs**: the logs it offers by name, the one shown, its lines, and when it was read.

  A press that asks first, such as a change of setup to another engine or Restart while an answer runs, carries its confirm. ✅ `BD69`
- The API says **what it is** at `/api/v1/meta`: its version, the Hub's version, the main machine, the household's time zone, the Board's pages with their names as the Board's menu lists them, and which of them the API has. A program that finds no `/api/v1/meta` knows the Board is older than the API. ✅ `BD67`
- Settings save **one tab at a time**, as the Board's form does: a save names its tab and the settings version it was read with, and a save over a newer change is refused whole ([`BD46`](218-the-board.md)). A program saves **one group** of a tab at a time: the save also names the group, and a switch of that group it does not send is off, as the page's form sends it. It is answered with the tab and its line, a refused value named by the input it was typed in. Since every tab shares one settings version, a program reads its other tabs again after a save. ✅ `BD68`

## What does Settings show?

- An **Add person** page asks for the person's **one chat app**, **Discord or Telegram**, then its account ID in a field of its own, and for Discord the server ID in another, each saying how to find it. It then sets up their **General** and their **vault** ([`IH26`](200-install-hub.md)). A **vault** field takes the folder of a vault the person already has on the main machine, used where it is; left empty, the person gets a new vault ([`IH26`](200-install-hub.md)). A Discord server another person has is refused. When the server already has a channel named general, Add stops and offers two choices: **use** it as the person's General, or **rename** it general-old and make a new General ([`IH26`](200-install-hub.md)). The person can write to the bot as soon as the step ends. ✅ `BD49`
- Add a person also has a **name** field, the name to use for the person. Left empty, it is the name their chat app shows, as at the install ([`IH26`](200-install-hub.md)); a name that is not one, as for Rename (`BD60`), is refused before anything is made. When Add stops part way and the app's name is known, the form comes back with its name field filled with that name, or with the name typed. ✅ `BD49`
- Wherever the Board shows the Discord bot or a person's Discord account, it shows the person's server name in a small line. Add a person accepts the Discord account and its server, and shows the bot's invite link when it has not joined yet ([`IH26`](200-install-hub.md)). ✅ `BD49`
- An **Update all machines** button updates the Hub on every machine to the **new version** the daily check found, which the Board shows beside it ([`IH35`](200-install-hub.md)). New releases install only after the press; joining installs the household's version as part of the approved join ([`IH36`](200-install-hub.md)). Each machine shows its **progress**, then the **new version** or why it failed, with **Retry** ([`IH29`](200-install-hub.md)). ✅ `BD50`
- Each person's page in Settings has their **name** with a **Rename** button. Rename changes the name everywhere the Hub wrote it, in one press: the people list the Board and the lines read, the list of people in the shared notes' rules ([`SZ04`](221-shared-zone.md)), the person's card in the shared notes and their vault's person, the card keeping its file and the old name joining its other names ([`SU15`](100-set-up-a-vault.md)), and their Telegram General while it still has the name the Hub gave it ([`CH58`](204-chats.md)). A chat renamed by hand keeps its name. A Discord General keeps the name its channel gives it ([`CH52`](204-chats.md)), General, and the lists that show it with its person show the new name. The person's id, folder, vault, accounts and chats stay the same, and lines already said and messages already sent keep the name they had. The rename of the vault runs as a job of the person's General, as other work on a vault outside a turn does ([`CH17`](204-chats.md)). The line after it names what changed. A part that could not be changed is named with why and what to do: pressing Rename again finishes the vault and the list of people; a card imprnt Core left with the old name is renamed by hand. A name that is empty, more than one line, longer than 100 characters or starting with a dash is refused, and nothing changes. ✅ `BD60`
- Each **added machine** has a **Remove machine** button ([`IH30`](200-install-hub.md)). An added machine that has not been seen for a while shows **Remove lost machine** ([`IH33`](200-install-hub.md)). The main machine has none. ✅ `BD51`

- Settings' **Household settings** holds every setting a person changes on the Board on one page, by subject, a section each, the chats' sections first. It opens with the household's defaults of what a chat's own settings set, each section saying that a chat can set its own, under the names a chat's Settings gives them: **Default preset** (the household default preset, which the chats that follow it run ([`EN37`](207-engines-and-presets.md)), saved as on AI presets, other chats keeping their own), **Between messages**, **Notes and harvest** (Harvest, [`HV42`](104-harvest.md), and its times) and **Progress in chat**. A section holds first what a household member changes, then its **advanced** settings: tuning a household never needs to touch but may, such as waits, retries, timeouts, intervals, limits, memory, ports and the log level. Advanced settings show only while **Show advanced settings** is ticked, a plain box at the top of the page, which this browser keeps and which starts unticked; a section of advanced settings alone shows only then. A refused or kept value of an advanced setting ticks it. The addresses of the Chats and Advanced tabs Settings had before open it. ✅ `BD74`

## What works without the chat's agent?

These buttons need **no answer from the chat's agent**. They work while the chat's machine sleeps, while its plan has run out, and while its agent is busy.

- A worker on the **Background tasks** page has a **Stop** button. The worker stops as if its chat stopped it, what it already did stays, and the chat gets one line: [`WK33`](209-workers.md). An unsuccessful Stop says that Stop was not sent; it makes no claim that other work has ended. ✅ `BD52`
- A council on the **Background tasks** page has a **Stop** button. The council stops as if the person said stop, the answers stay, and the chat gets one line: [`CO38`](210-councils.md). ✅ `BD53`
- A chat's page **picks its preset**, the only agent choice a chat has ([`EN03`](207-engines-and-presets.md)): no model, effort or compaction of its own. The change applies from the chat's next reply, as a change asked in the chat does ([`EN15`](207-engines-and-presets.md)), so a chat whose plan ran out can move to another provider ([`LG`](208-logins-and-usage.md)). A change of **engine** runs the same handover steps as a compact ([`CH46`](204-chats.md)). ✅ `BD54`
- A chat's page has a **Rename** press beside a field holding the chat's name. It renames the chat by the rules of a rename in words, through the same steps ([`CH63`](204-chats.md)): at once and with no question; an archived chat stays archived; a name another chat uses gets the next free number. The main machine carries it out, as it carries out Reopen. The press shows only where a rename can apply: a Discord chat or a Telegram topic, open or archived, that is no General and whose channel or topic was not deleted. A General, a Telegram chat that is no topic and a chat whose channel or topic is deleted get no Rename. A name of only emoji or nothing, or one shaped like an agent number, is refused on the page in the words of `CH63`, and nothing changes. A rename taken answers that it was asked, and the chat itself then says the name it got, or Discord's refusal, once ([`CH63`](204-chats.md)). The Mac app has it in the chat's Overview ([`MA24`](223-mac-app.md)). ✅ `BD72`
- A moving chat's page shows the **move** with a **Cancel** button, for as long as the move can still be cancelled ([`MV32`](220-move-a-chat.md) [`MV34`](220-move-a-chat.md)). A cancel there is the same as a cancel asked in words. ⚠️ `BD55`
- A chat's page has **Stop** and **Restart**, for emergencies. **Stop** stops the chat's running turn, as the status card's Stop does ([`PC30`](202-progress.md)). **Restart** restarts the chat's engine, as a stall restart does ([`SR05`](215-self-repair.md)). Either way the cut-off turn **never carries on by itself** ([`CT06`](206-cut-off-turn.md)). On **Chats**, a chat whose turn runs has the same **Stop** in its row. ✅ `BD59`

## What else is on these pages?

Each topic below has its own page, which owns its rules and its warning lines.

- Providers on Status and each provider's own page, quota and spend: [`LG`](208-logins-and-usage.md).
- A stopped or cut-off chat's warning: [`CT`](206-cut-off-turn.md). A message held for another chat: [`AM`](211-agent-messages.md).
- A machine's chat limit, kept-running chats and their warnings: [`SL`](205-slots.md).
- Status in chat (the card while a chat works): [`PC`](202-progress.md). Voice: [`VN`](203-voice-photos.md).
- A person's default setup and councils: [`EN`](207-engines-and-presets.md), [`CO`](210-councils.md). Archive, delete and reopen: [`CH`](204-chats.md).
- The Background tasks, Watchers, Backup and Dashboards pages: [`WK`](209-workers.md), [`WA`](216-watchers.md), [`BK`](214-backup.md), [`GF`](217-grafana.md).
- A repair that worked writes to the history list: [`SR14`](215-self-repair.md).
- The gap count: [`X03`](000-everywhere.md). The Hub's permissions, the log level and quiet hours on Settings: [`X08`](000-everywhere.md) [`X29`](000-everywhere.md) [`X26`](000-everywhere.md).
- A pending machine join has **Yes** and **Remove pending join**. Removing it or reaching its key's lifetime (15 minutes by default) frees the name; an old card cannot act on a replacement request, even when the installer reuses its key. ✅ [`IH22`](200-install-hub.md)
- A machine's join request and its name: [`IH22`](200-install-hub.md) [`IH14`](200-install-hub.md).

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Top of Status | Checked {time} · button **Check again** | `BD16` |
| Check again pressed | Checking. This takes about 30 seconds. | `BD17` |
| While the check runs | Checking now | `BD17` |
| The check did not end | Check did not finish. Try again. | `BD17` |
| Every page | Times in {zone} | `BD10` |
| A lost message | button **Seen** | `BD23` |
| A value nothing records | not recorded | `BD35` |
| A warning's name | {title}: {state}, for example "Chats on mac: set to 4, 2 fit" | `BD21` |
| A chat's state | Cut off · Not responding · Channel deleted · Held until {time} · Held · Answering · Switching · Being reopened · Being reconnected · Paused · Being made · Being archived · Being deleted · Open · Archived | `BD70` |
| Search messages | Search messages · Words to find · button **Search** · No message holds {query}. · Showing the {n} newest matches. Add more words to narrow your search. | `BD71` |
| A slow answer took | {n} s · {n} min | `BD41` |
| Restart while an answer runs, asked first in the app | Restart now? Any reply in progress will stop. | `BD59` |
| A setup change to another engine, asked first in the app | Switch engine? Current history will be saved with a handover note. | `BD54` |
| An added machine's warning | Last checked on {machine} at {time} | `BD45` |
| A page opened before a change | Not saved: someone else changed these settings while this page was open | `BD46` |
| A page opened before a change ✅ | button **Show current values** | `BD56` |
| Show current values pressed ✅ | Someone else updated these settings. Your changes are shown beside each field so you can copy them and save again | `BD56` |
| A Board with a copy only | Not saved: change settings on the main machine's Board | `BD47` |
| A person added ✅ | Added {person}. General chat: {chat}. Vault: {path} | `BD49` |
| A named vault refused ✅ | {path} was not used as the person's vault: {reason}. Nothing was added. | `BD49` [`IH26`](200-install-hub.md) |
| A person renamed ✅ | {Old} is now called {new}. Changed: {what changed}. | `BD60` |
| A rename not finished ✅ | {Old} is now called {new}. Changed: {what changed}. Not changed yet: {part} ({why}; {what to do}). | `BD60` |
| A rename refused ✅ | Not renamed: {why} | `BD60` |
| A new version ✅ | Version {version} available. Button **Update** | `BD50` [`IH35`](200-install-hub.md) |
| An update runs ✅ | {Machine}: updating, {step} | `BD50` |
| An update landed ✅ | {Machine}: updated to {version} | `BD50` |
| An update failed ✅ | {Machine} not updated: {cause}. It keeps {version}. Button **Try again** | `BD50` |
| A retire refused ✅ | Not retired: {Machine} still has {what is left}, for example "1 vault copy not synced" | `BD51` |
| A machine retired ✅ | {Machine} is retired. The Hub no longer expects it. | `BD51` |
| A worker ✅ | button **Stop** | `BD52` |
| A council ✅ | button **Stop** | `BD53` |
| A setup changed on the Board ✅ | Setup of {chat} changed: {parts}. It applies from the chat's next reply. | `BD54` [`EN15`](207-engines-and-presets.md) |
| A chat's page, where a rename can apply ✅ | Name · button **Rename** | `BD72` |
| Rename pressed ✅ | Requested. {chat} is working on it and will post an update in chat. | `BD72` |
| Rename refused ✅ | the refusal lines of [`CH63`](204-chats.md), such as "Chat names must include a letter or number, so {chat} was not renamed." | `BD72` [`CH63`](204-chats.md) |
| A move ⚠️ | button **Cancel**, while the move can be cancelled | `BD55` |
| A move cancelled on the Board ⚠️ | the line of a cancelled move ([`MV32`](220-move-a-chat.md)) | `BD55` |
| An attachment that is no picture ✅ | its file name · {kind} · {size}: Picture · Voice note · File; {n} bytes · {n} KB · {n} MB · {n} GB | `BD73` |
| Older reaches the end of the database | Older activity was archived to backups on {date}. | `BD57` |
| A chat's cost ✅ | the "Board, a chat's cost" line of [`LG17`](208-logins-and-usage.md) | `BD58` |
| A chat's page ✅ | buttons **Stop** **Restart** | `BD59` |
| The Logs page, and the link on the main machine's card | Logs · Newest {n} lines of {log} at {time}. | `BD66` |
| An empty log | This log has no lines yet. | `BD66` |
| An API press that is not JSON, or an unknown API route ✅ | Not found | `BD63` `BD64` |
| An API press larger than the Board takes ✅ | Request too large. The maximum size is 1 MB. | `BD64` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Board address ⚠️ | The Tailscale address the Board answers on ([`IH20`](200-install-hub.md)). | main machine's Tailscale address | Hub settings file |
| Board port ✅ | The port the Board answers on; 8443 is reserved for HTTPS tool sign-ins. | 1337 | Hub settings file |
| Additional Board names | More names the Board answers to, such as the machine's short name. | none: only the address works | Hub settings file |
| Time zone | The zone every page shows its times in. One setting for the whole household, see Everywhere. | the main machine's time zone | Board |
| Self-check every | How often the check runs by itself and refreshes the warnings. | 60 minutes | Board |
| Check on opening Status ✅ | How old the last check may be before opening Status starts a new one (`BD44`). | 10 minutes | Board |
| Charts page address | Another Grafana for the Dashboards page, instead of the Hub's own. | automatic: the Hub's own Grafana on the main machine | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Open the Board on your phone: every page and button works, and Check again answers immediately.
- Look at Status: every warning says what is wrong and what to do.
- Add a person on Settings: their first message to the bot gets an answer in their General.
- Rename a Telegram person on Settings: their General, the shared notes' list of people, their card there and their vault's person all carry the new name, and the line names each of them.
- Press **Update all machines**: each machine shows its progress, then a version or a reason with Try again.
- Start a long worker from a chat, put the chat's machine to sleep, and press **Stop** on the worker: the worker stops, and the chat has one line about it when its machine wakes.
- Start a council, use up the chat's plan, and press **Stop** on the council: no seat runs any more, and the answers so far are kept.
- Use up a chat's plan, then pick another preset on its page: the next message gets an answer from the new setup, and the chat's agent was never asked.
- Change a chat's engine on its page: the chat writes a handover that names what the harvest saved, and the next reply comes from a fresh conversation on the new engine.
- Rename a chat on its page to the name another chat uses: its Discord channel takes that name with the next free number, the chat says so once, and a General's page offers no Rename.
- Start a move whose vault sync is on hold, and press **Cancel** on the move: the chat stays on its old machine and answers the messages that waited.
- Open Settings on two phones, save on one, then save on the other: it is refused and offers **Show current values**. Press it: the saved settings show, and the text typed on the second phone is next to them.
- Send a chat a photo and a PDF, and ask it to send a picture back: the chat's page shows both pictures in its history, the answer's under the answer, and the PDF as a row that downloads it.
- Let older history move to the backups, then press **Older** until it ends: the last line names the date history moved to the backups.
- Make 2 Discord people's Generals on one machine: the Chats table shows General for each, with its person beside it, and no machine is added to the name.
- Write in a chat on a plan: its page and Status show its cost this week, marked at API prices.
- Read Status, Chats and a chat's page of a seeded Board through the API and as HTML: the lines and presses match both ways.
- Send a press to the API from a page of another website: it gets not found, and nothing changes.
- Poll the summary every 10 seconds for two hours: no check runs but the hourly one.
- Ask a chat to run a command that sleeps for an hour, and press **Stop** on its page: the turn ends, and the chat asks before anything runs again. Press **Restart**: the chat's engine starts again, and the next message gets an answer.

<details><summary>Retired rules</summary>

- A password to open the Board → nobody signs in on the private network (4 Oct)
- "lair" alone in the header → "imprnt lair" (5 Oct)
- "imprnt lair" → "imprnt Hub", `BD07` (5 Nov)
- 1 address of the private network → only the Tailscale address and the machine itself, `BD01` [`IH20`](200-install-hub.md) (5 Nov)
- "Needs attention", "Working now", "Quiet" and "Also noted" on Status → warnings only (5 Oct)
- Machines gone from Status → a Machines section with health (6 Oct)
- "Household default" → "Settings (global default)" (5 Oct)
- "Connections" → "Providers" (6 Oct)
- Snoozing a warning → dropped (7 Oct)
- The history list as [`SR15`](215-self-repair.md) → this page, `BD25` (15 Oct)
- 2 chats with the same name each show their machine → names are unique, so each chat shows its own name, `BD33` [`CH54`](204-chats.md) (7 Nov)
- Each person's approving reaction for Telegram, set on their card → removed: every question has the same Approve and Withdraw buttons, [`AP01`](212-approve.md) (8 Nov)
- Only a lost message's warning goes on Seen → a gone machine's warning too, `BD23` [`SE20`](219-secrets.md) (29 Nov)
- How the Board looks: the header art, Back and swipe back, toasts, a press redrawing only its part, Older loading in place, old addresses sending on, Status's empty lines and card layout, no number-setting button, the Chats columns, filters and sorting, the provider link, tooltips, pills, the Pause button, the size of the Hub's own lines and the name "Settings (global default)" → left to the design, not rules, `BD05` `BD07` `BD09` `BD11` `BD12` `BD13` `BD19` `BD20` `BD22` `BD27` `BD28` `BD30` `BD34` `BD39` `BD42` `BD48` (29 Nov)
- Add a person asks for a Discord account, a Telegram account or both → one chat app account, `BD49` [`IH26`](200-install-hub.md) (3 Dec)
- The Board and the chats the only controls, the browser the only way to see a page → the Mac app too, through the Board's API, `BD61` [`X16`](000-everywhere.md) (19 Dec)
- A chat renamed only in words or in Discord → also with **Rename** on its page, `BD72` [`CH63`](204-chats.md) (22 Dec)
- A chat's page changes its preset, model, effort and compaction → its preset only, `BD54` [`EN03`](207-engines-and-presets.md) (22 Dec)
- Settings' Chats, Household and Advanced tabs → one page, Household settings, each section's tuning behind Show advanced settings, the page opening with the household defaults of a chat's own settings under the same names, `BD74` (23 Dec)
- A chat's choice that follows the household → its value in grey, no "Household default (...)" words, and a chat's preset follows the default too, `BD75` [`EN37`](207-engines-and-presets.md) (22 Dec)

</details>
