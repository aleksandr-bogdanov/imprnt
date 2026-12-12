/** The README a new vault holds, written for a person who finds the folder (SU26). Its last line is for agents. */
export const README = `# A memory kept by imprnt

This folder is one person's memory: their notes, kept as plain text files in a git repository, so every change is
recorded and can be undone. imprnt Core keeps it, and AI agents read and write it through imprnt's tools.

What goes where:

- \`wiki/\`: the notes. Each note is a markdown file about one person, company, thing, project or subject. This is the
  part that search reads. An evergreen document, such as a passport, keeps its file next to its card, under the same
  name, in \`wiki/documents/\`.
- \`raw/\`: the raw records, the unchanged text a note was made from, such as a transcript or a pasted message. Nothing
  here is ever edited.
- \`files/\`: every other binary file, such as voice audio, photos and the originals of archive documents. Git does not
  keep this folder, and each file in it is written once and never changed.
- \`.imprnt/\`: the files imprnt keeps for itself, such as its settings, the index and the tag list.
- \`.git/\`: the history of every change.

Agents: this is the person's memory. Read and change it only through the imprnt tools. Never edit these files directly.
`;
