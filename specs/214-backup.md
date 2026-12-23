# Backup

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A **backup** keeps copies of the household's notes and chats at a **destination** the household picks, such as Yandex Disk, so a lost file or a dead machine comes back. `BK18`
- Every night the Hub copies into **2 separate archives**: **notes** (every person's notes, the shared household notes and the Hub's settings) and **chats** (the chat history of every machine that runs chats). A machine that was **asleep or off** copies **as soon as it wakes or starts**. `BK01` `BK02` `BK03` `BK05` `BK38`
- The **daily copy stores only what changed**. Each one still **restores the whole archive alone**, because it points to the unchanged data earlier copies stored. `BK09`
- After each **full copy period** (1 month by default), each machine makes a **full backup**: 1 sealed file per archive that **opens without the backup program** or any other copy. `BK07` `BK10` `BK11`
- The Hub **keeps a set number of copies** and removes older ones, **never by age**. `BK12` `BK13`
- A person **restores one file** from the Backup page, under its **original name** when that file is gone, or **a whole machine** from the 2 archives. `BK15` `BK16`
- Setup ends by **showing the recovery file**, which opens the archives, and asks the person to keep it **outside the machines**, for example in a password manager. `BK39`

Words on this page:
- **Destination**: the storage that holds the archives, outside the household's machines.
- **Archive**: 1 encrypted store at the destination. Every copy of its kind goes into it.
- **Main machine**: the machine that holds the Hub's database. It leads the backup.
- **Good copy**: a copy that landed, and whose archive passed its latest check (`BK26`).
- **Backup page**: a page of the Board, the Hub's web page.
- **Recovery key**: the file that holds both archive keys and the destination's login. Without it no archive opens.

```mermaid
flowchart TD
  BK05["`The **daily time** passes`"] --> BK06{"`Is the **daily backup** on?`"}
  BK38["`A machine that **missed the daily time** wakes or starts`"] --> BK06
  BK06 -- yes --> BK09["`Each machine stores **what changed** since its last copy`"]
  BK06 -- no --> BK07
  BK09 --> BK07{"`Has the **full copy period** passed since the machine's last full copy?`"}
  BK07 -- yes --> BK10["`**Full backup**: 1 sealed file per archive`"]
  BK07 -- no --> BK25q
  BK10 --> BK25q{"`Did every copy **land**?`"}
  BK25q -- yes --> BK01["`The Backup page shows **today's copies**`"]
  BK25q -- no --> BK25["`The failed copy **stays due**. A daily copy is **tried again** after **15 minutes**, doubling up to **4 hours**. A full copy waits **until the next day**`"]
  BK01 --> BK12["`The main machine **keeps the newest copies** up to the counts and removes the rest`"]
  BK25 --> BK12
  BK12 --> BK32{"`Is a removed copy **still at the destination**?`"}
  BK32 -- no --> BK32b["`Done`"]
  BK32 -- yes --> BK32c["`The Backup page **says why** until a removal works`"]
  BK26s["`Every **7 days**`"] --> BK26{"`Does every archive at the destination **read back** whole?`"}
  BK26 -- no --> BK26b["`Its copies are **not good**`"]
  BK25 --> BK23q{"`Has an archive had **no good copy** for **2 days**?`"}
  BK26b --> BK23q
  BK23q -- yes --> BK23["`**1 line in General**. 1 more line when a good copy lands`"]
```

> [!warning] Not true yet
> - Backup archives and restore paths have fake-service coverage; destination sign-in and Linux archive-tool acceptance still require their platform checks.
> - `BK02` `BK04` `BK07` `BK08` `BK09` `BK11` `BK12` `BK13` `BK15` `BK18` `BK22` `BK23` `BK25` `BK26` `BK29` `BK36` `BK37` `BK38` `BK39`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - [`X25`](000-everywhere.md) a readable transcript shows a chosen answer twice, inside its decision and again on its own, and a message from another chat's agent twice, the first time with no sender and no pasted-text marking.
> - `BK02` a vault a person named outside the Hub's home ([`IH26`](200-install-hub.md)) is not in the notes archive, as a restore puts back only what was in the Hub's home; the zone's reference and every other vault are.
> - `BK16` a whole restore from a copy made before a machine was retired, when the main machine's own store was lost too, lets that machine in again with its login and its secrets: nothing outside the store records the retire.

## Where does it live?

- **The backup program** makes the daily and full copies, removes old ones, and restores. It names no storage provider.
- **The Hub** decides what each machine copies and when, holds the settings, and shows everything on the **Backup page** of the Board.
- **The main machine** holds the Hub's database and leads: it asks every machine for its copy and removes old copies. Other machines decide nothing.

## What is copied?

- **2 archives** at 1 destination: **notes** and **chats**. No archive holds both. ✅ `BK01`
- The **notes** archive holds the vaults with git history and their binaries in `files/` and the zone's `_files/`, which git leaves out ([`DC17`](106-documents.md)), on the main machine the sync's references of those files with the versions they keep, every current one and each older one for 90 days ([`SY21`](213-vault-sync.md) [`SY26`](213-vault-sync.md)), the registry, the settings files, the database without chat text, and the dashboards. ⚠️ `BK02`
- The **chats** archive holds **every machine's** chat logs, attachments and engine sessions, and the database's chat text with a readable transcript. With **Move old messages to backups** on, finished history older than **Move messages older than** (90 days by default, [`CH`](204-chats.md), `X25`) leaves the live database only after both database parts land as a complete copy. New copies contain the history still live when they are made; moved text stays in the retained copies that hold it. ✅ `BK03`
- Each machine copies **what the Backup page ticks for it**: notes and settings, chats, and the machine's own settings files. **Nothing else on a machine is backed up** ([`X42`](000-everywhere.md)). The main machine copies every person's notes and the shared household notes. ⚠️ `BK04`
- The **shared zone** is copied **once**, from its origin. The copy of it inside each person's vault is left out. **Each machine's copy** also keeps that machine's **shared changes not sent yet**, for example after a clash stopped the sync ([`SY12`](213-vault-sync.md)), in the notes archive, even when the machine copies only chats. ⚠️ `BK37`
- **Secrets** go into the notes archive only when the **Include keys and logins** switch is on. It is off by default. Secrets are the Hub's tokens, passwords, keys and credential files, as the Hub's secret store lists them. The 2 backup keys are never in an archive: they open the archives, so they live in the recovery file. ✅ `BK24`

## When are copies made?

- **When** the daily time passes (03:00 by default), the main machine asks **all machines** for its copy. ✅ `BK05`
- The Backup page has **2 switches**: daily copy and monthly full copy. With both off it says **"Daily and full backups are both off, so nothing is backed up."** ✅ `BK06`
- **When** the **full copy period** (1 month by default) has passed since a machine's last full copy, that machine makes a full copy of each archive with its next daily copy. ⚠️ `BK07`
- **When** someone presses **Back up now**, every machine copies immediately. ⚠️ `BK08`
- **If** a machine was **asleep or off** at the daily time, it makes its missed copy **as soon as it wakes or starts**. ⚠️ `BK38`
- The daily time runs in the **timezone the Backup page shows**. ⚠️ `BK36`

## How is a copy made?

- The **daily backup** stores only the files that changed. Each daily copy still restores the **whole archive alone**. ⚠️ `BK09`
- A **full backup** is 1 sealed file per archive. It restores with **no daily copy** and no other file. ✅ `BK10`
- A full copy opens with **openssl and tar alone**, without the backup program. ⚠️ `BK11`
- On the main machine, the full copies of both archives come from **1 copy of the database**. ✅ `BK28`


## How many copies are kept?

- Once a day, after the copies, the main machine keeps the **newest daily copies up to the daily count** and removes the rest. The counts apply **to each machine and archive on its own**, so a busy machine never removes another machine's copies. ⚠️ `BK12`
- It keeps the **newest full copies up to the full count** and removes the rest. **No copy goes by age.** ⚠️ `BK13`
- The main machine removes a notes copy and the chats copy made with it **together**. ⚠️ `BK29`
- Removing a daily copy deletes **only data no kept copy uses**. ✅ `BK30`
- **If** a removed copy is **still at the destination**, the removal failed, and the Backup page **says why until one succeeds**. ✅ `BK32`

## How do I get something back?

- **When** a person picks a copy and a file on the Backup page, the Hub writes the file **under its original name** when that file is absent, and **beside the original, dated** only when the original still exists. It never overwrites. No line people read about a restore names a path: the Backup page shows a file's path only in its details ([`X03`](000-everywhere.md)). ⚠️ `BK15`
- **View chat history**, on a selected chats copy on the Backup page, at the active or an earlier destination, opens that copy's transcript without writing to the live database. The transcript includes quoted text beside the reply that refers to it, including originals stored only as quotations. It includes voice words, labelled as speech with the message that carried or quoted them; a recovered turn keeps its original's words and its completed answer. Deleted chats are left out. A copy removed by retention cannot be read. ✅ `X25`
- The transcript shows **each message once**: a chosen answer as part of its question's decision, and a message from another chat's agent with its chat and person, marked as pasted text ([`AM09`](211-agent-messages.md) [`AM22`](211-agent-messages.md)). 🔲 `X25`
- The **whole restore** brings a machine back from both archives and the recovery file. By default it selects the newest complete readable copy. On the Backup page, **Show recovery key for this backup** produces a recovery file selecting that exact copy and its machine, from any destination that still holds it. The restore API accepts the same selection; the CLI uses it from the supplied recovery file. An unavailable or unreadable selected copy causes a refusal, never a fallback to another copy. Each machine's chat history returns **to that machine**, including history moved out of the live database after that copy was made. A whole restore ends the open jobs of this machine's Board and self-repair once it has stopped those programs itself; it still waits for every other job. ✅ `BK16`
- A whole restore from a copy made before a machine was retired **keeps that machine retired**, also when the store that recorded the retire was lost with the main machine ([`IH30`](200-install-hub.md)). 🔲 `BK16`
- After a whole restore, **deleted chats stay deleted**: [`CH26`](204-chats.md). The deletion records apply before anything starts. ✅ `BK17`
- **While** a restore reads an archive, removal on any machine **waits**. ✅ `BK33`
- Before a restore from a full copy, the Hub checks **free space** and refuses in 1 line without it. ✅ `BK34`

## How is it configured?

- A person **picks the destination** from a list: a remote the main machine already has, or Yandex Disk. The list offers only destinations the household uses and a test can prove. **Nothing is typed.** ⚠️ `BK18`
- Setup makes **both archive keys** on the main machine, and the Hub **delivers them** to every machine. Nobody pastes a key. ✅ `BK19`
- **1 press** configures the backup and installs the tools it needs. On Linux no terminal is there for sudo's password, so the install tries sudo only with `--non-interactive`; when sudo says a password is required, the setup's failure and a machine's copy warning name the command to run by hand on that machine ([`SR16`](215-self-repair.md)). ✅ `BK20`
- **When** a person picks a **new destination**, the old one **keeps running** until the new one has **1 good copy of every archive from every machine**. Then the old one stops by itself, and the new one is the active destination. There is no trial period and no second press. Until then, the Backup page says the switch is **waiting for the first good copy**. Each archive at the new destination is **checked with its first copy** (`BK26`), so the switch never waits for the archive check period. ⚠️ `BK22`
- Copies at an **earlier destination** stay there. The Hub no longer removes them. They remain in the Backup picker, named by destination, for reading and restore. Recovery files and the credentials sent to added machines retain access to earlier destinations while copies remain there. ✅ `BK35`
- Setup **ends by showing the recovery file** and asks the person to keep it **outside the household's machines**, for example in a password manager. If every machine is lost, the archives open only with it. ⚠️ `BK39`
- The Backup page **shows the recovery file again** on a press of **Show recovery key**. ✅ `BK40`

## What if it fails?

- **If** a copy fails, that copy **stays due**. Retries start after the **first retry wait** (15 minutes by default) and double up to the **longest retry wait** (4 hours by default), and run immediately when the network returns. ⚠️ `BK25`
- **If** a full copy fails, the daily copy stands, and the full copy is due again the next day. ✅ `BK27`
- After each **archive check period** (7 days by default), the Hub checks each archive at the destination. A failed check or an unreadable file makes its copies **not good**. ⚠️ `BK26`
- **If** an archive has no good copy for the **warning time** (2 days by default), General gets 1 line. **When** a good copy lands, General gets 1 more. ⚠️ `BK23`
- A failed action stays on the Backup page **with its Retry** until someone presses it or the same work succeeds. ✅ `BK21`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Backup page, top ⚠️ | Keeps the latest {daily} daily backups and {full} full backups. | `BK12` |
| Both switches off | Daily and full backups are both off, so nothing is backed up. | `BK06` |
| An action failed | {machine} · {action}: {line} (failed {n} times, last at {time}), button **Retry** | `BK21` |
| Removal failed | {headline}: {reasons}. Failing since {time}; the Hub will try again {when}. | `BK32` |
| General, no good copy for the warning time | Backup: no good {archive} copy from {machine} for {age}. The Backup page says why. | `BK23` |
| General, a copy landed again | Backup of {archive} on {machine} works again; a new copy has landed. | `BK23` |
| Restore a file, the original gone ✅ | Restored with its original name. This does not reopen a chat. | `BK15` |
| Restore a file, the original there | The original file is still there, so the restored file was saved with a date added. This does not reopen a chat. | `BK15` |
| Switching destination ✅ | Switching to {new}: waiting for the first complete backup of every archive. {old} stays active until then. | `BK22` |
| Switch done ✅ | Switched to {new}. {old} is no longer used, though its existing backups remain there. | `BK22` |
| End of setup ✅ | Save this recovery key somewhere safe outside your machines, such as a password manager. Without it, backups cannot be opened if all your machines are lost. | `BK39` |
| Backup page ✅ | button **Show recovery key** | `BK40` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Destination | Where the archives are stored. | none | Backup page |
| Backup time | When daily backups start. | 03:00 | Backup page |
| Timezone ⚠️ | Time zone used for the daily backup schedule. | the machine's own | Backup page |
| Daily copy, full copy | Whether each kind of copy runs at all. | on, on | Backup page |
| Included in backups | The ticks of `BK04`. | notes and chats on the main machine, chats where chats run | Backup page |
| Full backup frequency ⚠️ | How often each machine creates a full backup. | 1 month | Backup page |
| Daily backups to keep | Number of daily backups to keep for each archive. | 365 | Backup page |
| Full backups to keep | Number of full backups to keep for each archive. | 12 | Backup page |
| First retry delay | How long after a failed copy the first retry runs. Each later wait doubles. | 15 minutes | Backup page |
| Maximum retry delay | The wait between retries stops growing here. | 4 hours | Backup page |
| Verify backups every | How often the Hub checks each archive at the destination. | 7 days | Backup page |
| Alert after | How long an archive goes without a good copy before General gets a line. | 2 days | Backup page |
| Include keys and logins ✅ | Whether the Hub's secrets go into the notes archive (`BK24`). | off | Backup page |

## Acceptance tests

The build turns each of these into an automated test.

- **Each morning** the Backup page shows a good copy from today for every archive of every machine, and **"Copies kept"** stays at the count.
- Take **1 full copy** to a laptop without the Hub. Open it with openssl, tar and the password from the recovery file.
- **Delete 1 note**, then restore it from the Backup page: it comes back **under its own name** within 1 minute, and links to it work again.
- **Restore 1 note** that still exists: a dated copy appears beside it within 1 minute.
- Put the main machine **to sleep** before the daily time and wake it after: the day's copies land within 5 minutes of the wake.
- **Switch to a new destination**: the old one keeps copying until every archive has a good copy at the new one, then stops. Make the new one unreachable instead: the old one keeps copying, and the Backup page says the switch is waiting.
- On a machine that copies **only chats**, change a shared note so that a clash stops the sync, then let the daily copy run: the notes archive holds that change, and the zone's origin is still copied once.
- **Finish setup**: the recovery file is shown. Later, **Show recovery key** on the Backup page shows the same file.

<details><summary>Retired rules</summary>

- An hourly copy of the database → a daily copy (21 Sep)
- A full copy every day → daily changes plus a periodic full copy (6 Oct)
- Keep only the previous day → keep every copy (2 Oct)
- Keep every copy → remove after 1 year (11 Oct)
- Remove after 1 year → keep by count, `BK12` `BK13` (13 Oct)
- Keep each machine's newest copy as a safety net → dropped (13 Oct)
- A weekly full copy → monthly, `BK07` (13 Oct)
- 1 archive for notes and chats → 2 archives, `BK01` (8 Oct)
- A typed destination → a list, `BK18` (9 Oct)
- An SFTP server as a destination → removed: only destinations the household uses and a test can prove, `BK18` (7 Nov)
- The same copy on every machine → ticks per machine, `BK04` (9 Oct)
- `BK42` Each daily copy checks the documents' copies in Yandex Disk → a copy that fails is a warning on the Board, [`DC25`](106-documents.md) (17 Nov)
- The old backup retires after a 7-day trial, even with an archive failing → the old destination stops once the new one has a good copy of everything, `BK22` (7 Nov)
- A restored file always gets a dated name → its original name when that file is gone, `BK15` (7 Nov)
- `BK14` the Backup page sets both counts from a list → how the page offers them is left to the design, the counts stay settings (29 Nov)
- `BK31` the Hub lists the destination again after a removal → folded into `BK32`, a copy still there is a failed removal (29 Nov)
- `BK41` an archive at a new destination is checked with its first copy → folded into `BK22` (29 Nov)
- A restored file named by its path in what people read → no path in their lines, the path only in the Backup page's details, `BK15` [`X03`](000-everywhere.md) (3 Dec)

</details>
