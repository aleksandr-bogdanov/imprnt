# Self-repair

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- Each machine's Hub **repairs its own problems in code**: it starts a stopped program, restarts a chat whose **model went silent**, fetches a voice note again. A message that only waits its turn **never restarts** a chat, and a running command has its **own, longer limit**. `SR01` `SR04` `SR05` [`VN01`](203-voice-photos.md)
- Self-repair **never replaces** a vault, zone or database copy that exists. A broken copy that **diverged** is **merged both ways**, as one commit with Undo. `SR08` `SR35`
- A **chat connection** that is down or silent is **repaired within 5 minutes**, not at the next hourly check. `SR34`
- Each kind of repair is a **permission** the household switches on or off on the Board. **When** one is off, the Hub leaves the problem and warns instead. [`X08`](000-everywhere.md)
- A repair that works writes **one line to the Board's history**, with no warning. The same repair on the same part **more than 5 times a day** gives **one warning**. `SR14` [`BD25`](218-the-board.md)
- After the last failed try, **one plain warning** says what the Hub tried and the last cause. `SR11`
- What code cannot repair **for certain** offers a **"Fix with agent"** button. In **one person's own notes**, only **that person's yes** starts it. `SR20` `SR21`

Words on this page:
- **Part**: a program the Hub keeps running, such as a chat connection, a runner, the sync or the transcriber.
- **Check**: the Hub's own test of every part, machine and vault. It finds the problems this page repairs.
- **Board's history**: the list of repairs, announcements and warnings on the Board's Status page ([`BD25`](218-the-board.md)).
- **Permission**: one row of the list of things the Hub may do by itself ([`X08`](000-everywhere.md)).

```mermaid
flowchart TD
  SR34["`A **chat connection** is down or silent for **5 minutes**`"] --> X08
  SR03["`The **check** finds a problem, every **60 minutes**`"] --> SR16{"`Does it need a **person**, such as a login or a full disk?`"}
  SR16 -- yes --> SR16b["`**Warning** in plain words that says what to do. Only a gap line names a command to run by hand`"]
  SR16 -- no --> SR20{"`Can code repair it **for certain**?`"}
  SR20 -- no --> SR20b["`Warning with a **Fix with agent** button`"] --> SR21q{"`Is the problem in **one person's own notes**?`"}
  SR21q -- yes --> SR21p["`The question goes to **that person's General**. Only **their yes** counts`"] --> SR21
  SR21q -- no --> SR21["`The agent proposes a fix and **changes nothing** before a **yes on a button**`"]
  SR20 -- yes --> X08{"`Is the hub's **permission** for this repair on?`"}
  X08 -- no --> X08b["`The hub **leaves the problem** and warns instead`"]
  X08 -- yes --> SR02["`The hub **tries the repair**`"]
  SR02 --> SR14{"`Is the problem **gone**?`"}
  SR14 -- yes --> SR14q{"`Did the **same repair** on this part work **more than 5 times today**?`"}
  SR14q -- no --> BD25["`**1 line** in the Board's history, no warning`"]
  SR14q -- yes --> SR14w["`**1 warning**: how many times today`"]
  SR14 -- no --> SR30{"`Was it the **last of the 3 tries**?`"}
  SR30 -- "no, it waits 5 or 30 minutes" --> SR02
  SR30 -- yes --> SR11["`**1 warning**: the problem, the tries, the last cause`"]
  SR11 -- "at each check run" --> SR02
```


> [!warning] Not true yet
> - `SR03` `SR04` `SR07` `SR13` `SR16` `SR20` `SR25` `SR27`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - `SR05` a part with no sign of life restarted after the stall time has tagged tests, but is not yet verified in full; a chat's two clocks, the stall time and the command limit, are done.
> - `SR08` a wrong Grafana part repaired by its install step has tagged tests, but is not yet verified in full; a missing vault copy, zone copy or database made by its install step, never replacing one that is there, is done.

## Where does it live?

- **Each machine's Hub** finds its own problems, runs the repairs and counts the tries. No agent and no chat runs a repair.
- **imprnt Core**'s Vault Check finds vault problems and changes no note ([`VC03`](103-vault-check.md)). Fixes are Vault Maintenance's ([`VU`](109-vault-maintenance.md)).
- **The Board** shows the warnings, the history list, the permissions and the **Fix with agent** button.

## When does it repair?

- **When** the check finds a problem with a repair, that machine's Hub repairs it **within 1 Hub tick** ([`PC`](202-progress.md)). ✅ `SR01`
- A repair uses **code and the machine's own programs**: no model, except the merge agent ([`SY24`](213-vault-sync.md)) for a diverged copy (`SR35`), no paid key, no extra server. A **Raspberry Pi** is enough. ✅ `SR02`
- Each machine's Hub runs its own check **every 60 minutes**, the Board's "Check every" ([`BD18`](218-the-board.md)). ⚠️ `SR03`
- The Hub tries **3 times**: immediately, after **5 minutes**, after **30 minutes**. ✅ `SR30`
- **If** a chat connection is **down or silent**, with no sign of life from its platform for the **connection wait** (5 minutes by default), the Hub notices it then and **repairs it**, without waiting for the hourly check (`SR03`). Permission: its own programs. ✅ `SR34`

## What does it repair by itself?

Each repair names its permission in the list of [`X08`](000-everywhere.md).

- **If** a part is in the wrong state or left over, the Hub **starts, stops or removes** it. Its check includes **registration for unattended boot**, even for a part that is running: a missing, disabled or outdated registration is repaired as well, including one whose Bun command has disappeared while repair is running; repair looks for its replacement on the machine’s PATH ([`IH04`](200-install-hub.md)). A loaded Linux service remains this home’s to stop or remove when its definition has disappeared but the manager still names its exact, link-free path in this home. Permission: its own programs. ⚠️ `SR04`
- **If** a program with the Hub's name runs that nothing in the setup wants, the Hub **stops it and keeps its file**. Permission: its own programs. ✅ `SR32`
- **If** a part has **stopped making progress**, with no output and no other sign of life for the **stall time** (30 minutes by default), the Hub **restarts it**. A message that waits behind a running turn is **never a reason** for a restart, however long it waits ([`MS08`](201-message.md) [`MS13`](201-message.md)). A turn it cut off follows [`CT03`](206-cut-off-turn.md): the message is never sent again. Permission: stuck work. ⚠️ `SR05`
- **Two clocks for a chat.** A **silent model**, with no text and no tool running, is a hang, and the stall time restarts it. A **running tool command** is no hang: it has its own longer limit, the **command limit** (2 hours by default), and only past it does the Hub restart the chat. While a command runs, the status card says **what runs and for how long** ([`PC04`](202-progress.md)). **Waiting for a person's press** on a question an agent asked ([`AP21`](212-approve.md)) is **never a stall**: it counts like a running tool, and the question waits as [`AP05`](212-approve.md) says. ✅ `SR05`
- **If** a voice note or file has not reached the Hub, the Hub fetches it again: [`VN01`](203-voice-photos.md) [`VN16`](203-voice-photos.md). Permission: voice notes.
- **If** a ⏳ an older Hub posted stays in a chat after the answer, the Hub **removes** it. Permission: its own messages. ⚠️ `SR07`
- **If** a Grafana part is wrong, the Hub **runs its install step**. Permission: install steps. ⚠️ `SR08`
- **If** a vault copy, zone copy or database is **missing**, the Hub runs its install step, which **only creates** what is missing. It **never replaces** a copy that exists, however wrong it looks. A vault a person named ([`IH26`](200-install-hub.md)) is never made again, on any machine: a vault made at its place would not be theirs, so its repair fails and stays a warning until the folder is back. Permission: install steps. ✅ `SR08`
- **If** a vault or zone copy is broken and has **diverged** from the others, the Hub **repairs it both ways**. It first **snapshots the copy**, so it can be put back. It **ends any unfinished git operation** without throwing anything away: no reset, delete or overwrite ([`SY04`](213-vault-sync.md)). It **merges the other side** as the sync does, and sends a clash on the same lines to the **merge agent** ([`SY24`](213-vault-sync.md)), with code checking that **no number, ID or table row is lost**. It commits the merge as **one commit with a line and Undo**. **If** any step fails, the copy stays as it is and the warning stays (`SR20` [`SY12`](213-vault-sync.md)). Permission: vault sync. ✅ `SR35`
- **If** a backup run fails, it is tried again as [`BK25`](214-backup.md) says. Permission: backups.
- **If** Vault Check reports Core's part of the Vault Rules as missing, old or edited, the Hub starts Core's repair of that part, which restores it as one commit with a line and Undo ([`RL12`](107-rules.md)). Every other vault problem waits for Vault Maintenance ([`VU`](109-vault-maintenance.md)). ✅ `SR10`
- The other permissions: [`X08`](000-everywhere.md). The Hub never restarts a machine's network: that needs admin rights it does not have.

## What if a repair fails?

- **When** the last try fails, the Board shows **one warning**: the problem, the tries, the last cause. Its fold lists each try with its time, and the next try. A service-manager failure keeps its reported cause, or its exit code when it gives no words; a generic failure alone neither asks for administrator access nor counts as a Board gap. sudo refusing the Mac service helper is not generic: it is a gap asking for the services install with an administrator ([`IH04`](200-install-hub.md)). ✅ `SR11`
- After the warning, the Hub tries **once per check run**. ✅ `SR12`
- **If** a part stops after each start, the warning **quotes its last error** from that part’s log. On macOS, the program opens this log as the Hub account; launchd opens no log path. Early database startup errors reach the same log. ⚠️ `SR13`
- **If** a try works, the Board's **history list gets one line**, with no warning. **When** the same repair on the same part works **more times in one day** than the **Warn when a repair repeats** setting (5 by default), the Board shows **one warning** that says how many times today. The warning goes the first day the same repair runs fewer times than the setting ([`X06`](000-everywhere.md)). ✅ `SR14`

## What needs a person?

- **If** only a person can fix a problem, the warning says what to do there: press **Sign in** for a missing or expired engine login, **unlock that Mac** for a locked keychain, the program that needs the **admin password**, with the command to run by hand (only after sudo’s non-interactive attempt says a password is required), the **install run again at that machine's terminal** when its macOS service helper cannot be set up without one, or the **free space and the limit** of a full disk. That limit is the **Warn below free space of** setting, compared with the disk's real free space. When vault copies on their way to other machines are waiting on the disk, the warning names their size and says the Hub removes them itself, within about **Longest run on one copy**, so the person knows how much space comes back ([`BD03`](218-the-board.md)). The Hub deletes nothing. A problem a person cannot fix from the Board or a chat is a gap ([`X03`](000-everywhere.md) [`X16`](000-everywhere.md)). ⚠️ `SR16`

## What if code is not certain?

- **If** code cannot repair a problem for certain, the warning **stays loud**. Examples: a broken vault file, a failed merge. ⚠️ `SR20`
- That warning offers **"Fix with agent"**: a turn on the household's own engine. It changes nothing before a **yes on its button** ([`X10`](000-everywhere.md)), small fixes included. Its plan covers **every finding** of the warning. A press while a plan still waits for its yes makes a **new plan** in its place, and a press while an agent works on it says so. No plan, the end of a repair and what is left are **said in that chat**. ✅ `SR21`
- **When** the problem is inside **one person's own notes**, the question goes to **that person's General**, and **only their yes** starts the fix ([`X36`](000-everywhere.md)). A problem in the **shared zone** or the **Hub's own parts** stays open to anyone. ✅ `SR21`

## What happens after a restore?

- Each machine connects to the database with **its own login** and a password it makes and **never sends**. ✅ `SR24`
- The database keeps only **each password's hash**, and its dump carries them. After a restore, every machine **connects unchanged**. ⚠️ `SR25`
- **If** a machine is lost, **only its login** is removed. ✅ `SR26`
- **When** a machine is restored from the backups, the restore **makes that machine's database login again**: the machine makes a new password and keeps it, and the database gets its hash. Passwords stay out of the backups by default ([`BK24`](214-backup.md)), so nobody copies one, and the restored machine's chats connect. ✅ `SR33`
- **When** Grafana answers after a restore, the Hub **imports the saved dashboards**. ⚠️ `SR27`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)). CLI lines are English.

| When | The line | ID |
|---|---|---|
| A repair worked, history ✅ | {time}: {problem}, repaired by choosing to {repair}. | `SR14` |
| Last try failed ✅ | {Problem}. The Hub tried to {repair} {n} times. Last error: {cause}. | `SR11` |
| Record ✅ | Tried to {repair} at {times}. Next retry: {time}. | `SR11` |
| A part stops after each start ✅ | {Part} stops right after starting. Last error: {line}. | `SR13` |
| A permission is off ✅ | {Problem}. The Hub is not allowed to {repair} on its own, so it left it. To let the Hub do it, turn on {setting} in Settings > Household settings. | [`X08`](000-everywhere.md) |
| Engine login ✅ | The {engine} login on {machine} has expired. Press **Sign in**. | `SR16` |
| Mac keychain ✅ | The keychain on {machine} is locked. Unlock that Mac. | `SR16` |
| Admin install ✅ | {Machine} needs {program}, which requires an administrator password. Run {command} in Terminal on this machine, then try again. | `SR16` |
| Code not certain ✅ | {Problem}. Button: **Fix with agent** | `SR20` |
| Chat, after that press ✅ | {Problem}. Here is what I suggest: {plan} Nothing changes until you press Yes. Button: **Yes** | `SR21` |
| Chat, no plan ✅ | No agent could work out a repair plan. Nothing has been changed: {problem}. | `SR21` |
| Chat, repaired ✅ | The repair is finished. {report} | `SR21` |
| Chat, broke off ✅ | The repair stopped before it finished. Press Fix with agent to try again. | `SR21` |
| Repaired too often ✅ | {Part} on {machine} needed the same repair {n} times today: {repair}. | `SR14` |
| Repaired too often, gone, history ✅ | {time}: {part} on {machine} needed to {repair} fewer than {limit} times yesterday. | `SR14` |
| A diverged copy merged ✅ | {Vault} on {machine} was repaired: its changes and the other copies' changes are merged. Button **Undo** | `SR35` |
| CLI, restore end ✅ | Restore done. Every machine connects as before. | `SR25` |
| CLI, a restored machine ✅ | Restore done. {machine} has a new database login and connects. | `SR33` |
| A chat connection repaired, history ✅ | {time}: the {platform} connection on {machine} did not respond for {minutes} minutes and was restarted. | `SR34` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Attempts before warning ✅ | How many times the Hub tries a repair before it warns (`SR30`). | 3 | Board |
| Wait between attempts ✅ | The wait before the second try, and before the third and any later one, each set by itself (`SR30`). | 5 minutes, 30 minutes | Board |
| A reply hangs after ✅ | How long a part, or a chat's silent model, may show no sign of life before the Hub restarts it (`SR05`). | 30 minutes | Board |
| Longest single command ✅ | How long one tool command of a chat may run before the Hub restarts the chat (`SR05`). | 2 hours | Board |
| Warn when a repair repeats ✅ | How many times one repair on one part may work in a day before the Board warns (`SR14`). | 5 | Board |
| Reconnect after silence of ✅ | How long a chat connection may be down or silent before the Hub repairs it (`SR34`). | 5 minutes | Board |

## Acceptance tests

The build turns each of these into an automated test.

- **Stop a chat connection** on any machine. Within 1 minute it runs again, and the history list shows one line.
- **Switch off** the permission for its own programs, then stop a chat connection: it stays stopped, and the Board warns.
- **Restore the main machine.** Every added machine's chats answer, and nobody copies a file.
- **Restore an added machine** from the backups onto an empty disk: its chats answer, and nobody copies a password.
- **Send a message** to a chat that works on a long task and keeps calling tools for 2 hours: the message waits, and the Hub never restarts the chat.
- **Block a chat connection's network** without stopping its program. Within 5 minutes the Hub restarts it, and the history list shows one line.
- **Let a chat run one command** that prints nothing for 40 minutes: the Hub does not restart it, and the status card says what runs and for how long. Let a chat's model stay silent with no tool running past the stall time: the Hub restarts it.
- **Give a vault copy a commit the others lack**, and leave a git operation unfinished on it: the Hub keeps the commit, merges the other side, and posts one line with Undo. Nothing of either side is lost.
- **Break a note in one person's own notes**, and let another person press **Fix with agent**: the question goes to the first person's General, and only their **Yes** starts the fix.
- **Make the same repair on one part work 6 times in one day**: the Board shows one warning that says 6 times today.

<details><summary>Retired rules</summary>

- Check shows the fix as a command, and nothing runs it → the Hub runs the repair (11 Oct)
- Warnings only the install can fix stay verbose → the Hub repairs them, 4 stay with a person (11 Oct)
- 4 problems stay with a person → no fixed list, a problem that needs a person elsewhere is a gap, [`X03`](000-everywhere.md) [`X16`](000-everywhere.md) (29 Oct)
- The Hub repairs whatever it can → only the repairs whose permission is on, [`X08`](000-everywhere.md) (29 Oct)
- A person copies the database passwords after a restore → each machine keeps its own (council, 13 Oct)
- A voice note is given up after a set time → fetched until it arrives (13 Oct), open against the give-up window: [`VN16`](203-voice-photos.md)
- One warning per missing right → one set, at onboarding and in health (13 Oct)
- An engine program is installed by hand → offered, installed after a yes (13 Oct)
- A repair that worked writes only a diary line → one line in the Board's history (13 Oct)
- `SR06` a voice note is fetched until it arrives → [`VN01`](203-voice-photos.md) [`VN16`](203-voice-photos.md) (15 Oct)
- `SR15` the history list → [`BD25`](218-the-board.md) (15 Oct)
- `SR22` the bot's rights as one set → [`IH15`](200-install-hub.md) (15 Oct)
- `SR23` a missing engine program offered after a yes → [`IH16`](200-install-hub.md) (15 Oct)
- `SR28` no command, flag, unit or path in a line → [`X03`](000-everywhere.md) (15 Oct)
- `SR05` a late message restarts its part → only a part that stopped making progress, never a message that waits its turn (7 Nov)
- `SR09` a failed backup runs again → [`BK25`](214-backup.md) (29 Nov)
- `SR17` `SR18` `SR19` a locked keychain, an admin install and a full disk, each its own rule → one rule for problems only a person can fix, `SR16` (29 Nov)
- `SR29` the Record shows the tries → the fold of the last warning, `SR11` (29 Nov)
- `SR31` a person's choice is asked with buttons → [`X10`](000-everywhere.md) [`AP`](212-approve.md) (29 Nov)
- `SR05` a chat with no sign of life for the stall time is restarted → only a silent model, with no text and no tool running; a running command has its own longer limit (29 Nov)
- `SR08` a wrong vault, zone or database copy gets its install step again → only what is missing is created, never a copy that exists; a diverged copy is merged both ways, `SR35` (29 Nov)
- `SR14` a repair that works never warns → more than 5 times a day on one part gives one warning, which goes the first day it runs fewer times (29 Nov)
- `SR02` a repair uses no model → except the merge agent for a diverged copy, `SR35` (29 Nov)
- `SR21` anyone's yes starts Fix with an agent → in one person's own notes, only that person's yes, asked in their General, [`X36`](000-everywhere.md) (29 Nov)
- The network restart, a permission off by default → removed, the Hub has no admin rights for it, [`X08`](000-everywhere.md) (3 Dec)

</details>
