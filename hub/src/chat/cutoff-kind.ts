import { cutQuestion } from "./cutoff.ts";
import { registerKind } from "./questions.ts";

// The question about a cut-off turn (CT09 CT11 CT12 CT13 CT16 CT17 CT18), a kind of page 212's: asked only by the Hub,
// with a button for each choice; one nobody pressed in its day is left as it is, as Leave it does. Its presses are taken by the chats' posting side (`cutChoices`),
// which runs each one once. Registered on its own, once every module it reads from is loaded.
registerKind("cut-off", { ownTool: true, pendingStates: ["chosen", "withdrawn", "expired"], build: cutQuestion });
