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
  toolNotYours: board("{tool} acts only for the person whose chat this is, and this turn was started by someone else, so it is not used here."),
  toolNeedsLogin: board("{tool} has no working login right now, so it cannot be used. The person gets a link to sign in again."),
  toolNoKey: board("{tool} takes a key, and none is set on the Board yet."),
  toolUnreachable: board("{tool} could not be reached: {why}"),
  toolNotSetUp: board("{tool} is not one of this person's tools that the Hub signs in."),
  // The one tool a list offers while a tool has no working login and none of its tools is known yet (LG42).
  toolPlaceholder: board("{tool} has no working login right now. Call this to get the person a link to sign in."),
  // A person's server that carries a key or token in its own settings (LG33 X43).
  mcpInlineCredential: board("the MCP server {name} of {person} carries a key or token in its settings; add it as a tool on the Board, which keeps its key or sign-in"),
  // The Settings page's Tool form (LG30 LG33).
  toolSettingsHeading: board("Tools"),
  toolSettingsAbout: board("A tool a person's chats use: its address, and whether it signs in or takes a key. A tool that signs in may name a client ID and scopes its sign-in server wants."),
  toolEntry: board("{person}, {tool}: {url} · {how}"),
  toolFormName: board("Name"),
  toolFormUrl: board("Address"),
  toolFormHow: board("How it signs in"),
  toolFormSignIn: board("signing in"),
  toolFormKey: board("a key"),
  toolFormNeither: board("neither"),
  toolFormClientId: board("Client ID (optional)"),
  toolFormScopes: board("Scopes (optional)"),
  // The Board's rows (LG38 LG41 LG33).
  toolsHeading: board("Tool logins"),
  toolsNone: board("No person has a tool that signs in or takes a key."),
  toolRowHead: board("{person}, {tool}: "),
  toolRowWorks: board("signed in, renewed {time}"),
  toolRowBroken: board("needs a login since {time}"),
  toolRowWaiting: board("waiting for your sign-in"),
  toolRowNone: board("Log in"),
  toolAccount: board("signed in as {account}"),
  toolAccountUnknown: board("account not known"),
  toolKeySet: board("key set {time}"),
  toolKeyNone: board("no key yet"),
  toolKeyLabel: board("Key"),
  buttonToolLogIn: board("Log in"),
  buttonToolCancel: board("Cancel"),
  buttonToolChange: board("Change"),
  buttonToolKey: board("Save the key"),
  toolOpenLink: board("Open the sign-in page"),
  toolKeySaved: board("The key is saved. Your chats use it from their next call."),
  toolCancelled: board("The sign-in is cancelled and nothing of it is kept."),
  toolNotOpen: board("That sign-in is not running any more. Press Log in for a new one."),
  toolSignInFailed: board("The sign-in could not start: {why}"),
  // The page the browser comes back to (LG30).
  toolSignedIn: board("{tool} is signed in. You can close this page."),
  toolLinkExpired: board("This sign-in link has expired. Ask a chat to use {tool}, or press Log in on the Board, for a new one."),
  toolSignInRefused: board("{tool} refused the sign-in: {why}"),
  // Why a sign-in or a renewal did not work.
  toolWhyNoMetadata: board("the tool does not say where it signs in"),
  toolWhyNoRegistration: board("the tool's sign-in server takes no new clients, and the tool names no client ID in the settings"),
  toolWhyNotItself: board("the tool's sign-in details name another address than the one they were asked at"),
  toolWhyNotHttps: board("the tool's sign-in server is not on a secure address"),
  toolWhyAnswer: board("its server answered {status}"),
  jobHttpsCertificate: board("Refreshing the tool sign-in certificate"),
  toolHttpsPermission: gap("Tool sign-in needs certificate access; on the main machine run sudo tailscale set --operator={account}. The Board has no button for it."),
  installTailscaleOperatorFailed: cli("install: could not give the Hub account Tailscale operator access; run the install again and allow the administrator password prompt."),
  toolHttpsDisabled: gap("Tool sign-in needs Tailscale HTTPS; enable HTTPS Certificates on the DNS page of the Tailscale admin console. The Board has no button for it."),
  toolHttpsUnavailable: gap("Tool sign-in's secure return address is unavailable; check Tailscale on the main machine. The Board has no button for it."),
  toolWhyNetwork: board("its server did not answer"),
  toolWhyCancelled: board("it was cancelled while it was being prepared"),
  // The Board's warning while a tool login is broken (LG34 LG36).
  toolBrokenWhat: board("{tool} of {person} has no working login."),
  toolBrokenTodo: board("{person} taps the link in General, or presses Sign in on {person}'s page under Settings, People."),
} as const satisfies Record<string, Entry>;
