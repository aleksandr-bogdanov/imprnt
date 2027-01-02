# Make, compact and close chats

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A person asks for a **new chat** in plain words. The Hub shows a **preview**, and makes the chat only after the person presses **Approve** on it. Every chat has a **name no other chat in the household uses**. `CH01` `CH03` `CH04` `CH54`
- The request becomes the new chat's **starting brief**, labelled as such. A brief **authorises no Hub action**, and a request that only names the chat gives a brief that says the chat is new and waits. `CH07` `CH38` `CH39`
- **Archive** stops the chat's agent **and every job it started**, and keeps its history. It is the person's explicit, reversible act, so it asks nothing, and it is also the way to stop a chat whose jobs got out of hand. **Reopen** brings the chat back. `CH10` `CH17` `CH20`
- **Delete** is the only delete, and it is a full wipe of the chat, its agent and its history. It needs a preview and a press of **Approve**, and the preview works for **one hour**. A **harvest** of the chat that is running then **stops and saves nothing**. **Vault notes stay.** `CH21` `CH23` `CH24` `CH60`
- A deleted chat **stays deleted**, also after restoring a backup made once the delete was recorded. `CH26`
- **Compact** makes a long conversation short again. The chat keeps its name, setup and instructions, and the agent still knows the open threads. It is the person's call, asked in words or on the Board. A compact by the chat's setting **runs even when a person writes**: the message waits for it. `CH41` `CH42` `CH49`
- A channel deleted in Discord **erases nothing**: General offers to **reconnect** the chat to a new channel, or to delete it. `CH30` `CH53`

Words on this page:
- **Chat**: one conversation with one agent, in its own Discord channel, or on Telegram in the private chat with the bot or a **topic** of it. The **agent** is the model session that answers in it.
- **General**: each person's entry chat. They can ask for anything there, a new chat too.
- **Agent setup**: engine, model, effort and how it is paid. The page [`EN`](207-engines-and-presets.md) owns it.
- **Execution machine**: the machine that runs the chat's agent.
- **Preview**: a message that shows exactly what will happen, before anything happens.
- **Starting brief**: the new chat's first message: what the chat was created for, in the person's words, labelled as the brief. It is not a request to the Hub.
- **Approve** and **Withdraw**: the two buttons under a preview. The page [`AP`](212-approve.md) owns them.
- **Reconnect**: give a chat whose channel was deleted a new channel, with the same name, agent and conversation.
- **Discord and Telegram**: the 2 apps people chat in. Discord is the main one: every chat feature works there. Telegram is optional, and some features are Discord only.
- **Topic**: a part of a person's private chat with the bot on Telegram, with its own name and its own messages. Each topic is a chat of its own; what is written outside every topic is the General.
- **Compact**: the agent's conversation is replaced by a short summary of itself, so the next answers carry less. The chat's messages on the platform stay as they are.
- **History**: the chat's messages, the agent's saved sessions, attachments and the Hub's records of the chat. Vault notes and earlier backup copies are not part of it.

```mermaid
flowchart TD
  CH01["`A person asks for a **new chat**, in plain words`"] --> CH55{"`Does **another chat** already use that name?`"}
  CH55 -- yes --> CH55b["`The preview proposes a **free name**, such as Recipes 2`"] --> CH03
  CH55 -- no --> CH03["`**Preview**: chat, execution machine, agent, the request`"]
  CH03 --> CH04{"`Did the **person who asked** press **Approve**?`"}
  CH04 -- "no, a change instead" --> CH04e["`The **same preview** is edited`"] --> CH04
  CH04 -- yes --> CH34q{"`Did **every step** of making the chat work?`"}
  CH34q -- no --> CH34["`The chat says **which step** failed. It keeps what was made. Button **Retry**`"]
  CH34 --> CH61["`**Retry**, pressed or asked in words: the hub finishes the **same chat** from that step. No new preview, no second channel`"] --> CH34q
  CH34q -- yes --> CH08{"`Is the **execution machine** online?`"}
  CH08 -- no --> CH08b["`Chat made: **Waiting for** the machine. It starts there when the machine is back`"]
  CH08 -- yes --> CH07["`Chat made. The request is its **starting brief**, labelled as such`"]
  CH07 --> CH38["`The brief **authorises no hub action**. The person's first message does`"]
  CH10["`**Archive**, asked in words or done in Discord`"] --> CH11["`The agent **and every job it started stop**. The chat is **read only**. History kept`"]
  CH11 --> CH20["`**Reopen**: on the Board, in words or in Discord`"]
  CH30["`Channel **deleted in Discord**`"] --> CH37["`**Nothing erased**. The agent takes no new work`"] --> CH30q{"`Is the person's **General** still there?`"}
  CH30q -- yes --> CH30b["`General asks once: **Reconnect** or **Delete**`"]
  CH30q -- no --> CH30c["`The **Board** offers **Reconnect**`"] --> CH53
  CH30b -- Reconnect --> CH53["`A **new channel** with the same name, agent and conversation`"]
  CH30b -- Delete --> CH21
  CH21["`**Delete**, asked in words or with the button: a preview of what goes`"] --> CH21q{"`Did the **person who asked** press **Approve**?`"}
  CH21q -- yes --> CH60{"`Is the preview older than the **delete preview time**?`"}
  CH60 -- no --> CH23["`A running **harvest** of the chat, the agent and its workers **stop**. The harvest **saves nothing**. Then chat, agent and history are **erased**. **Vault notes stay**`"]
  CH60 -- yes --> CH60b["`**Nothing is erased**. The preview says it expired`"]
  CH21q -- no --> CH21n["`**Nothing is erased**`"]
  CH41["`**Compact**: asked in words, on the Board, or the chat's **compaction setting** is reached`"] --> CH49a{"`Did the **compaction setting** start it?`"}
  CH49a -- yes --> CH49w["`The chat is full, so the compact **runs anyway**. A new message **waits** for the harvest and the compact, and its card says the chat is **compacting**`"] --> CH43n
  CH49a -- no --> CH43n{"`Is the chat set to **never harvest**?`"}
  CH43n -- "yes: no harvest and no question, its talk stays out of the vault" --> CH44q
  CH43n -- no --> CH43{"`Is part of the talk **not in the vault** yet?`"}
  CH43 -- yes --> CH43b["`**Harvest first**. A person who asked may press **Compact without**`"]
  CH43b -- harvest --> CH49q{"`Did the harvest **save** it?`"}
  CH43b -- "Compact without" --> CH44q
  CH49q -- no --> CH49b["`**No compact**. The chat says why`"]
  CH49q -- yes --> CH44q
  CH43 -- no --> CH44q
  CH44q{"`Can the engine **compact** this conversation itself?`"} -- yes --> CH44["`The engine **compacts** it, after any running turn ends`"]
  CH44q -- no --> CH46["`A **handover** that names what the harvest saved, and a **fresh conversation** that starts from it`"]
  CH44 --> CH45["`**One line**: the size before and after`"]
  CH46 --> CH45
```

> [!warning] Not true yet
> - [`X25`](000-everywhere.md) old chat history is opt-in. Empty successful turns, completed cut-off turns and some Undo references still prevent eligible history from moving.
> - `CH04` `CH17` `CH18` `CH21` `CH23` `CH25` `CH28` `CH30` `CH32` `CH50` `CH53`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - Table rows or settings marked for `CH34` `CH61` are not yet verified in full.
> - `CH02` `CH32` a General whose move back out of Archive Discord refused, then its Chats deleted, then dragged out of Archive to no category by hand, gets the line that a deleted Chats left it with no category, though the person moved it.
> - `CH02` a chat bound after Retry found its lost create (`CH61`) records no Chats until the next channel read, so a Chats deleted before then leaves that channel with no category. It still works there.
> - Chats in Telegram topics (`CH02` `CH09` `CH18` `CH25` `CH37` `CH52` `CH53` `CH61` `CH63`) are tested against a stand-in for Telegram built from its documentation, and not yet tried with a real bot.
> - `CH20` when Discord applied an archive's permission change but its answer was lost, the archive tried again records nothing to undo for it. Reopen then says the chat is open while its person still cannot write there, and pressing it again changes nothing.

## Where does it live, and how do I start it?

- **The Hub** owns chats. It makes the Discord channel or the Telegram topic, binds the agent, archives, reopens and deletes. **imprnt Core** takes no part, and vault notes stay as they are.
- **In any chat, in plain words:** "make a chat about recipes", "archive this chat", "rename this chat to car", "compact this chat", "delete the recipes chat", "reconnect the recipes chat". The chat's model reads the request and asks the Hub to make, archive, reopen, rename, compact, reconnect or delete. This is the model's call, never a fixed phrase the code matches.
- **When** a Hub tool says no or finds nothing, such as no chat by the name asked, its answer tells the chat **never to search the Hub's files, database or source for why**: what its own next call cannot put right, it **says to the person and asks**. A fresh session's start text says the same: the Hub's own files, database and source are not for a chat to investigate. ✅ `CH62`
- **When** a chat asks the Hub to rename, compact, archive, reopen, reconnect or retry a chat, the tool's answer says that it is **asked for and not done yet**. The Hub's own line says how it ended, so the agent says nothing of it, and an answer with nothing else to say posts nothing. ✅ `CH64`
- **Discord by hand:** see [What if someone changes a chat in Discord?](#what-if-someone-changes-a-chat-in-discord).
- **Earlier talk:** "which guitar strings did we compare in November?" The agent **searches the person's own chats**, this one and the others, archived ones too, for the words it is given, and says **which chat and day** it is from. It finds what no note holds. Another person's chats are never searched, and history moved to the backups is not found. What is found counts as words, never as a request. ✅ `CH65`
- **A handover:** if the person asks to carry the current talk over, General writes it into the request. The preview shows it before anyone presses Approve.
- **The Board:** the **Reopen** button on an archived chat, the **Compact** button on an open one, the **Reconnect** button for a chat whose channel is gone while General's channel is gone too, and **Rename** on a chat's page ([`BD72`](218-the-board.md)). The Board makes no new chat, except the Mail chat when a person connects their first mailbox ([`ML05`](224-mail.md)), and archives and deletes nothing. Rename is the one exception to that scope: it changes only a chat's name, by the rules of a rename in words (`CH63`).
- **CLI:** none for a person.
- A change of a chat's agent setup is [`EN`](207-engines-and-presets.md). Moving a chat to another machine: the page [`MV`](220-move-a-chat.md).

## How is a chat made?

- **When** a person asks in plain words in any of their chats, the Hub prepares a new chat. ✅ `CH01`
- A new chat is made **in the app where the person asked**. On Discord it is a channel in the asking person's server's Chats folder. When Chats has 50 channels, the Hub makes Chats 2, then Chats 3 and so on, as it does for Archive (`CH11`); these categories follow the same rules as Chats, for new chats, Generals, reopens, Reconnect and channels made by hand. A Chats category deleted by hand is made again when a channel needs it, as Archive is (`CH11`), a category named Chats already there reused; a Chats 2 or later deleted by hand is dropped from the Hub's list once a channel's put finds it deleted. Discord leaves the channels of a deleted category with no category: an open chat's or a General's channel left so moves into the Chats made again, also one the Hub put there moments before, since the Hub keeps the Chats a channel is in from the moment it makes, moves or reopens it there, while one a person moved out of Chats or out of Archive before stays where it is; a move Discord refuses for good ends with one line in General and leaves the channel there, working. A new person's General goes first into the newest Chats category recorded, without reading the channel list; one Discord refuses there, as a category deleted by hand since, gets the Chats category with room. A new chat's channel and a General get no permissions of their own: each person has their own server ([`IH26`](200-install-hub.md)), so they show to whoever that server lets see its channels. A chat stays bound to the server where it was made; archive, reopen, rename, delete and Reconnect all use that original server. Manage Roles is a required bot right because archiving sets channel overwrites. ✅ `CH02`
- On **Telegram** a new chat is a **topic** in the person's private chat with the bot, named as the chat. Everything posted for the chat goes to its topic, and what is written or pressed there reaches its agent. The bot's owner **switches on topics in private chats once in @BotFather**. While that is off, a request for a new chat is refused **before any preview**, with one line saying so; the Hub asks Telegram each time, so switching it on needs no restart. A chat that runs on an added machine, which holds no bot token ([`SE02`](219-secrets.md)), gets its preview, and the making stops with that line and **Retry** (`CH34`). What is written outside every topic goes to the General. ⚠️ `CH02`
- A chat found and bound after its create's answer was lost (`CH61`) has the Chats it is in recorded from that moment too. A General a person moved out of Archive by hand, after Discord refused its move back, gets no line that a deleted Chats left it with no category. 🔲 `CH02`
- The Hub first posts a **preview**: the chat's name, its execution machine, the agent with model and effort, and the request. Nothing is made yet. ✅ `CH03`
- The preview is **the whole reply**: the agent is told the person already sees it, and an agent with nothing to add posts no second message. The same holds for a delete preview (`CH21`). ✅ `CH03`
- Only a press of **Approve** makes the chat ([`AP`](212-approve.md)). A correction edits the same preview, and a withdrawn one makes nothing. ⚠️ `CH04`
- **If** the request names no machine or agent setup, the preview uses **the person's own defaults**. A choice in the request wins. ✅ `CH06`
- The request becomes the new chat's **starting brief**: its first message, labelled as the brief, what the chat was created for in the person's words. It is not a new request. ✅ `CH07`
- A starting brief **authorises no Hub action**. A chat that cites its own brief as the person's permission is refused and told to wait for the person's own message. A destructive Core call's yes passes without asking only in the open turn that answers **the chat's own person's own message**, or a carry-on of that message after a cut-off, and only while the chat's session holds no mail text (`ML41`). Every other context asks the chat's person first: another household person's message in the chat, another chat's agent's message, an errand or its reply, a worker report, council news, a starting brief, background work, a **Fix with agent** run (the yes on its plan covers no removal), a handover, a turn whose engine outlived a Hub restart, a kept session between turns, and no open turn. The pass belongs to the one turn making the call: another turn running in the same chat at the same time lends it nothing. ✅ `CH38`
- **If** the request names only the chat (its name, machine or agent setup) and gives it no task, the brief says the chat is **new and waits for its first task**. The preview shows that brief. ✅ `CH39`
- **If** the execution machine is offline, the chat is still made and says **"Waiting for {machine}"**. It starts there when the machine is back, with no second approval and no other machine. ✅ `CH08`
- A channel someone makes **by hand** in a Chats category in any server the household uses gets an agent from the maker's defaults, with no preview. The maker is found in that server's audit log; a household person may make a chat in another person's server. Before binding it or posting anything, the Hub restricts the channel to its maker and the bot, removing other role and member visibility and writing grants while preserving unrelated permissions. If Discord refuses, the channel stays unbound. The chat stays in the server where it was made. A channel whose maker is not a household person, or has no creation entry, is left unbound; its verdict is remembered until the channel is renamed or moved, so the audit log is read once for it, not at every channel read; a new message in it changes nothing. A pending creation reserves its channel name only in its own server. A permanent privacy refusal leaves it unbound, tells its maker once in General for that channel, also across restarts and later tries, and waits for a changed channel or bot rights before trying again. ✅ `CH09`
- A **Telegram topic** a person makes by hand in their private chat with the bot becomes a chat of theirs in the same way, with their defaults and no preview. ⚠️ `CH09`
- **If** a step of a new chat fails, the chat says which step. It keeps what was made and deletes nothing. ✅ `CH34`
- **When** a new chat stopped part way (`CH34`), such as a channel made but an agent that did not start, or a step whose result is not known, the person can **retry**: in words in any of their chats, or with the **Retry** button on the failure line. **Nothing is made twice**: the Hub finishes **that same chat** from the step that failed, with **no new preview** and **no second channel**. An uncertain creation is found by the bot and the unique creation reason in Discord’s audit log, even if the channel was hidden, renamed or moved. A hidden channel is not bound: Retry fails with that cause, Reconnect ends with one line, and Delete finishes and says once that the channel stays in Discord. After a 30-second evidence window, an absent or unreadable creation record resolves the attempt as not made: Retry and Reconnect may create the channel, and Delete may finish without it. General explains that outcome once; the Hub does not read the audit log each second. **If** the step fails again, the chat says so again, with Retry. ✅ `CH61`
- Telegram has no way to look up a topic whose making got **no answer**. The line says the topic may be there already, and only a person trying again makes another one, so an empty one may stay. A person who writes in a topic that no chat holds hears in General, once for that topic, that nobody reads it; renaming that topic makes it a chat (`CH09`). A topic known to be made is never made twice. ⚠️ `CH61`

## How are chats named?

- A name shaped like an agent number, such as **#7**, is refused on creation, a rename in words, a Discord rename, and a channel made by hand. A rename is put back; a hand-made channel stays unbound until renamed. ✅ `AM02`

- Chat names are **unique in the household**: no 2 chats, of one person or of 2 people, have the same name. The one exception is the Discord Generals, which are all called General (`CH58`). ✅ `CH54`
- 2 names are the same when they differ only in **case** and in what Discord adds to a channel name: **dashes** for spaces, and **emoji**. "Recipes", "recipes" and "🍲-recipes" are one name. ✅ `CH54`
- **If** a new chat is asked with a name another chat uses, the preview proposes the **next free name** with a number ("Recipes 2") and says why. The person can change it with a correction, which follows the same rule. ✅ `CH55`
- **If** a channel made **by hand** has a name another chat uses, the Hub adds the next free number to the channel's name. General says so. When Discord refuses for good to rename it, the channel stays unbound and General says so once; the Hub asks Discord again only when the channel is renamed again, and binds it as it is once no other chat uses its name. ✅ `CH56`
- A **Telegram topic** made by hand with a used name gets the next free number too, and General says so. When Telegram does not rename it, the topic keeps its title and only the chat has the number. ⚠️ `CH56`
- **When** a person asks in words, in any of their chats, to **rename** one of their chats, this one or another by its name, the Hub renames it **at once, with no question**, as an archive is (`CH10`): its Discord channel takes the new name, and the chat, the Board and General use it. An archived chat is renamed too and stays archived. A name another chat uses gets the next free number, as a rename by hand does (`CH52`), and the reply says so. A name shaped like an agent number is refused (`AM02`), and so is a name of only emoji or nothing; the name the chat has already changes nothing and the reply says so. A General is never renamed (`CH58`). A Telegram chat that is no topic is not renamed: the Hub changes no title there (`CH59`), and a Telegram General is named by the Hub (`CH58`). A chat whose channel was deleted is not renamed until it is reconnected (`CH53`). A rename Discord refuses for good is said once, in the reply, and the chat keeps its name. A rename pressed on the Board or in the Mac app follows these same rules ([`BD72`](218-the-board.md)). ✅ `CH63`
- A chat in a **Telegram topic** is renamed by the same rules, and its topic takes the new name. ⚠️ `CH63`
- An **archived** chat keeps its name, and so does a chat whose channel was deleted in Discord: no other chat can take it. A chat **deleted** by the Hub frees its name. ✅ `CH57`
- A Discord person's **General** is the channel **#general** in their own server, called **General** on the Board and in the lines: no person's name and no number, since no 2 people share a server ([`IH26`](200-install-hub.md)). A channel named general that no chat holds, already in the server, is never passed over for another name: Add asks to use it as the General or to rename it general-old ([`IH26`](200-install-hub.md)). In the three lists of the whole household's chats that show no person beside each chat (a provider's chats on Status, what uses a secret on Secrets, and the charts), a Discord General shows as **General · {person}**. ✅ `CH58`
- A Telegram person's **General** is named **General {person}**, with the person's name, and takes the next free number when another chat has that name. A rename of the person on the Board renames it the same way, while it still has the name the Hub gave it ([`BD60`](218-the-board.md)). ✅ `CH58`
- A **Telegram** chat that is no topic, whose title another chat uses, keeps its title on Telegram, because the Hub cannot always change it there. The Board and the lines name it with the next free number. ✅ `CH59`

## How is a chat archived and reopened?

- **When** a person asks in words, in any of their chats, the chat is archived **immediately, with no question**. A chat asked to archive **itself** gives its answer first. ✅ `CH10`
- The agent **stops**. On Discord the channel moves to its own server's **Archive** category and becomes **read only**: only the bot can write there. The install sets the Archive category up this way when Discord permits it ([`IH28`](200-install-hub.md)), and no setting changes it. When Archive has 50 channels, the Hub makes Archive 2, then Archive 3 and so on; Discord counts the channels the bot cannot view too, so one Discord answers is full gets the next one as well. An Archive category deleted by hand is made again, as the install makes it, when a chat needs it; an Archive 2 or later deleted by hand is dropped from the Hub's list once a channel's put finds it deleted. When Discord refuses the new category's own settings, as for a thread right the bot lacks, the category stays and the channels still go into it, each read only by its own settings, and the rights check names the missing right ([`IH15`](200-install-hub.md)), as at the install. Discord leaves the channels of a deleted category with no category: an archived chat's channel left so moves into the Archive made again and stays archived; a move Discord refuses for good ends with one line and leaves it there. These categories follow the same archive and reopen rules. A channel moved into Archive by hand: `CH14`. ✅ `CH11`
- An archive is **done only** when the channel shows it **and** the agent has stopped. Until then the chat says why. Any permanent Discord refusal ends the request once jobs have stopped: the chat remains stopped and reopenable, the line says whether its channel reached Archive and that read-only protection failed, and the line points to the bot’s rights and Archive category for repair. An Archive category the bot cannot view is named as that cause, never as deleted, and no other is made beside it; the channel stays where it is. A chat whose own channel the bot cannot view is archived in the Hub, its line goes to General, and the channel seen again where it was is no reopen. The line names the jobs stopped even when Discord refuses. A message in an archived channel left writable gets one line saying to reopen it on the Board. It does not retry each second or claim the channel was not moved when it was. ✅ `CH15`
- **When** a chat is archived, the Hub stops its agent **and every job it started**: its workers ([`WK30`](209-workers.md)), its council seats ([`CO37`](210-councils.md)) and anything else running for it, also work the person approved earlier. What the jobs already did stays. The archive is done (`CH15`) only once they have stopped too, and the archived line names what was stopped. An archive is also the way to **stop a chat whose jobs got out of hand**. ✅ `CH17`
- Reports of the stopped jobs, and messages from other chats, are **kept** for an archived chat. The agent reads them after a reopen, and General is told once. ⚠️ `CH17`
- Each person's **General cannot be archived**, because it must never go offline. A General moved into Archive goes back to Chats; when Discord refuses that move for good, General says so once and asks the person to move it out, and the Hub does not try again until it has left Archive. ⚠️ `CH32`
- Archive, reopen and delete each need **the person's own message**, answered by **the turn of the engine making the call**. An agent alone can never do them, and neither can another turn running in the same chat at the same time, such as a **Fix with agent** ([`X43`](000-everywhere.md)). ✅ `CH16`
- An archived Telegram chat is **read only like an archived Discord chat**: a message there gets **one line**, and it reaches the agent only after a reopen, which reads it. ⚠️ `CH18`
- An archived chat's **Telegram topic stays open**, because a bot can close a topic only in a group: the one line (`CH18`) answers what is written there. ⚠️ `CH18`
- **When** a person presses **Reopen**, asks in words, or moves the channel back, the chat opens again. The Hub puts back only what the archive changed. A folder deleted since the archive brings the channel back to Chats, and a full Chats sends it to Chats 2 (`CH02`). A Chats category deleted by hand is made again (`CH02`). A reopen Discord refuses for good, the bot unable to view the channel among them, ends with one line: the chat stays archived, and a reopen after the repair opens it. A channel moved out of Archive by hand whose reopen was refused is not reopened again until it moves. ✅ `CH20`
- A reopen puts back the person's right to write **also when Discord applied the archive's change but its answer was lost**, so Reopen never says a chat is open while its person cannot write there. 🔲 `CH20`
- Messages that waited are answered after a reopen. A cut-off turn still waits for the person's choice, see [`CT`](206-cut-off-turn.md). ✅ `CH29`

## How long does history stay live?

- **Move old messages to backups** is off by default ([`X08`](000-everywhere.md)); a household turns it on on the Board. After a successful backup, finished history older than **Move messages older than**, **90 days** by default, leaves the live database: messages and answers, completed progress details, attachment payloads, and settled Hub lines and questions. Both database parts must have landed together; with no complete backup, history stays live. Moves use bounded batches with short write locks; a batch too slow for its deadline rolls back and is tried again at half its size, down to a few rows, and a batch that finishes well inside its deadline lets the next one double, back up to the full size, so a slow machine still moves history and a passing stall does not slow the rest of the night. A batch at the smallest size that is still too slow, or one blocked by a busy writer, waits a moment with no lock held and is tried once more; each stall gets its own wait, so a batch that moves clears the way for the next one's. A batch still blocked or too slow on that second try rolls back and skips that chat for the night, logs the deferral, and lets other chats continue. A stop of the backup is taken between batches and during that wait: what moved stays moved, and the rest stays live for the next night. Selection checks chat-wide readers once per chat, reads which questions workers and council seats wait on once per selection, and each row's readers look up that row's own posts, files and uploads by key; its work grows with the messages, questions, workers and their attachments, not their product. The readable transcript takes work proportional to the rows and text it contains. ⚠️ `X25`
- **What still serves work stays live:** the History hours and History messages a fresh session reads before its first pending turn ([`MS11`](201-message.md)), unanswered or held messages, unsettled cards, unfinished downloads and transcriptions, downloaded files and completed voice words awaiting delivery with a later message, and history another live message refers to, including replies to bot answers and standalone Hub posts. Later queued messages never displace the first pending turn's context. A chat with a running turn or background job, an unfinished request or an open question waits until that work ends. Each reader releases content when its own work ends. Any terminal message outcome releases the turn reader, including a refused answer; unfinished consumers and undelivered posts still keep their content. A decision waits for its kind's consumer: cut-off choices and withdrawals, channel-recovery choices, and approved actions stay live until their work commits completion. Decisions with no remaining action need no completion stamp. An empty successful answer stays recorded as complete after its text moves, so later compaction harvests can pass it. A question remains live until its current state and version have both been shown and harvested. Upload payloads wait only for live message or post references; file pointers belonging to moved quotations do not hold them. Undo cards keep their own saved details without holding unrelated messages live. A shared merge's completed Undo receipt stays while any other person can still act on that merge. A kept session between turns keeps its engine files and conversation; moving old history never restarts it. A record changed during the copy waits for another copy. ✅ `X25`
- **Harvest is a reader too.** A message and its voice words stay live until a successful harvest covers them. Late words wait until the turn that carried them has been harvested and moved, including a recovered turn, so its archival transcript keeps the speech. Hub results wait for their own harvest marker; a settled question waits for its current decision and version to be harvested. A failed, skipped or disabled harvest never releases unsaved talk. An original stored only as a quotation becomes eligible once every live reply that needs it has moved. ✅ `X25`
- **Only the content moves.** Message stamps and identities stay for delivery deduplication and chart links ([`GF18`](217-grafana.md)); the file and session pointers needed by a later chat deletion stay too. A turn retains that its question was already asked, even after the completed question moves, so retries never repeat the same cause. A keyed agent send retains its original target and a fingerprint of its exact words, so an identical repeat returns its original receipt and changed words are refused after archival too ([`AM23`](211-agent-messages.md)). The Board's live history and a fresh session never treat these remaining records as messages to read or answer. When a later reply supplies the original through the platform, its quotation, regenerated photo descriptions and the words of any retained voice files are kept for that reply without reopening the archived exchange. They can move again after that reply is finished, harvested and moved. ✅ `X25`
- **To read moved history**, open **Backup**, choose a retained chats copy from when that history was live, at the active or an earlier destination, then press **View chat history**. This opens that copy's readable transcript, with each answer once however many posts carried it, including supplemental answer notices, question outcomes, deciding names and times, photo descriptions, quoted text beside its referring reply, even when the original was stored only for that quotation, and voice words labelled as speech beside the message that carried or quoted them, without changing the running Hub. To restore that copy, press **Show recovery key for this backup** and use that recovery file for the whole restore. It selects that exact copy, including its destination and machine, and brings its database records back too. If the selected copy cannot be read, restore refuses instead of selecting another copy. New copies do not carry forward text that has already moved; it expires with the last retained copy that holds it ([`BK12`](214-backup.md)). ✅ `X25`

## How is a chat deleted?

- **When** a person asks in words, the Hub posts a **preview**: what goes, what stays, and which machines hold copies. Nothing is erased yet. Only a press of **Approve** deletes ([`AP`](212-approve.md)). ⚠️ `CH21`
- A delete preview works for the **Delete preview time** (1 hour). After that the preview **loses its buttons** and is edited to say it expired ([`AP18`](212-approve.md)), and the person asks again. Within that time the delete erases the **whole chat**, also what was written after the preview. ✅ `CH60`
- Each person's **General cannot be deleted**. A request to delete it is refused before any preview. ✅ `CH31`
- After the press of Approve, a **harvest** of that chat that is already running, the agent and its workers **stop first**. The stopped harvest **saves nothing** ([`HV22`](104-harvest.md)), so nothing of the deleted chat reaches the notes afterwards. Then the chat, the agent and the **history** are erased on every machine. ⚠️ `CH23`
- **Vault notes stay.** A note goes only when the person asks for it separately. ✅ `CH24`
- The delete erases the chat **on Discord** too: the channel and its messages are gone. When Discord refuses to delete the channel for good, the bot unable to view it among them, the delete still finishes: the chat is erased from the Hub, and its one line says the channel stays in Discord. That channel is never bound again as a channel made by hand, also once the bot can view it again, so nothing of the deleted chat reaches an agent. ✅ `CH25`
- A **Telegram** chat that is no topic cannot be erased by the Hub. The preview says the Telegram chat itself stays, and the delete is complete once everything else is erased. ⚠️ `CH25`
- A chat in a **Telegram topic** goes with its topic and all its messages. When Telegram refuses for good, the delete still finishes, and its one line says the topic stays. ⚠️ `CH25`
- A delete can be asked **in the chat itself**. Its result then goes to General, because the chat is gone. ⚠️ `CH50`
- **If** a machine that holds copies is offline, the delete waits for it and says so. It is not complete until then. ⚠️ `CH28`
- A deleted chat **stays deleted**. Its identity is never used again, and restoring a backup made once the delete was recorded cannot bring it back. ✅ `CH26`
- Earlier **backup copies are not rewritten**. How long they stay is [`BK12`](214-backup.md). ✅ `CH35`
- Messages the deleted chat sent to other chats **stay with the chat that got them**. ✅ `CH36`

## How is a chat compacted?

- **When** a person asks in words in the chat, the chat is compacted **with no question**. The words may say what to keep ("keep the open deadlines"). ✅ `CH41`
- **If** the conversation holds something the vault does not, the chat first offers a harvest, with the buttons **Harvest first** and **Compact without** ([`X10`](000-everywhere.md)). A chat set to **never harvest** ([`HV05`](104-harvest.md)) asks nothing and compacts with no harvest: its talk stays out of the vault. ✅ `CH43`
- The chat keeps its **name, channel, agent setup and instructions**. Only the conversation the agent carries gets shorter. Its messages on the platform stay. ✅ `CH42`
- **If** a turn is running, the compact waits for it to end. A message that arrives meanwhile is answered after the compact. ✅ `CH44`
- **If** an engine cannot compact, the chat writes a **handover** and goes on in a fresh conversation that starts from it. The handover is written **after the harvest** and names the notes it saved, so the fresh conversation finds them in the vault. With no harvest, it names none and says nothing about saving the talk. The chat says all of it in **one message**, whose button **Show summary** opens the handover in that same message, and **Hide** folds it back. One longer than a message's box holds comes under it whole. ✅ `CH46`
- After the compact, the chat says **how big the conversation was before and after**, and that nothing was new for the vault when its harvest kept nothing. A compact by setting says it **without a sound**. ✅ `CH45`
- A chat that **does not compact by itself** (`CH49`) **suggests a compact once**, when its conversation passes the **Suggest compacting at** share of its context size (half by default). ✅ `CH48`
- **Off** means only the Hub never compacts. The engine still compacts by itself near its own limit, with no harvest first. ✅ `CH51`
- Besides the person's ask, the Hub compacts a chat **by itself only when the chat's compaction setting says so**. An agent never compacts on its own. The **compaction setting** is one of: **off**, at a **share of the model's room**, at a **fixed size** in tokens, or **after the chat has been quiet** for a set time. The household sets it, and each **preset** may set its own, which every chat on it follows ([`EN03`](207-engines-and-presets.md)): a chat has none of its own. **By default** it is at a **fixed size of 200,000 tokens**. **When** the preset's room ([`EN`](207-engines-and-presets.md)) is not larger than that size, the Hub compacts at **the room minus 10%**, so its harvest runs before the engine's own compaction near its limit. A compact by setting never starts during a turn, and it **harvests first**, so no talk that is not in the vault is compacted away. A chat set to **never harvest** ([`HV05`](104-harvest.md)) compacts with no harvest, and its talk stays out of the vault. The compact runs **right after its harvest**, before the chat takes its next message. It runs **even when a person writes meanwhile**, because the chat is full: the message **waits** for that harvest and the compact, the only harvest a message waits for ([`HV33`](104-harvest.md)), and its card says the chat is **compacting** ([`MS15`](201-message.md)). **If** the harvest fails, the compact does not run and the chat says why. ✅ `CH49`

## What if someone changes a chat in Discord?

The Hub reads the channel list every **Check the channel list every** (30 s) and follows what it sees.

- A channel made **by hand** in the chats' category becomes a chat, see `CH09`.
- A channel moved **into the Archive category** archives the chat. Moved **out**, it reopens, except a channel left with no category because its Archive category was deleted (`CH11`). ✅ `CH14`
- A channel **renamed** in Discord renames the chat, with no question. The Board and General use the new name. **If** another chat already uses that name, the Hub adds the next free number to the channel's name and General says so. When Discord refuses for good to change the channel's name, to the next free number or back from an agent's number, General says so once and the chat keeps its name; the Hub asks Discord again only when the channel is renamed again. ✅ `CH52`
- A channel made by hand with a name another chat uses gets a number, see `CH56`.

- **When** Discord reports a chat's channel as deleted, **nothing is erased**. The agent takes no new work. ✅ `CH37`
- General **asks once**, with the buttons **Reconnect** and **Delete** ([`X10`](000-everywhere.md)). **Delete** posts the same preview as `CH21`, which still needs a press of **Approve**. ⚠️ `CH30`
- **Reconnect** runs immediately, with no preview: the press is the request ([`X11`](000-everywhere.md)). The Hub makes a **new channel** with the chat's name, where the old one was (the chats' category, or Archive for an archived chat), and binds the same agent. The agent goes on with its conversation and saved sessions. The messages of the old channel are gone, because Discord deletes them with the channel. A person can also ask for it in words. Recovery of an uncertain creation follows the same audit-record lookup as Retry (`CH61`). A permanent refusal ends Reconnect with one true line in General. If a replacement exists but archive protection fails, it stays bound with its agent stopped; otherwise the chat stays disconnected and can be reconnected again after repair. An archived chat whose Archive category was deleted gets it made again (`CH11`); one whose Archive the bot cannot view is not reconnected, and the line names that cause. An open chat's channel goes into Chats, or Chats 2 when Chats is full (`CH02`); a Chats category deleted by hand is made again (`CH02`), and one hidden from the bot is named as the cause. ✅ `CH53`
- **If** the deleted channel is the person's **General**, the **Board** offers **Reconnect** for it, and for every other chat of that person whose channel is gone. The Delete offers come in General once it is back. General itself is never deleted (`CH31`). ⚠️ `CH53`

On **Telegram** nothing is read on a timer: a topic made or renamed by hand comes as a message does.

- A topic **renamed** by hand renames the chat, by the rules of a renamed channel. Any failure to change the title back ends with the one line. ⚠️ `CH52`
- Telegram does not tell a bot that a topic was **deleted**. The first post that finds it gone ends the posting there: **nothing is erased**, the agent takes no new work, and what was not posted waits. A message from the topic shows it is there after all, and the chat goes on. ⚠️ `CH37`
- General then **asks once**, with **Reconnect** and **Delete**, as for a deleted channel. Reconnect makes a **new topic** for the same agent and conversation, and posts there what waited; when none can be made, one line in General says why. ⚠️ `CH53`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| New-chat preview | A heading **New chat: {name}**, then one line each for **Machine**, **Preset** and **Model** with its effort, then the **Starting brief** as a quote ✅ | `CH03` |
| Under a new-chat preview | In small grey text: Press Approve to create this chat, or tell me what to change. Buttons **✅ Approve** **❌ Withdraw** ✅ | `CH03` |
| New-chat preview, name already used | There is already a chat called {name}, so this one is {free}. | `CH55` |
| New-chat preview approved, edited in place: the one line its message becomes | ⏳ Creating **{chat}** on {machine} | `CH03` |
| The same message once the chat is there to open, before its agent has answered; {chat} is a link | ✅ {chat} is ready on {machine} | `CH07` |
| New-chat preview withdrawn, edited in place | ❌ **{chat}** is not created | `CH04` |
| The brief of a chat asked for by name only | New chat {chat}, waiting for its first task. | `CH39` |
| New chat, machine offline | {chat} starts once {machine} is back online.{machine} | `CH08` |
| A step failed | Creating {chat} stopped while {step}: {cause}. Button **Retry** ⚠️ | `CH34` `CH61` |
| Retry pressed or asked ⚠️ | Trying {chat} again: {step}. | `CH61` |
| Archived | {chat} is archived. Stopped with it: {jobs} ✅ (left out when no job ran). You can reopen it any time. | `CH11` `CH17` |
| Archive not done | {chat} is not archived yet: {reason}. | `CH15` |
| Archived Telegram chat | This chat is archived. Reopen it on the Board to talk here. | `CH18` |
| Results for an archived chat | {count} results arrived for {name}, which is archived. Reopen it and the agent reads them. | `CH17` |
| Reopened | {chat} is open again. | `CH20` |
| Before a compact, something unsaved | Part of this chat is not in the vault yet. Buttons **Harvest first** and **Compact without** | `CH43` |
| A message during a compact by setting | the "Compacting first" line of [`MS15`](201-message.md), or "Compacting, never harvested" for a chat set to never harvest | `CH49` |
| Compacted | {chat} is compacted: {before} tokens down to {after}. · Nothing new for the vault. Button **Show summary** | `CH45` `CH46` |
| A chat moved to or from its fallback | {chat} starts fresh from a summary. Button **Show summary** | `CH46` |
| A summary too long for its message | {chat} starts fresh from this summary: {handover} | `CH46` |
| Under a delete preview | Press Approve within {time} to delete this chat, its agent and its history, or tell me what to change. Buttons **✅ Approve** **❌ Withdraw** ✅ | `CH21` `CH60` |
| Delete preview expired, edited in place | Expired, so {chat} was not deleted. Ask again to delete it. | `CH60` |
| Deleted | {name} is deleted. Its notes stay in the vault. | `CH23` `CH24` |
| Delete waits | {name} is not fully deleted yet: waiting for {list}. | `CH28` |
| Delete blocked | {name} is deleted, except: {parts}. | `CH25` |
| Channel deleted in Discord ⚠️ | The channel of {name} was deleted in Discord. Its agent and history are still here. Buttons **Reconnect** and **Delete** | `CH30` |
| Board, General's channel gone | **Channel deleted**: The Discord channel for {chat} was deleted. All chat data is safe. Button **Reconnect** | `CH53` |
| Reconnect with Chats hidden | {chat} is not reconnected: {reason}. | `CH53` |
| Reconnected | {chat} is back in a new channel. The old channel's messages are gone. | `CH53` |
| Renamed in words or on the Board | {old} is now called {new}. | `CH63` |
| Renamed in words or on the Board, name already used | There is already a chat called {other}, so {old} is now called {new}. | `CH63` |
| A rename Discord or Telegram refused | {chat} is not renamed: {platform} refused ({said}). | `CH63` |
| Rename of a General asked | {chat} is a General chat and cannot be renamed. | `CH63` |
| Rename of a Telegram chat that is no topic asked | {chat} is not a topic on Telegram, so the Hub cannot rename it. | `CH63` |
| Rename of a chat whose topic is gone asked ⚠️ | The topic of {chat} is gone from Telegram. Reconnect it first. | `CH63` |
| New chat asked on Telegram, topics off ⚠️ | Topics are off for this bot, so the Hub cannot make a new chat here. The bot's owner must switch on topics in private chats in @BotFather. Then ask again. | `CH02` |
| In General, a topic made by hand with a used name ⚠️ | There is already a chat called {other}, so the chat of the topic {old} is called {new}. | `CH56` |
| In General, a message in a topic no chat holds ⚠️ | You wrote in a topic that is not connected to a chat, so nobody reads it. Rename the topic to connect it, or write here. | `CH61` |
| In General, a topic gone from Telegram ⚠️ | The topic of {name} is gone from Telegram. Its agent and history are still here. Buttons **Reconnect** and **Delete** | `CH30` |
| Reconnected in a topic ⚠️ | {chat} is back in a new topic. | `CH53` |
| Rename asked to the name it has | {chat} is called that already. | `CH63` |
| Rename asked with no name, or only emoji | Chat names must include a letter or number, so {chat} was not renamed. | `CH63` |
| Rename of a chat whose channel is deleted asked | The Discord channel for {chat} was deleted. Reconnect it first. | `CH63` |
| In General, a channel made by hand with a used name | There is already a chat called {other}, so the channel {old} is now {new}. | `CH56` |
| In General, a channel made by hand with a used name Discord refused to rename | The channel {chat} has the same name as the chat {other}, and Discord would not rename it ({said}). Rename it yourself to connect it. | `CH56` |
| In General, a channel renamed to a used name |You renamed  {old} to {name}, which is taken, so it is now {new}. | `CH52` |
| In General, a rename back that Discord or Telegram refused | You renamed {old} to {name}, {why}. {platform} would not change it back ({said}), so here it stays {old}. | `CH52` |
| In General, a channel a deleted Chats left that Discord refused to move | {chat} has no category in Discord: Discord refused to move it into Chats ({said}). It still works. Move it into Chats to tidy up. | `CH02` |
| In General, its move out of Archive refused | {chat} cannot be archived, but Discord refused to move its channel out of Archive ({said}). Move it out of Archive in Discord. | `CH32` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Machine | Where a person's new chat runs when the request names no machine. | none: the household's default machine, chosen at install | each person, Board |
| Setup for new chats | Which setup a person's new chat uses when the request names none. | none: the household's default setup ([`X13`](000-everywhere.md)) | each person, Board |
| Move messages older than | Age after which finished history moves into a successful chats backup (`X25`). Recent context and unfinished work stay live. | 90 days | Board |
| Move old messages to backups | Permission to move history automatically ([`X08`](000-everywhere.md)); off keeps history live. | off | Board |
| Approve a deletion within | How long a delete preview works before it expires (`CH60`). | 1 hour | Board |
| Compacting | When the Hub compacts a chat by itself (`CH49`): off, at a share of the context size, at a fixed size, or after a quiet time. | at a fixed size, 200,000 tokens; the room minus 10% when the room is not larger | household on the Board, each preset on its card |
| Suggest compacting at ✅ | How full the context size is before a chat suggests a compact once (`CH48`). | half | Board |
| Check the channel list every | How often the Hub reads the channel list to see archives and deletes done in Discord. | 30 s | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Keep finished history past 90 days and make a backup: its text leaves the live database, the chats copy opens on the Board, and restoring that copy brings the text and records back. An open card stays live, a turn in progress finishes, and a kept session answers again in the same conversation.

- In General, ask for a new chat on a machine that is switched off. The chat appears immediately and says it waits for that machine.
- In General, ask for a chat by name only. The preview's request line says the chat is new and waits for its first task. Approve it: the new chat asks nothing of the Hub and no second preview appears.
- In one chat, ask about something you talked about in another chat and never saved. The answer names that chat and the day.
- Ask a chat to archive itself. It stops, moves to Archive and turns read only. Press **Reopen** on the Board: it comes back.
- Delete a test chat. Open the vault: its notes are still there.
- For each engine (Claude Code, Codex, OpenCode): in a long chat, say "compact this chat". One line shows the size before and after, and the next answer still knows what you were working on.
- With an engine that cannot compact, fill a chat close to its context size with talk the vault does not have, then compact. The harvest saves it, the handover names those notes, and the fresh conversation answers a question about that talk.
- Rename a chat's channel in Discord. Within a minute the Board shows the new name.
- In a chat, say "rename this chat to car". Its channel is #car at once, with no question, and the Board shows car. From General, ask to rename it to the name of another chat: it gets the next free number, and the reply says so. Ask to rename General: it says a General keeps its name.
- Ask a chat to delete itself and approve. The channel is gone and General says the chat is deleted.
- Ask for a delete and wait longer than the delete preview time. The buttons are gone, nothing is erased, and the preview says it expired.
- Ask for a delete, write in the chat, then approve within the hour. The whole chat is gone, the new messages too.
- Ask a chat with a day of new talk to harvest, then ask to delete it and approve while the harvest runs. The harvest stops, and the vault has no change from that chat.
- Make a new chat on a test machine where starting the agent fails. The chat says which step failed, with **Retry**. Fix the machine and press **Retry**: the same chat starts, with no new preview and no second channel.
- Set the compaction of a chat's preset to a small fixed size and fill the chat past that size. Write in the chat while it harvests and compacts: the card says it is compacting, and the answer comes after the compact.
- Archive a chat, then try to write in it as a person in Discord. Discord does not let you.
- Ask a chat to hand a long job to a worker and to run a council, then archive the chat. The worker and the seats stop, the archived line names them, and the Background tasks page shows them stopped.
- Delete a chat's channel in Discord. General shows **Reconnect** and **Delete**. Press **Reconnect**: a new channel with the same name appears, and the agent answers a question about the earlier talk.
- Delete a person's General channel in Discord. The Board shows **Reconnect** for it. Press it: General is back and answers.
- With a chat called Recipes, ask for a new chat called "recipes". The preview proposes Recipes 2. Ask to call it Soups instead: the same preview message now says Soups.
- With a chat called Recipes, make a channel called "🍲-recipes" by hand, then rename another chat's channel to "recipes". Both get a number, and General says so each time.
- Archive Recipes and ask for a new chat called Recipes: the preview proposes Recipes 2. Delete the archived Recipes and ask again: the preview keeps Recipes.
- On Telegram, with topics off for the bot, ask for a new chat: the reply says what to switch on and where, and no preview appears. Switch it on, ask again and approve: a topic with that name appears in the same bot chat, its agent answers there, and the General answers outside it.
- On Telegram, make a topic by hand and write in it: an agent answers, and the Board lists the chat. Rename the topic: the chat follows. Delete the topic and have its agent post: the General offers **Reconnect** and **Delete** once.
- Add 2 Discord people, each with their own server. Each General is #general in its own server, and the Board shows General with each person beside it.
- Add a Discord person whose server has its own #general. The install asks: answer n, and that channel is now general-old and a new #general is the General.

<details><summary>Retired rules</summary>

- A typed `/agent adopt` binds a channel, and the bot makes no channels → chats are made from General, and the bot makes the channel (6 Oct)
- A typed `/dispatch` starts a job in another chat → removed (6 Oct)
- Retire a chat → archive and delete only (10 Oct)
- A chat archives itself after a job, with the approving reaction → removed: a person archives in words, `CH13` (6 Nov)
- The approving reaction, ✅ on Discord and ❤ by default on Telegram, and the setting Approve on Telegram with → the Approve and Withdraw buttons, `CH04` `CH22` [`AP01`](212-approve.md) (8 Nov)
- Work approved before an archive keeps running, and its result waits for the reopen → an archive stops the agent and every job it started, `CH17` (7 Nov)
- A correction posts a new preview → the same preview is edited, `CH05` (7 Nov)
- A chat whose channel was deleted in Discord can only be deleted → reconnected or deleted, `CH30` `CH53` (7 Nov)
- The setting Read-only roles, none by default → an archived chat is read only for everyone but the bot, `CH11` (7 Nov)
- A delete preview waits with no time limit → it expires after the Delete preview time, `CH60` (7 Nov)
- 2 chats may have the same name → names are unique in the household, `CH54` (7 Nov)
- Any person in the household withdraws a preview → only the person who asked, `CH40` (6 Nov)
- "Active history" → history: there is one delete and it is full (6 Nov)
- Backup copies of a deleted chat expire after 30 days → keep every copy (2 Oct) → keep by count, [`BK12`](214-backup.md) (13 Oct)
- Agents archive and recreate broken chats → the person does it (4 Oct)
- The compaction setting "never" → "off": the engine's own compact still runs, `CH51` (6 Nov)
- Archive means something special on Telegram → the same as Discord, `CH18` (11 Oct)
- The request is the new chat's first message, handed over like a message the person sent → a labelled starting brief that authorises nothing, `CH07` `CH38` (20 Oct)
- Trimmed to behaviour: a correction edits the same preview and only the asker withdraws it → [`AP14`](212-approve.md) [`AP16`](212-approve.md), `CH05` `CH40`; the delete's Approve → `CH21`, `CH22`; an archived chat only under Archived on the Board → [`BD31`](218-the-board.md), `CH27`; an archived Telegram chat's one line → `CH18`, `CH19`; a channel not known to be made → nothing made twice, `CH61`, `CH12`, with the Look again after and Looks before asking settings; an agent never compacts on its own → `CH49`, `CH47`; how each engine compacts; the Board's Compact and Reopen confirmations (29 Nov)
- Compaction off by default, and only with the household's permission → at a fixed size of 200,000 tokens by default, or the room minus 10% on a smaller model, `CH49` (30 Nov)
- A deleted Archive category named as the cause → made again like a full one's successor; one hidden from the bot is named as hidden, `CH11` `CH15` `CH53` (5 Dec)
- A reopen or a delete Discord refused for good tried again each second → one line ends it: the chat stays archived, or is deleted with its channel left in Discord, `CH20` `CH25` (5 Dec)
- A channel a refused delete left in Discord came back as a new chat → never bound again, `CH25` (6 Dec)
- A compact by setting of a chat set to never harvest does not run, and a person's compact offers it a harvest → both compact with no harvest and no question, `CH43` `CH49` [`HV05`](104-harvest.md) (20 Dec)
- Channels a deleted Archive left with no category reopened their chats → they move into the Archive made again, `CH11` `CH14` (6 Dec)
- A full Chats refused new chats and reopens → Chats 2 and on; a deleted Chats named as the cause, `CH02` `CH20` (6 Dec)
- A refused rename back or a General's refused move out of Archive tried again at every channel read → one line ends it, `CH52` `CH32` (6 Dec)
- A deleted Chats named as the cause, with the install as its repair → made again like Archive, `CH02` `CH20` `CH53` (6 Dec)
- A hand-made channel's refused rename tried again at every channel read → one line ends it until the channel is renamed, `CH56` (6 Dec)
- A hand-made channel whose rename was refused stayed unbound after its name was freed → bound as it is, `CH56` (7 Dec)
- Each chat could override the household's compaction → each preset, and a chat follows its preset's, `CH49` [`EN03`](207-engines-and-presets.md) (22 Dec)
- A Chats 2 or Archive 2 deleted by hand stayed in the Hub's list → dropped once found, `CH02` `CH11` (7 Dec)
- Generals and open chats a deleted Chats left with no category stayed there → they move into the Chats made again, `CH02` (7 Dec)
- A channel the Hub put into Chats and a Chats deleted before the next channel read stayed with no category → the Chats is kept from the put, `CH02` (7 Dec)
- A channel the Hub did not make with a new person's General name could be bound as their General → it keeps its name, and the General takes the next free number, `CH58` [`IH26`](200-install-hub.md) (7 Dec)
- Each person's General named General {person}, private to its person and the bot even on a shared server → a Discord General is #general in the person's own server, and new chats and Generals get no permissions of their own, `CH58` `CH02` `CH53` `CH61` [`IH26`](200-install-hub.md) (14 Dec)
- A chat renamed only in Discord by hand → also in words, in any of the person's chats, `CH63` (21 Dec)
- A chat renamed only in words or by hand in Discord → also with **Rename** on its page on the Board and in the Mac app, `CH63` [`BD72`](218-the-board.md) (22 Dec)

- A compact posted its whole handover and its size as messages of their own, with a sound → one message with Show summary, silent when the setting asked for it, `CH45` `CH46` (29 Dec)
- New chats only on Discord, and a request from Telegram refused → on Telegram a chat is a topic of the private chat with the bot, `CH02` (2 Jan)

</details>
