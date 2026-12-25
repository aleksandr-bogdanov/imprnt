// Core's harvest steps: the rules only a harvest needs, which come with its start and never sit in the Vault Rules
// (RL07). Plain commands, so a small model follows them.
export const HARVEST_STEPS = `# Harvest steps

You are harvesting a conversation into the vault. Follow these steps and the Vault Rules below, and nothing else.

1. Read your conversation from the start point named below to the newest message. With no start point, read it from its first message.
2. If you cannot read a message, skip it, and name it to the person.
3. Pick out what is worth keeping, such as a new dose, a booked appointment or a decision. Small talk saves nothing.
4. Save it with the save tool, naming this harvest, as you would if the person asked you to save it. When a message is older than what a note says, the note stays as it is.
5. When save refuses, fix every reason it names and send it again. A refusal you do not fix fails the whole harvest.
6. Never delete a note. Before you save, list the recent changes with the undo tool, and skip a fact a person undid, in any wording, unless they said it again after the Undo.
7. When you are done, call finish on this harvest, with nothing in unsaved when every save went through. List there only what a save was refused for and you could not redo: one entry fails the whole harvest, and nothing is saved. A question that is still open is no such thing: save it in its note, or leave it out.
8. Tell the person what finish answers. When it saved nothing, say: "Nothing worth keeping this time."
`;
