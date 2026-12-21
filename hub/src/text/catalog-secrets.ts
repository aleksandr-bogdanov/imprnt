import { board, cli } from "./entry.ts";

// The catalog's lines of page 219's secrets (SE01 to SE21): part of the one text catalog, which spreads them into its
// own (X18).

export const SECRET_LINES = {
  // The Board's list (SE12 SE13 SE15), and page 219's table of lines verbatim.
  secretsNone: board("No keys or logins yet"),
  secretRowHead: board("{name} · {owner} · on {holder}"),
  secretSetBy: board("Set {time} by {who}"),
  secretSetOnBoard: board("Set {time} on the Board"),
  secretNotSet: board("Not set"),
  secretUsedBy: board("Used by {users}"),
  buttonShow: board("Show"),
  buttonSecretSet: board("Save"),
  buttonSecretChange: board("Change"),
  buttonSecretRemove: board("Remove"),
  secretValueLabel: board("Value"),
  secretShownLabel: board("{secret}: {value}"),
  secretBeforeRemove: board("{secret} is still used by {users}. They stop working until it is set again."),
  // The retire's own line, then what only a provider can end (SE16).
  retiredAndAfter: board("{retired} {after}"),
  secretAfterRetire: board("{machine} is retired, and its secrets are removed. Only the provider can end these, which it held: {secrets}."),
  // The warning's two halves on the Board, which read as the one line; the line in each person's General (SE20).
  secretGoneWhat: board("{machine} was retired as lost and held {secrets}."),
  secretGoneTodo: board("Whoever has it may use them: {todo}."),
  lineSecretsGone: board("{machine} was retired as lost and held {secrets}. Whoever has it may use them: {todo}."),
  typeSecretsGone: board("A lost machine held keys or logins"),
  // The warning's two halves on the Board after a whole restore, which read as the one line (SE18).
  secretRestoredWhat: board("{n} secrets are not set after the restore: {secrets}."),
  secretRestoredTodo: board("Set them under Settings, Keys and logins."),
  secretNotSetWhat: board("{part} needs {secret}, which is not set."),
  secretNotSetTodo: board("Set it under Settings, Keys and logins."),
  secretUnreadableWhat: board("{secret} on {machine} cannot be read: {why}."),
  secretUnreadableTodo: board("Set it again under Settings, Keys and logins."),
  // An added machine started after its retire: what it held is ended, and it runs no chats (SE16).
  chatsRetired: cli("This machine is retired: it ended the secrets it held, and runs no chats."),
  chatsRetireUnfinished: cli("This machine is retired, and could not end every secret it held: {why}. It keeps its key, so its next start tries again."),
  secretSignOutFailed: board("the {engine} sign-out did not finish"),
  whySecretsLeft: board("a value of its store could not be removed"),
  // A chat's ask for a value, and the line once Show is pressed (SE13).
  secretAsked: board("{secret}:"),
  secretShown: board("{secret}: {value}"),
  // Saying what a press did.
  secretSaved: board("Saved {secret}"),
  secretRemoved: board("Removed {secret}"),
  secretEmpty: board("Paste the value first"),
  secretUnknown: board("No such key or login"),
  secretCannotShow: board("{secret} has no value the Hub can show."),

  // Each secret by what it is for (SE01 SE02).
  secretBot: board("the {app} bot token"),
  secretKey: board("the {key} key"),
  secretToolKey: board("the {tool} key"),
  secretToolLogin: board("the {tool} login"),
  secretPlanLogin: board("the {engine} plan login"),
  secretPassword: board("the database password"),
  secretAdminPassword: board("the database administrator password"),
  secretMachineKey: board("the vault copies key"),
  secretPasswordOf: board("{machine}'s database password"),
  secretSignIn: board("the {tool} sign-in in progress"),
  secretCode: board("the code pasted for the {engine} login"),
  secretBackupKey: board("the {archive} backup key"),
  secretBackupLogin: board("the backup destination's login"),
  secretRecoveryFile: board("the recovery file"),
  // Each secret by its name as it stands alone, as a row's or a table cell's title (SE12); a key and a plan login take
  // the name Status gives the provider they pay.
  secretBotName: board("{app} bot token"),
  secretToolKeyName: board("{tool} key"),
  secretToolLoginName: board("{tool} login"),
  secretPlanLoginName: board("{plan} login"),
  secretPasswordName: board("Database password"),
  secretAdminPasswordName: board("Database administrator password"),
  secretMachineKeyName: board("Vault copies key"),
  secretSignInName: board("{tool} sign-in in progress"),
  secretCodeName: board("Code pasted for the {plan} login"),
  secretBackupKeyNotesName: board("Notes backup key"),
  secretBackupKeyChatsName: board("Chats backup key"),
  secretBackupLoginName: board("Backup destination's login"),
  secretRecoveryFileName: board("Recovery file"),
  secretOwnerHousehold: board("Household"),
  secretOwnerEveryone: board("Everyone"),
  // Who set it, when not typed on the Board (SE12).
  secretByInstall: board("the install"),
  secretByJoin: board("the machine's join"),
  secretBySignIn: board("the tool's sign-in"),
  // What uses it (SE12 SE15).
  partChatApp: board("the {app} chats"),
  partVoiceNotes: board("voice notes"),
  partHubPrograms: board("the Hub's programs on {machine}"),
  partNothing: board("Nothing yet"),
  partSeat: board("seat {seat} of the council {label}"),
  partBackup: board("the backups on {machine}"),
  // Why a held value cannot be read (SE19).
  whySecretMissing: board("its file is not there"),
  whySecretLink: board("its file is behind a link"),
  whySecretUnreadable: board("its file cannot be read"),
  // What to do once a machine that held a secret is gone (SE20).
  goneTodoKey: board("replace {secret} at its provider"),
  goneTodoLogin: board("sign {secret} out at its provider"),
  goneTodoEnded: board("the Hub already ended {secrets}"),
  goneTodoBackupKeys: board("make new backup keys"),
  // The Hub's MCP tool for a value a person asks to see (SE13 SE08).
  mcpSecretAbout: board("Posts a Show button for one secret from the Hub's list, which a person presses to see its value in this chat. It never gives you the value, and it sets, lists or removes nothing."),
  mcpSecretShow: board("The secret to show, as the Board's list names it, such as \"the openrouter key\"."),
  mcpSecretPosted: board("A Show button for {secret} is in the chat. The value shows only when a person presses it, and you never get it."),
  mcpSecretUnknown: board("There is no key or login called {secret}. Settings, Keys and logins on the Board lists them."),
  mcpSecretNoChat: board("Show works only in a chat."),
} as const;
