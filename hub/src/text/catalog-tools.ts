import { board, cli, gap, type Entry } from "./entry.ts";

// The catalog's lines of page 208's tool logins (LG29 to LG42) and X43: part of the one text catalog, which spreads
// them into its own (X18).

export const TOOL_LINES = {
  // Page 208's lines in General (LG34 LG36).
  lineToolBroken: board("{tool} needs a new login, so your chats work without it for now. Open {link} and sign in. The link works for 15 minutes."),
  lineToolMissing: board("{tool} has no login yet. Open {link} and sign in. The link works for 15 minutes."),
  lineToolBack: board("{tool} is signed in again. Every chat has it."),
  // With the answer of a turn that asked for a broken tool (LG42).
  lineToolAsked: board("{tool} needs a new login. Open {link} and sign in. The link works for 15 minutes."),
  typeToolBroken: board("A tool needs a new login"),
  typeToolMissing: board("A tool has no login yet"),
  typeToolBack: board("A tool is signed in again"),
  // What the agent reads when the proxy cannot reach a tool (LG29 LG35 X43).
  toolNotYours: board("{tool} only works for the owner of this chat. Because someone else sent this message, it cannot be used right now."),
  toolNeedsLogin: board("{tool} is signed out and cannot be used right now. A sign-in link has been sent to the user."),
  toolNoKey: board("{tool} needs an API key, and none is set in Board yet."),
  toolUnreachable: board("{tool} could not be reached: {why}"),
  toolNotSetUp: board("{tool} is not set up for this person."),
  // The one tool a list offers while a tool has no working login and none of its tools is known yet (LG42).
  toolPlaceholder: board("{tool} is signed out right now. Call this to send the user a sign-in link."),
  // A person's server that carries a key or token in its own settings (LG33 X43).
  mcpInlineCredential: board("the tool server {name} for {person} has an API key or token in its settings; add it as a tool on the Board instead so the Hub can manage its sign-in"),
  // The Settings page's Tool form (LG30 LG33).
  toolSettingsHeading: board("Tools"),
  toolSettingsAbout: board("Connect external services, like a calendar, to {person}'s chats"),
  toolEntry: board("{tool}, {url}"),
  toolFormName: board("Name"),
  toolFormUrl: board("Address"),
  toolFormHow: board("Access"),
  toolFormSignIn: board("Account sign-in"),
  toolFormKey: board("API key"),
  toolFormNeither: board("None"),
  toolFormClientId: board("Client ID"),
  toolFormScopes: board("Scopes"),
  // The Board's rows (LG38 LG41 LG33).
  toolsHeading: board("Tool accounts"),
  toolRowHead: board("{tool}: "),
  toolRowWorks: board("Signed in, renewed {time}"),
  toolRowBroken: board("Signed out since {time}"),
  toolRowWaiting: board("Waiting for sign-in"),
  toolAccount: board("Signed in as {account}"),
  toolAccountUnknown: board("Unknown account"),
  toolKeySet: board("Key set {time}"),
  toolKeyNone: board("No key set"),
  toolKeyLabel: board("API key"),
  buttonToolLogIn: board("Sign in"),
  buttonToolCancel: board("Cancel"),
  buttonToolChange: board("Change account"),
  buttonToolKey: board("Save key"),
  toolOpenLink: board("Open sign-in page"),
  toolKeySaved: board("Key saved. Chats will use it next time"),
  toolCancelled: board("Sign-in cancelled"),
  toolNotOpen: board("That sign-in link has expired. Select Sign in to start again"),
  toolSignInFailed: board("Could not start sign-in: {why}"),
  // The page the browser comes back to (LG30).
  toolSignedIn: board("{tool} is signed in. You can close this page."),
  toolLinkExpired: board("This sign-in link has expired. Ask a chat to use {tool}, or press Sign in on the Board, for a new one."),
  toolSignInRefused: board("{tool} refused the sign-in: {why}"),
  // Why a sign-in or a renewal did not work.
  toolWhyNoMetadata: board("the tool did not provide a sign-in address"),
  toolWhyNoRegistration: board("the tool's server does not accept new clients, and no client ID is set"),
  toolWhyNotItself: board("the tool's sign-in details point to a different address"),
  toolWhyNotHttps: board("the tool's sign-in server does not use a secure connection"),
  toolWhyAnswer: board("the server returned {status}"),
  jobHttpsCertificate: board("Refreshing tool sign-in certificate"),
  toolHttpsPermission: gap("Tool sign-in needs certificate access. Run sudo tailscale set --operator={account} on the main machine. The Board cannot do this yet"),
  installTailscaleOperatorFailed: cli("install: could not give the Hub account Tailscale operator access; run the install again and allow the administrator password prompt."),
  toolHttpsDisabled: gap("Tool sign-in needs Tailscale HTTPS. Turn on HTTPS Certificates on the DNS page of the Tailscale admin console. Board has no button for this"),
  toolHttpsUnavailable: gap("Tool sign-in cannot reach its secure return address. Check Tailscale on the main machine. Board has no button for this"),
  toolWhyNetwork: board("the server did not respond"),
  toolWhyCancelled: board("it was cancelled while it was being prepared"),
  // The Board's warning while a tool login is broken (LG34 LG36).
  toolBrokenWhat: board("{person}'s {tool} is signed out."),
  toolBrokenTodo: board("Have {person} open the link in General, or click Sign in on {person}'s page in Settings, People."),
} as const satisfies Record<string, Entry>;
