# Voice notes and photos

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- A voice note, photo or file is **saved on the Hub with its message** before anything else. Everything the platform still serves is kept: a file the platform refuses or no longer serves is named to the person once, and a file that does not download **never holds up the chat**. `VN01`
- A **voice note**, recorded in the chat app, reaches the chat's agent **as its words**, marked as a voice note. An **audio file** sent as a file, such as an MP3, is a file like any other and is not transcribed. One **recognizer** converts speech to text for the whole household. `VN02` `VN03` `VN30`
- A long note is cut into **pieces**, so a small machine can transcribe it. `VN05`
- **If** the recognizer fails, the person learns it **immediately**, and a warning appears on the Board. `VN07` `VN09`
- A download **keeps trying while the platform serves the file**, and transcription **retries by itself** while the recognizer is down. A voice note **never holds the chat** while the recognizer is down: the message goes on and its words follow with the next message. After the **retry window** (24 hours by default, set on the Board) the person is told once. A voice note's audio is **kept**. `VN11` `VN16` `VN36`
- A chat can **send a file back**: a photo, a PDF, anything it made or found. It arrives attached to its answer. `VN26`

Words on this page:
- **Recognizer**: the program that converts speech to text. It runs on the household's own machines, or as a paid cloud service.
- **Piece**: one part of a long voice note, sent to the recognizer on its own.
- **Report a late file after**: how long the Hub keeps retrying a voice note's transcription before it asks the person to type it.
- **Lost message**: a voice note or file that never reached the agent.

```mermaid
flowchart TD
  VN01["`**Saved** with the message`"] --> VN13{"`Is it a **photo or a file**, an audio file included?`"}
  VN13 -- yes --> VN17q{"`Is it over the **platform's limit** for a bot?`"}
  VN17q -- yes --> VN17["`**Told immediately**: the platform does not let the bot fetch it`"]
  VN17q -- no --> VN16d{"`Did the **download** work?`"}
  VN16d -- yes --> VN13b["`The agent gets the **file** with its message`"]
  VN16d -- no --> VN01q{"`Has the **file wait** passed?`"}
  VN01q -- no --> VN16r["`**Retries**`"] --> VN16d
  VN01q -- yes --> VN01b["`The message **goes on without it**, marked as missing it. **1 line**: still trying. The Board shows the download`"] --> VN16c{"`Did a **later try** work?`"}
  VN16c -- yes --> VN34f["`**1 line**: it arrived. It goes with the person's **next message**`"]
  VN16c -- no --> VN16{"`Has the **retry window** passed?`"}
  VN16 -- no --> VN16t["`**Retries**, at most 1 retry wait apart`"] --> VN16c
  VN16 -- yes --> VN16b["`Tells the person **once**, and **keeps trying**. Board: **a lost message**`"] --> VN16t
  VN13 -- "no, a voice note from the app" --> VN23{"`Is a **recognizer** set?`"}
  VN23 -- no --> VN23b["`Asks to **type it**`"]
  VN23 -- yes --> VN36q{"`Did transcription **start** within the **file wait**?`"}
  VN36q -- no --> VN36
  VN36q -- yes --> VN05["`**Pieces** go to the recognizer`"]
  VN05 --> VN07{"`Does the recognizer **answer**, with one immediate retry on the first timeout?`"}
  VN07 -- no --> VN07b["`The person is **told immediately**. A warning appears on the Board`"] --> VN36["`The message **goes on**, marked as a voice note whose **words are coming**, with the words so far. Later messages go`"] --> VN08["`Tries again after the **retry wait**`"] --> VN11{"`Has the **retry window** passed?`"}
  VN11 -- no --> VN05
  VN11 -- yes --> VN11b["`Asks **once** to type it. Board: **a lost message**. **Keeps trying**`"] --> VN05
  VN07 -- yes --> VN10{"`Does the note hold **any words**?`"}
  VN10 -- no --> VN10b["`Asks **immediately** to type it. **No retry**`"]
  VN10 -- yes --> VN02q{"`Is its message **still waiting** for the words?`"}
  VN02q -- yes --> VN02["`The agent gets the **words**`"]
  VN02q -- no --> VN34["`**1 line**: the words are ready. They go with the person's **next message**`"]
```

> [!warning] Not true yet
> - `VN01` `VN02` `VN04` `VN07` `VN11` `VN16` `VN17` `VN18` `VN19` `VN24` `VN30`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - Table rows or settings marked for `VN09` are not yet verified in full.

## Where does it live, and how do I start it?

- **The Hub** owns all of it: it saves the bytes, runs the recognizer, retries, and warns.
- **The way in** is a voice note, photo or file in a chat on Discord or Telegram. Nothing needs to be typed.
- **The installer** offers voice as an optional part. It sets up the local recognizer, or a cloud one with its key.
- **The way out** is one Hub tool, **send a file**: the chat's agent names a file and it goes out with the answer. ✅ `VN26`

## What happens to a voice note?

- **When** a voice note or file arrives, the Hub saves its bytes with the message before anything else. A file that does not download in time follows [`MS30`](201-message.md). ⚠️ `VN01`
- Only a **voice note recorded in the chat app** is transcribed. An audio file sent as a file is handled as a file. ⚠️ `VN30`
- Voice notes are kept **per person**, each in its own folder, and each file is named by its **time** and its chat, so one person's notes never mix with another's. Its **words are kept beside it** in a text file of the same name. ✅ `VN31`
- Stored audio and files are kept **until the household says otherwise**: a setting deletes them after a set time, and it is **never** by default. The time counts **only from when the chat has read the file**: the answer to the message that carried it is stored. So a chat on a sleeping machine never loses a file it has not seen. ✅ `VN33`
- The agent sees a voice note **only once its words exist**, unless the message went on without them (`VN36`). It gets the place of the audio file, then the words, **marked as a voice note's words**, so it knows the text was spoken and may hold recognition mistakes. ⚠️ `VN02`
- **One recognizer** serves the whole household. Nobody is asked for consent. ✅ `VN03`
- The recognizer runs on the household's machines (**Parakeet** by default, installed by the installer) or as a cloud service. **Deepgram** is supported out of the box. Its provider and model are settings. On Linux the installer's ffmpeg command needs sudo: it runs on the person's terminal, and without one the voice part refuses before asking and names it to run by hand ([`IH24`](200-install-hub.md)). ⚠️ `VN04`
- A note longer than the **piece length** (60 s by default) is cut into pieces at the quietest moment. A piece length of 0 sends the whole note in one piece. ✅ `VN05`
- While it transcribes, the status card says **"transcribing your voice note"**. While it downloads, **"downloading what you sent"**. A reply waiting on its original's media shows the same reason, including a later reply whose original media was already marked missing. Media already marked missing shows this reason only through the waiting message's own **File wait** ([`MS30`](201-message.md)); after it, the message goes on without that media, and its card names what holds it now. ✅ `VN21`
- With no recognizer set, a voice note gets a line that asks the person to type it. ✅ `VN23`
- **Deepgram set with no key** stops no voice note: Parakeet transcribes them where it is installed, until the key is there. Where it is not, each note waits and is tried again as after any failure (`VN07`). The setting's row says which of the two happens and leads to the key. A recognizer set without what it needs always says so on its row. ✅ `VN04`
- A **model** belongs to one recognizer: setting another recognizer goes back to its default model. The models offered are those Deepgram lists for recorded audio, and any other may be typed. Deepgram's default model is asked for mixed languages, since it hears English alone otherwise. ✅ `VN04`
- **When** a voice note's words are ready, the Hub writes a **stamp**, beside the 5 stamps of the page [`MS`](201-message.md). The dashboards work out how long it took ([`MS06`](201-message.md)). ⚠️ `VN24`

## What if the recognizer fails?

- Each piece gets **15 seconds to start** plus its playing time. The first timeout of a note gets **one immediate retry**. If the recognizer still does not answer or reports a failure, the person gets **one line immediately**. The note is kept. ⚠️ `VN07`
- **While** the recognizer works normally, a voice note **keeps its turn**: later messages wait for its words. **If** the recognizer does not answer, or transcription has not started when the **file wait** ([`MS30`](201-message.md)) passes after the audio arrived, the message **goes on** to the agent, marked as a voice note whose **words are coming**, with the words so far. Later messages go on behind it. A voice note never holds the chat for the retry window. ✅ `VN36`
- The Hub tries again **by itself** after each **retry wait** (5 minutes by default), for as long as the recognizer fails. There is no retry button. **When** it works again, the person gets one line with the count of waiting notes. ✅ `VN08`
- **While** it fails, the Board warns **"Voice transcription has failed for {age}"**. ✅ `VN09`
- **If** a note holds no words, the person is asked immediately to type it. **No retry**: the recognizer worked and heard nothing. ✅ `VN10`
- **When** the retry window passes, the **person gets a line once**: the note is saved and the Hub keeps trying, or they can type it. The **audio stays** on the Hub and the **tries go on**, like a download, while the recognizer fails. ⚠️ `VN11`
- **When** the words are ready after the message went on (`VN36`), they are not sent to the chat on their own: they go with the person's **next message** in that chat, as a late file does ([`MS30`](201-message.md)), and 1 line tells the person. Completed words stay live until that deferred delivery; a backup does not remove them while they wait. ✅ `VN34`

## What happens to a photo or a file?

- The agent gets a photo, file, video or sticker **as a file on its own machine**. Its message names the file. ✅ `VN13`
- A file keeps its **original name and attributes**. The Hub puts it in a folder named by the time it arrived, and never renames or changes the file. ✅ `VN32`
- A failed download is **tried again with no end**, at most one **retry wait** apart. **When** the retry window passes, the person is told **once** that the Hub keeps trying, or they can send it again. ⚠️ `VN16`
- The Hub sets **no size limit** of its own. A file over a **platform's limit** for a bot, such as Telegram's 20 MB, gets a line immediately that names that limit. No retry. ⚠️ `VN17`
- A Telegram album is one message with every photo in it. ✅ `VN22`
- A photo is read by the **chat's own model** when that model can see images. Only for a model that cannot, an **image reader** set on the Board reads it. The reader starts with **no MCP servers**, so it cannot reach Core, the Hub's tools or the person's own tools. It keeps its engine's own file, shell and web tools, which can read the vault's files by path like any chat turn's. ✅ `VN20`

## Can a chat send me a file?

- **Yes.** The agent calls the Hub tool **send a file** with the file's place, and the file arrives in the same chat, attached to its answer, whichever machine the chat runs on. Photos, including WebP, show as pictures when they fit the platform's photo limits; other files and pictures outside those limits show as attachments. It is stored with the answer before it is posted ([`X14`](000-everywhere.md)) and tried again like any answer ([`MS20`](201-message.md)). ✅ `VN26`
- A file too big for the platform (10 MB on Discord's free tier, 50 MB on Telegram) is sent as an **archive in parts**, each under the limit, with a line that says how to join them. ✅ `VN28`

## What does the Board show?

- A voice note or file that **never reached the agent** is a warning: **"A lost message"**, one card each. ⚠️ `VN18`
- A lost message ends only when its own media arrives. **Seen** hides its warning until the next retry fails, and then the warning is back. Time ends nothing: [`X06`](000-everywhere.md). ⚠️ `VN19`
- **While** a file is still being tried after its message went on without it, the Board shows the download under its chat, with its age and the last cause, until it arrives. After the retry window it is also a lost message. This includes a copy still needed on an added machine after the main machine saved the file. Copy failures show a fixed cause without paths or raw system errors. ✅ `VN35`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Card, transcribing | transcribing voice message · {time} | `VN21` |
| Card, downloading | downloading attachment · {time} | `VN21` |
| Recognizer fails | Transcription is down. I try again every {n} s. | `VN07` |
| To the agent, words coming ✅ | [voice note, words not ready yet. They come with a later message.] {words so far} | `VN36` |
| Recognizer works again | Transcription works again. Voice notes waiting: {count}. | `VN08` |
| No words in the note | I heard no words in that voice note. Please type it. | `VN10` |
| Voice window over ⚠️ | Your voice note is still not transcribed after {hours} h. Type it if it is urgent. | `VN11` |
| Late words ✅ | Your voice note from {time} is transcribed. It goes with your next message. | `VN34` |
| Words missing in the middle (to the agent) | [... {seconds} s not transcribed] | `VN11` |
| No recognizer | Voice notes are not set up yet. Please type it. | `VN23` |
| Download slow | I cannot download {kind} yet ({cause}). Still trying. | `VN16` |
| Too large | {kind} is over {mb} MB, too big for a bot on {platform}. Send a smaller one or a link. | `VN17` |
| A file too big to send ✅ | {name} is {mb} MB, too big for {platform}, so it comes in {n} parts. Open the first one to join them. | `VN28` |
| Board, recognizer ⚠️ | Voice transcription has failed for {age}; check its unit | `VN09` |
| Board, lost message ⚠️ | **A lost message**: A voice note or attachment never reached the agent: it was not transcribed or not downloaded. Ask them to send the message again. This warning clears once the attachment downloads or you select Seen. | `VN18` |
| Board, download still trying ✅ | Still downloading: {kind} from {time}, {attempts} tries, last: {cause}. | `VN35` |

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Turn voice messages into text | Which recognizer the household uses: its provider, model and, for a cloud one, its key. | none: voice notes are not transcribed, and the person is asked to type | Board, set by the installer |
| Transcription model ✅ | Which of the recognizer's models transcribes (`VN04`). | the recognizer's own default: nova-3 for Deepgram | Board |
| Split long voice messages every | How long one piece of a voice note is. 0 sends the whole note. | 60 s | Board |
| Retry transcription after | How long a failed voice note waits before the next try, and the longest wait between two downloads. | 5 minutes | Board |
| Report a late file after | When the Hub tells the person once that a voice note is still not transcribed or a file is still not downloaded. The tries go on after it. | 24 hours | Board |
| Describe photos with ✅ | The preset that looks at a photo and describes it in words, only for a chat whose own model cannot see images (`VN20`); a model that can see always gets the photo itself. Shown only while some preset cannot see images. | the household's cheapest model that sees images | Board |
| Keep received files for ✅ | When stored voice notes, their words and received files are deleted, counted from when the chat has read them (`VN33`). | never | Board |
| Transcribe limit | How long a person waits for a voice note's words before the status card says so. | 120 s | each person, Board |

## Acceptance tests

The build turns each of these into an automated test.

- Send a **2-minute voice note**: the card says it transcribes, then the chat answers what you said.
- Send a **photo** and ask what is on it: the answer describes the photo.
- Send a **voice note of silence**: the chat asks you immediately to type it.
- Ask a chat to **send you a photo you sent it earlier**: it arrives in the chat as a picture. 🔲
- **Stop the recognizer** and send a voice note, then a text: the person is told, the Board warns, and the text is answered without waiting for the window. Start the recognizer again: the words reach the chat with the next message, with no button pressed.
- **Stop the recognizer past the retry window**, then start it: the words arrive, 1 line says so, and the agent gets them with the next message.
- **Set delete after to 1 day**, put the chat's machine to sleep, send a photo, wake it 2 days later: the chat still gets the photo.
- **Block a photo's download** and send it: after 60 s the message goes on, the Board shows the download, and the next message is answered.

<details><summary>Retired rules</summary>

- **Seen** ends a lost message → Seen hides the warning until the next failed retry, `VN19` (7 Nov)
- Voice notes and photos given up after a fixed 24 hours → a Board setting, 24 hours by default (8 Oct)
- The Hub records how long each transcription took → a stamp, the dashboards compute the time, `VN24` (6 Nov)
- Lost messages older than 2 weeks share one card per chat → one card each, always, `VN25` (6 Nov)
- The Hub's own 20 MB size limit → only the platforms' limits, `VN17` (6 Nov)
- A file too big to send stays on the Hub → sent as an archive in parts, `VN28` (6 Nov)
- Give-up window, after which downloads stop → retry window, downloads never stop, `VN11` `VN16` (6 Nov)
- A message waits for its files before the next one is read → it waits at most the file wait, `VN01` (7 Nov)
- A voice note waits for its words until the retry window passes → it goes on when the recognizer is down, its words follow with the next message, `VN11` `VN36` (7 Nov)
- Transcription tries stop after the retry window → they go on while the recognizer fails, no retry button, `VN11` `VN12` (7 Nov)
- Stored files deleted a set time after they arrived → after the chat has read them, `VN33` (7 Nov)
- Trimmed to behaviour: each try starting at the first unfinished piece and the Piece time limit, `VN06`; the first download wait and its doubling → `VN16`, `VN15`; the audio kept and the tries going on after the window → `VN11`, `VN12`; a sent file stored before posting and tried again → `VN26` with [`X14`](000-everywhere.md) and [`MS20`](201-message.md), `VN27` `VN29`; the "Marked as seen" line; the File wait row → [`MS30`](201-message.md) (29 Nov)

</details>
