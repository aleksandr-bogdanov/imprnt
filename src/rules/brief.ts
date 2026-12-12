// The Vault Brief (RL03): what every session starts with, sent by core's server as its instructions. Plain commands a
// small model follows, naming only core's tools, and short enough for the vaultBriefChars setting.
export const VAULT_BRIEF = `This session has a vault: the person's memory, kept by imprnt Core. Reach it only through its tools.
- Before you say you do not know something about the person, call search.
- Before you write anything in the vault, call rules once and follow what it gives you.
- To remember a fact, call save. A fact is saved only when save answers status saved.
- To take back a change, call undo.
- When you split a note in two, keep every identifier, number and field value of it in one of the halves.
- Never write the vault's files any other way.
`;
