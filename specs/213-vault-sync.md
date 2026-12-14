# The vault on every machine

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- **Every person's vault** has a copy on **every machine that runs chats**, the other people's vaults included. `SY01`
- The **sync** runs **as soon as a chat turn changes a vault**, and every other machine follows **within one sync round of the main machine**. A **15-minute** timer catches anything missed. It saves the notes agents wrote, takes the other copies' changes and sends its own. **Sync now** on the Board and the **Sync tool** in a chat start it by hand. `SY03` `SY10` `SY22` `SY23`
- When two copies changed the same lines of one note, **both changes are kept**: **an agent merges them**, with a line and Undo, or the sync stops on that vault and **names the note**. `SY04` `SY12` `SY24`
- A **harvest** writes its own branch of the vault ([`HV33`](104-harvest.md)), so the sync **never waits for it**. `SY05`
- The **shared zone** is kept on every machine **like a vault**. `SY18`
- Every copy syncs **through the main machine**. While it is down, a change waits on its own machine and reaches the others once the main machine is back. `SY25`
- A failed sync is a **warning on the Board**. After **30 minutes** of failures, the person's General gets **one line**. `SY08` `SY15`
- **While** a machine's shared notes **fail to sync**, an answer that opened them **says so**, with the time they last synced. `SY20`

Words on this page:
- **Vault**: a person's notes, as files in a git repository. **imprnt Core** (Core) keeps it.
- **Copy**: one vault's files on one machine. **Run**: one pass of one machine's sync over its copies.
- **Main machine**: the one machine that holds the Hub's database. **Added machines** are the other machines of the household. They reach it over Tailscale, which the Hub needs ([`IH25`](200-install-hub.md)).
- **Shared zone**: the household's shared notes, its own git repository inside every person's vault ([`SZ`](221-shared-zone.md)).
- **Hub**: the program that runs the chats. The **Board** is its web page. **General** is each person's main chat.

```mermaid
flowchart TD
  SY10["`A turn **changed a vault**, a **nudge**, **Sync now**, or **15 minutes** passed`"] --> SY03["`**Saves** new notes, **takes** the other copies' changes, **sends** its own`"]
  SY03 --> SY03q{"`Did the run **work**?`"}
  SY03q -- no --> SY08["`**Warning on the Board** until a run works`"]
  SY03q -- yes --> SY11{"`Did two copies change the **same lines**?`"}
  SY11 -- no --> SY01["`**Every copy** holds the change`"]
  SY11 -- yes --> SY11q{"`Are those lines only in the **index, tag list or review list**?`"}
  SY11q -- yes --> SY11b["`**Both sides' lines** kept`"] --> SY01
  SY11q -- no --> SY24{"`Can an **agent merge** the two versions?`"}
  SY24 -- yes --> SY24b["`Merged, **one line** with **Undo**`"] --> SY01
  SY24 -- no --> SY12["`**Stops** on this vault and **names the note**`"] --> SY08
  SY08 --> SY15{"`Has the copy failed for **30 minutes**?`"}
  SY15 -- yes --> SY15b["`**One line** in the person's General`"]
  SY08 --> SY20q{"`Is the failed copy the **shared zone**?`"}
  SY20q -- yes --> SY20["`Answers that use **shared notes** say they **may be out of date**, and when they last synced`"]
```

> [!warning] Not true yet
> - `SY02` `SY03` `SY08` `SY10`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - `SY08` a run that finds a copy's vault busy skips it and records nothing, so a copy that stays busy syncs nothing and is never warned of.
> - `SY25` have no tagged automated test; their behavior remains unverified.
> - `SY27` how long the reference keeps an older file version is fixed at 90 days; it is not a Board setting yet.
> - Table rows or settings marked for `SY14` `SY15` `SY17` are not yet verified in full.

## Where does it live, and how do I start it?

- **imprnt Core** owns the vault and the harvest's branch. The **Hub** owns the sync: one sync per machine that runs chats.
- **Each machine's service manager** starts its sync on a timer. The Hub also starts it after a turn, on a nudge, and from **Sync now** and the **Sync tool** (`SY22` `SY23`). The Sync tool is the Hub's, never Core's.
- **The main machine** records each run's result, and the **Board** shows the warnings.
- The backup of the shared zone and of each machine's shared changes not sent yet: [`BK37`](214-backup.md).
- Moving a chat to another machine: the page [`MV`](220-move-a-chat.md).

## Where are the copies?

- **Every person's vault** has a copy on **every machine that runs chats**, the other people's vaults included. ✅ `SY01`
- A copy is in the Hub's home, or where a person keeps their own vault on that machine when they named it at the install, at the join or on the Board ([`IH26`](200-install-hub.md) [`IH22`](200-install-hub.md)). The sync treats both alike. ✅ `SY01`
- **Every copy syncs through the main machine**, which holds the reference copy of each vault and of the zone. Added machines never sync with each other directly. **While** the main machine is down, a change made on an added machine **waits there**, and reaches every other copy once the main machine is back, within the sync interval (`SY10`). ⚠️ `SY25`
- **Each machine that runs chats has a sync** that keeps every copy there. No person adds it. ⚠️ `SY02`
- The sync keeps **only vaults** and the shared zone. A vault's binaries in `files/` and the zone's `_files/`, which git leaves out, are kept the same on every machine by git-annex, which the Hub runs on those folders from outside ([`DC09`](106-documents.md) [`SU24`](100-set-up-a-vault.md)). **Nothing else on a machine is synced** ([`X42`](000-everywhere.md)). ✅ `SY21`
  - Every files repository, each copy's and the main machine's reference alike, is a bare git-annex repository in the Hub's home: its line of changes names each file and its SHA-256 key, and its store keeps bytes under their key. No git or git-annex command reads or writes a files folder: the Hub reads the folder and writes each file that arrives. The folder holds only the person's files, each a plain file of its own, so Core, Vault Check, Documents and the backup see them as before. A file that arrives is **read-only**, as Core keeps the files it writes there ([`DC26`](106-documents.md)), and never shares its bytes with a stored version. A file's bytes are what it holds, whatever its text looks like. No program is ever run from anything in the folder, and the Hub refuses a git-annex hook in its own git folder.
  - The main machine keeps a reference of each vault's files and one of the zone's files, in its Hub home, written only by the Hub. The reference keeps every version any copy sent, the current ones for good and the older ones for 90 days (`SY26`), so removing or replacing a file on any copy never loses its last copy then, and the backup keeps the references ([`BK02`](214-backup.md)). Every copy, the main machine's own included, sends to it and takes from it. A copy's store holds bytes only on their way, and drops them once the reference proves it holds them: only the reference keeps history.
  - File names and removals travel as git commits through the Board's smart HTTP endpoint, or by path on the main machine. The bytes travel by their SHA-256 key through the same Board, under each added machine's own key over Tailscale. The Hub sets no file-size limit of its own: the disks and the platform set it. A copy takes the bytes before the names, so a file shows only once its bytes are there, and sends the bytes before the names. The reference takes a line only when it holds the bytes of every file the line names that its own line does not name yet, in each commit the line adds, not only its last. It also refuses a line in which any commit it adds names a file outside the names the sync carries (below). Each machine checks every name it writes the same way and writes only inside the files folder, through no link, so no line ever writes anywhere else. A commit of a try that failed, naming a version written over before it went, is folded into the next one, so no commit names bytes no copy holds.
  - **The names the sync carries:** a file's name is carried only when every part of its path is portable: no control character, no `\`, no `:`, no trailing dot or space, not `.` or `..`, not `.git` in any case or form git or a disk takes for it, not a name Windows reserves (`CON`, `PRN`, `AUX`, `NUL`, `COM1` to `COM9`, `LPT1` to `LPT9`, with or without an extension), at most 255 bytes a part and 1024 bytes a path; and no two names in one folder differ only in case (or in how their letters are composed). A name outside this is refused, by the machine that holds the file and by the main machine's reference alike: the file is reported by name, never removed from its folder and never counted as sent. Of two names that differ only in case, the one the line already holds stays, wherever a folder's change meets the line, and the other is the one refused. A rename that changes only a name's case travels as a rename. A name git itself leaves out of a commit is treated the same way: what was committed is read back and compared with what was meant.
  - When two copies changed one file, both versions stay, each under the file's name with a variant mark before its extension; a name too long to take the mark within the names the sync carries is shortened, keeping the mark and the extension, an extension too long to leave the name room left out with it, and a variant whose folder leaves no room for it goes to the nearest folder above that has room, so no version is left out for the length of its name. A file changed on one copy and removed on another stays, changed. A file on one copy where another made a folder of the same name keeps its version under a variant name. A file a person changes while the sync is about to write a new version over it is kept as a version of its own. Moving a file inside the folder sends no bytes.
  - A removal is a file the folder held at its last synced state on that machine and lacks now. A file the machine cannot read, or one in a folder it cannot read or can list but not look into, is never a removal: the line keeps its last version, and while it stands the copy counts as not fully sent, so the machine cannot be retired. A version the line holds that has not reached the folder yet is never taken back by the older file still there, and a line never writes over or removes a version the reference does not hold: that version stays in the line, beside the new one under a variant name, and is sent. A folder that is not the one the sync last left there, remade, restored or never seen, removes nothing: it takes every file again from the reference, and a file in it that differs keeps both versions. The folder the sync left is known by a stamp the Hub puts on the folder itself together with its inode, and where no stamp can be put, by its device, inode and birth time; a folder whose identity cannot be proven counts as remade.
  - A file is hashed only when it is new or its size, time or inode changed. The main machine proves it holds a key by its stored bytes, hashed again only when they changed since. A copy is synced only when the reference holds its last commit and the bytes of every file in it and of every version stored on that machine; retirement ([`IH30`](200-install-hub.md)) asks for this fresh proof.
  - One file never stops a copy's sync. A file the sync cannot carry is left where it is and named once, in one Board warning for that copy, while the others sync: a name the sync does not carry or one git leaves out of a commit, a link, a file or folder it cannot read, a file it cannot write, a file whose bytes no machine it can reach holds, or an earlier version whose stored bytes went bad, which is set aside. Bytes on their way are kept in the Hub's own folders, never in a files folder. A file's transfer that a round's time limit cuts off keeps the bytes that arrived, on the machine taking them, and the next round carries on from there, never from the start, so a file bigger than one round can carry still arrives; the whole is checked against the file's key before it is taken in, and bytes that are not the key's are dropped and sent again. Such bytes go when their file is no longer wanted: on a machine at its next round, at the main machine once they have not grown for 90 days or the file has arrived whole. Anything else a stopped round left on its way is removed at the start of the next. A file only that machine holds keeps the machine from being retired ([`IH30`](200-install-hub.md)). A file changed while it is being sent is read again and sent as it is now. Refused or interrupted transfers fail the copy with the normal warning and delayed General line (`SY08`, `SY15`, `SY17`). Another machine sending first, a busy main machine, or a file changed meanwhile is tried again within the round (`SY14`).
- **Known limits of the files sync** (built as is, not handled further):
  - A file refused for differing only in case from a name the line holds stays on its machine; on a disk that ignores case (macOS), the line's file of that name does not arrive there either, until one of them is renamed.
  - Where the folder takes no stamp and the disk gives no birth time, every round counts the folder as remade: nothing is lost, but a file removed on that machine comes back instead of the removal travelling.
  - Where a vault is on another disk than the Hub's own folders, as one a person named can be ([`IH26`](200-install-hub.md)), both the Hub's temporary folder and its folder of the person, a file that arrives is reported as not written.
  - The main machine's record of the bytes it proved gains a line each time a stored file is proven again, and is read whole on each check.
  - A file that cannot arrive on a machine (its name clashes in case with one there, or its place cannot be written) has its bytes fetched again, and set aside again, in every round until it can.
  - A line the reference took before it checked names: a name outside those the sync carries is left out of the next commit any machine makes, and stays reported where its file is. Two names in it that differ only in case stay in every commit made on it, so the reference refuses each one and no machine's changes to that vault reach it until one of the two is removed or renamed at the reference.
  - A variant cut to fit within about 25 bytes of the 1024-byte path limit can land on a name Windows reserves, such as `CON.variant-1a2b3c4d`: that version is not written to any folder and stays only in the reference.
  - A file's transfer whose line goes silent without closing holds that file's place at the main machine until the transfer's own time limit, Longest run on one copy: a round in between is refused for that file and tries again at the next, carrying on from the bytes that arrived.
- The main machine's reference of a vault's files, and of the zone's, keeps **the current version of every file for good** and **each older version for 90 days** after it stopped being current, then drops it, **never one a machine still needs**: an older version stays until every added machine has finished a sync of that vault, or of the shared zone, after it stopped being current, so a machine that was away takes the change that replaced or removed it before the reference lets it go, and never brings it back. A machine whose copy has never finished a sync holds every older version back until it does; a retired machine holds nothing back. A version is current while the reference's line names it, under any name; a removed file's last version stops being current when the removal reaches the reference. An older version's age counts on the main machine's own clock, never a commit's time: from the first sync of that reference on the main machine that finds the line no longer naming it, or, for bytes that arrived before any line named them, finds them stored. A version named again is current again, and its age starts anew when it next stops being. A version the line names is never dropped, and bytes a machine sends before their name are dated from their arrival, so they are never old. The backups keep what they took: an older version dropped from the reference stays in every backup made before ([`BK02`](214-backup.md)). ✅ `SY26`
- **Keep older file versions** becomes a Board setting: how long the reference keeps an older version (`SY26`). 🔲 `SY27`
- **If** a vault has no copy on a machine yet, the sync skips it **with no failure**. The install puts it there, and self-repair ([`SR08`](215-self-repair.md)) repairs it. ✅ `SY06`
- **If** the folder at a vault's place holds another repository, the sync **never changes or sends it**. ✅ `SY07`
- The **shared zone** syncs like a vault, in every person's vault. Its syncs on one machine run as **one round**, so a change reaches every copy in 1 round. **When** 2 people change the same lines of a shared note, it is merged or stops as for a note (`SY24`). ✅ `SY18`
- Keeping the vaults the same on every machine is the Hub's **Keeping vaults in sync** permission ([`X08`](000-everywhere.md)). **When** it is off, no sync runs and the Board warns instead. ✅ `SY19`

## What does a run do?

- Each run **saves the notes agents wrote**, takes the other copies' changes, then **sends its own**. Every change to a vault is a commit of its own ([`X31`](000-everywhere.md)), and the Hub commits each turn's changes when the turn ends ([`X32`](000-everywhere.md)), so the sync sends commits that already exist. ⚠️ `SY03`
- **When** a chat turn ends with a commit to a vault, that machine **syncs that vault right away**. **When** a run sent a change, its report to the main machine says so, and the main machine **nudges every other machine** to sync that vault now. ✅ `SY22`
- **Every 15 minutes** each machine also runs, so a lost nudge or a machine that slept still catches up. Nothing depends on the nudge. ⚠️ `SY10`
- **Sync now** on the Board syncs every machine, and the **Sync tool** in a Hub chat syncs the chat's machine, such as when a person says "sync now". The answer says how many changes were sent and taken: a note's commit is a change, and so is a file added, changed, removed or moved, counted once whatever bytes travelled for it. ✅ `SY23`
- **If** another machine sent first, the sync takes that change and sends again, **3 tries** at most. Neither change is lost. ✅ `SY14`
- The sync **never runs a program** that a vault's own git settings name, such as a hook. It refuses, and the warning says why. ✅ `SY16`
- One run keeps one copy **30 minutes at most**. Then it stops its git work there, fails, and the next run continues, a file's transfer from where it stopped (`SY21`). A command's completion or Stop waits for its entire process group and escaped marked children to end before releasing the copy, even when the leader and its pipes have already closed. ✅ `SY17`
- When two copies changed one note, **both changes are kept**: an agent merges them, or the sync stops and names the note. It never resets, cleans or overwrites a copy. ✅ `SY04`
- **If** two copies changed the vault's index, tag list or review list, the sync **keeps both sides' lines**. The next Vault Check rebuilds the index and the tag list, and its own part of the review list ([`VC33`](103-vault-check.md)). ✅ `SY11`
- **If** two copies changed the same lines of one note, the Hub starts **an agent on that machine to merge the two versions**, on the household's default model ([`X13`](000-everywhere.md)), since merging is judging meaning. Code checks that no number, ID or table row is lost, and commits the merge with **one line and Undo** to the vault's person, or to every person for the zone. The sync carries on. ✅ `SY24`
- **If** the agent cannot merge, or code refuses its merge, the sync **stops on that vault**. Both versions stay in the note, and the warning names it. ✅ `SY12`
- **When** a person or an agent merged the two versions, the **next run continues** by itself. Nobody runs a git step. ✅ `SY13`
- The sync **never waits for a harvest**. A harvest writes its own branch, and Core merges it into the vault when the harvest ends ([`HV33`](104-harvest.md)). The next run after that merge sends the harvest's changes. ✅ `SY05`

## What if it fails?

- A failed copy is **a warning on the Board** until a run works. It names the vault and the machine as people call them. ⚠️ `SY08`
- A run that **skips a copy because its vault is busy** records it as a failed run, so a copy that stays busy is warned of like any other failure. 🔲 `SY08`
- **When** a copy has failed for **30 minutes**, the person's General gets **one line** ([`X07`](000-everywhere.md)). A new line comes only after a run worked. ✅ `SY15`
- The reason comes from a fixed list ([`X05`](000-everywhere.md)). See the list below.
- **While** the shared zone's sync is stopped on a machine, an answer whose vault tool calls named a shared note or the shared folder **says the shared notes may be out of date** and when they last synced, in a line after the answer. A search whose hits include shared notes, with no call naming them, gets no such line. ✅ `SY20`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| General, 30 minutes of failures ⚠️ | Syncing {vault} on {machine} has failed for {minutes} minutes: {reason} New notes stay on that machine until it works. | `SY15` |
| Board, a failed copy ⚠️ | {vault} failed to sync on {machine}. Under it: Reason: {reason} The sync tries again by itself, and this warning goes once a sync works. | `SY08` |
| A clash merged ✅ | Merged two versions of {note}, changed on {machine} and {machine}. Button **Undo** | `SY24` |
| Its Undo pressed, while it runs | **Undoing...** by {person}, {time}. ([`AP15`](212-approve.md)) | `SY24` |
| Its Undo done, edited over that line | **Undone** by {person}, {time}. ([`AP15`](212-approve.md)) | `SY24` |
| Its Undo could not revert | **Undo failed:** the change could not be taken back as it is now. Nothing was changed. ([`AP15`](212-approve.md)) | `SY24` |
| Board, two versions of a note the agent could not merge | {Vault}: two versions of {notes} | `SY12` |
| Board, under it | Ask an agent on {machine} to merge the two versions of {notes} in {vault}. The next sync sends it. | `SY13` |
| Board, no sync on a machine ⚠️ | Vaults are not synced on {machine}. Under it: The Keeping vaults in sync setting is off. Turn it on under Settings, Household to sync them. | `SY02` |
| A chat's answer that uses shared notes, while they are out of date ✅ | The shared notes on {machine} last synced {time}, so they may be out of date. | `SY20` |
| Board, no copy yet ✅ | Self-repair's lines for {vault} is missing on {machine}: a history line once repaired, a warning while it is not ([`SR08`](215-self-repair.md) [`SR11`](215-self-repair.md) [`SR14`](215-self-repair.md)) | `SY06` |

<details><summary>The reasons</summary>

the main machine's copy could not be reached. · the changes could not be sent to the main machine. · the notes agents wrote could not be saved. · the main machine's copy holds changes it has not saved yet. It saves them, and this machine sends again. · other machines kept sending changes meanwhile. The next sync sends again. · the folder at this vault's place holds other notes than this vault's, and is left alone. · the vault's own settings hold one the sync does not work with, so it is left alone. · a file this machine keeps out of the vault is where the other machine's change goes, and is left alone. · a change to this copy was left half done. Ask an agent on this machine to finish it. · the folder at this vault's place is not a vault. · this copy is not on the vault's main line of changes. · the sync ran out of time on this copy and was stopped. The next sync carries on. · the vault's files could not be synced. · the sync failed.

</details>

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Sync interval ⚠️ | How often each machine's sync runs (`SY10`). | 15 minutes | Board |
| Sync failure notice ⚠️ | How long a copy fails before the person's General hears of it (`SY15`). | 30 minutes | Board |
| Longest sync per copy ⚠️ | How long one run may work on one copy (`SY17`). | 30 minutes | Board |
| Sync send tries ⚠️ | How many times a run takes the other copy's change and sends again (`SY14`). | 3 | Board |
| Keep older file versions 🔲 | How long the main machine's reference keeps a version of a file after it stopped being current (`SY27`). | 90 days | Board |
| Keeping vaults in sync 🔲 | Whether the Hub keeps the vaults the same on every machine ([`X08`](000-everywhere.md)). | on | setup and Board |

## Acceptance tests

The build turns each of these into an automated test.

- List another folder in the settings file, change it on one machine, and wait for a sync round: the other machine's copy of it is unchanged, and the sync reports no failure.
- Save a binary on an added machine, run its sync, then the main machine's and another machine's: all three hold the bytes as a plain file, read-only on the two it reached, and nothing else appears in `files/`. Repeat from the main machine and for shared files. Change the same file on two machines: both versions stay. Remove a file on one machine while another is away: the removal reaches it, and the main machine's reference still holds the bytes, for 90 days. Send a file bigger than one round can carry over a slow line: each round carries on where the last one stopped, and the file arrives whole. Delete an added machine's vault and let self-repair make it again: every file comes back, and none goes from any other machine.
- **Write a note** from a chat that runs on an added machine. Within a minute the note is in the same vault on the main machine.
- Stop the main machine and write a note on an added machine. Start the main machine again: within 15 minutes every machine has the note.
- Press **Sync now**, or tell a chat "sync now": every machine, or that chat's machine, syncs at once.
- **Change a shared note** on one machine: within a minute every person's vault on every machine has the change.
- Open the **Board's Status page**: no sync warning stands while every machine is on.
- **Change one line** of one note on two machines between two runs: an agent merges them, the line has Undo, and nothing of either version is lost. Make the merge fail: the Board names that note, and both versions are in it.
- **Change one line** of a shared note on two machines, so the sync stops on the zone. Ask a chat on either machine about that note: the answer says the shared notes may be out of date and names the time they last synced.

<details><summary>Retired rules</summary>

- Another person's vault only on its own machine → every vault on every machine (7 Oct)
- A chat moves when its sync fails → find the cause and fix the sync, no move (8 Oct)
- Moves wait on a sync round → moves on hold (11 Oct) → [`MV`](220-move-a-chat.md)
- The sync commits whatever agents wrote → each turn commits its own changes, [`X31`](000-everywhere.md) [`X32`](000-everywhere.md) `SY03` (31 Oct)
- Every 15 minutes only → after every turn that changed a vault, with a nudge to the other machines and the 15 minutes as a fallback, `SY10` `SY22` (29 Nov)
- No chat, command or tool starts a sync → **Sync now** on the Board and a Sync tool in chats, `SY23` (29 Nov)
- A clash stops the vault until a person has an agent merge it → the Hub's agent merges it, `SY12` `SY24` (29 Nov)
- Shared notes older than 1 hour count as out of date → only while their sync fails, `SY20` (29 Nov)
- `SY05` a harvest holds the vault and the sync skips it → the harvest's own branch, [`HV33`](104-harvest.md) (31 Oct)
- `SY09` the General line is 1 line with what is wrong and what happens next → [`X07`](000-everywhere.md), on `SY15` (29 Nov)
- A note written on an added machine reaches another machine within 15 minutes while the main machine is down → every copy syncs through the main machine, and the note waits until it is back, `SY25` (3 Dec)
- A merge line whose Undo was pressed read Approved → Undone, by whom and when, once the merge is undone, `SY24` [`AP15`](212-approve.md) (4 Dec)
- A merge Undo that could not revert said the merge changed since it was asked → Undo failed with why, `SY24` [`AP15`](212-approve.md) (5 Dec)

</details>
