// Page 203's lines (voice notes, photos, files a chat sends): part of the one text catalog (X18), kept in a file of their
// own so no source file of the catalog grows past what Bun caches beside it in the home.

import { board, cli, type Entry } from "./entry.ts";

export const VOICE_LINES = {
  // The status card while a message waits for its media (VN21), each a wait line of page 201's list (MS15).
  waitTranscribing: board("transcribing your voice note · {time}"),
  waitDownloading: board("downloading what you sent · {time}"),

  // Lines to the person in the chat.
  lineRecognizerFailed: board("Transcription is down. I try again every {wait} s."),
  lineRecognizerBack: board("Transcription works again. Voice notes waiting: {notes}."),
  lineNoWords: board("I heard no words in that voice note. Please type it."),
  lineVoiceWindow: board("Your voice note is still not transcribed after {hours} h. Type it if it is urgent."),
  lineLateWords: board("Your voice note from {time} is transcribed. It goes with your next message."),
  lineNoRecognizer: board("Voice notes are not set up yet. Please type it."),
  lineDownloadSlow: board("I cannot download {kind} yet ({cause}). Still trying."),
  lineTooBig: board("{kind} is over {mb} MB, too big for a bot on {platform}. Send a smaller one or a link."),
  lineInParts: board("{name} is {mb} MB, too big for {platform}, so it comes in {parts} parts. Open the first one to join them."),

  // What the agent reads.
  agentVoiceWords: board("[the voice note's words, recognized from speech, so they may hold mistakes] {words}"),
  agentWordsComing: board("[voice note, words not ready yet. They come with a later message.] {words}"),
  agentWordsGap: board("[... {gap} s not transcribed]"),
  agentNoWords: board("[the voice note holds no words that could be made out]"),
  agentNotTranscribed: board("[voice notes are not transcribed in this household, so it has no words]"),
  agentLateWords: board("[the words of the voice note {name} from {time}, transcribed late, recognized from speech so they may hold mistakes] {words}"),
  agentFileDeleted: board("[{kind} {name} was deleted, with its words, after the days the delete setting keeps them]"),
  agentFileTooBig: board("[{kind} {name} is too big for {platform} to let the bot fetch it]"),
  agentImageSeen: board("[what the photo shows, as the image reader described it] {description}"),
  readerUnknown: board("the image reader {reader} is not one of the presets"),
  readerNoImages: board("the image reader {reader} is a preset whose model does not see images"),
  readerWaiting: board("The image reader is waiting for its login or usage allowance. Your message is kept and will continue when the reader can run."),
  readerNothing: board("it said nothing"),
  turnReaderFailed: board("the image reader could not read the photo: {reason}"),
  readerPrompt: board("Describe what this photo shows, in plain words, for someone who cannot see it. Answer with the description only. The photo: {path}"),

  // The Board.
  recognizerFailedWhat: board("Voice transcription has failed for {age}."),
  recognizerFailedTodo: board("Check that the recognizer runs and can be reached, and its key if it has one. Voice notes are kept and tried again by themselves."),
  recognizerCause: board("Last answer: {cause}"),
  lostWhat: board("A lost message: {kind} from {person} in {chat} never reached the agent: it was {how}."),
  lostNotTranscribed: board("not transcribed"),
  lostNotDownloaded: board("not downloaded"),
  lostTodo: board("Ask the person to send it again. The warning stays until the media is fetched or you press Seen."),
  lostCause: board("Last try: {cause}"),
  chatDownloadsHeading: board("Downloads still being tried"),
  chatNoDownloads: board("Nothing is being downloaded for this chat."),
  stillDownloading: board("Still downloading: {kind} from {time}, {tries} tries, last: {cause}."),
  causeTimedOut: board("no answer within {wait} s"),
  causeStopped: board("stopped before it started"),
  causeUnknown: board("no cause recorded"),
  jobVoice: board("a voice note's transcription"),
  copyLinked: board("the destination is a link, so the file was not saved"),
  copyNoSpace: board("the destination has no free space"),
  copyDenied: board("the destination does not allow writing"),
  copyUnavailable: board("the other machine did not supply the file"),
  copyFailed: board("the file could not be copied"),
  causeBehindLink: board("{path} is behind a link, so nothing was saved there"),
  causeReadBehindLink: board("{path} is behind a link, so it was not read"),
  causeNoFakeDeepgram: board("this test names no fake Deepgram on this machine, so nothing was sent"),
  causeNoKey: board("the recognizer's key is missing from the Hub's keys"),
  causeNoTranscript: board("the recognizer's answer holds no words where its API puts them"),
  causeNoFfmpeg: board("ffmpeg, which cuts voice notes into pieces, is not on this machine"),

  // Settings (VN03 VN04 VN05 VN08 VN11 VN20 VN33).
  settingRecognizer: board("Voice notes to text"),
  settingRecognizerAbout: board("What writes out voice notes: none, parakeet on the main machine, or deepgram, a paid online service with its own key"),
  settingRecognizerModel: board("Voice model"),
  settingRecognizerModelAbout: board("The voice service's model; empty takes its own default"),
  settingPieceLength: board("Voice note piece length"),
  settingPieceLengthAbout: board("How long, in seconds, one piece of a voice note is. 0 seconds sends the whole note."),
  settingRetryWait: board("Voice note retry wait"),
  settingRetryWaitAbout: board("How long, in minutes, a failed voice note waits before the next try, and the longest wait between two downloads."),
  settingRetryWindow: board("Voice note retry notice"),
  settingRetryWindowAbout: board("After how many hours the Hub tells the person once that a voice note is still not written out or a file still not downloaded. The tries go on after it"),
  settingImageReader: board("Photo reader"),
  settingImageReaderAbout: board("The preset that reads photos for a chat whose own model cannot see images; empty takes the cheapest preset that sees images"),
  settingImageReaderInvalid: board("Not valid: {why}. Until this is fixed, photos in chats whose model cannot see images get no answer"),
  settingDeleteAfter: board("Stored files"),
  settingDeleteAfterAbout: board("After how many days stored voice notes, their words and received files are deleted, counted from when the chat has read them. 0 days keeps them for good."),
  badDays: board("needs whole days, from {min} to {max} days"),

  // The Hub's MCP tool that sends a file (VN26).
  mcpSendFileAbout: board("Send a file to the person in this chat: a photo, a PDF, anything you made or found. It goes out attached to your answer. Any file on this machine works: give its full path."),
  mcpSendFilePath: board("The file's full path."),
  mcpSendMissing: board("There is no file at that path [SEND_MISSING]."),
  mcpSendStored: board("{name} is stored and goes out with your answer."),
  mcpSendFailed: board("The file could not be stored [SEND_FAILED]."),

  // The install's voice part (VN04).
  installVoiceAsk: cli("install: voice notes are transcribed by one recognizer for the household. Set one up now? Answer parakeet (runs on this machine), deepgram (a paid cloud service), or no:"),
  installVoiceNone: cli("install: no recognizer was set up. Voice notes ask the person to type. Run the voice stage later to set one up."),
  installVoiceCommands: cli("install: the commands that set up {recognizer} on this machine:"),
  installVoiceRunAsk: cli("install: run these commands now? (y/n)"),
  installVoiceNotRun: cli("install: {recognizer} was not set up, and nothing was changed for it."),
  installVoiceKeyAsk: cli("install: paste the Deepgram key; it is kept in the Hub's keys folder, readable by this account only:"),
  installVoiceNoKey: cli("install: no key was given, so Deepgram was not set up."),
  installVoiceSet: cli("install: voice notes are transcribed by {recognizer} now."),
  installVoiceSame: cli("install: voice notes are already transcribed by {recognizer}."),
  installVoiceBehindLink: cli("install: {path} is behind a link, so voice notes were not set up."),
  installVoicePart: cli("the voice part"),
} as const satisfies Record<string, Entry>;
