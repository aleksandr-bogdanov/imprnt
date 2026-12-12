// Core's harvest steps: the rules only a harvest needs, which come with its start and never sit in the Vault Rules
// (RL07). Plain commands, so a small model follows them.
export const HARVEST_STEPS = `# Harvest steps

You are harvesting a conversation into the vault. Follow these steps and the Vault Rules below, and nothing else.

1. Read your conversation from the start point named below to the newest message. With no start point, read it from its first message.
2. If you cannot read a message, skip it, and name it to the person.
3. Pick out what is worth keeping, such as a new dose, a booked appointment or a decision. Small talk saves nothing.
4. Save it with the save tool, naming this harvest, as you would if the person asked you to save it. Give each changed fact the time and the writer of the message that said it, and give each save the time of the newest message it comes from.
5. When save refuses, fix the save and send it again. A refusal you do not fix fails the whole harvest.
6. Never delete a note. Read the Undo list below. Skip those facts in any wording unless the person said them again after the Undo.
7. When you are done, call finish on this harvest, listing everything worth keeping that you could not save.
8. Tell the person what finish answers. When it saved nothing, say: "Nothing worth keeping this time."
`;
