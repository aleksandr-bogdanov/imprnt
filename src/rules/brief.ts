// The Vault Brief (RL03): what every session starts with, sent by core's server as its instructions. Plain commands a
// small model follows, naming only core's tools, and short enough for the vaultBriefChars setting.
export const VAULT_BRIEF = `This session has a vault: the person's memory, kept by imprnt Core. Reach it only through its tools.
- Before you say you do not know something about the person, call search.
- To remember a fact, call save, and follow the Vault Rules its description holds. A fact is saved only when save answers status saved.
- To take back a change, call undo.
- Never write the vault's files any other way.
`;
