import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { linkFree, personFolder, writeInHome, type Home } from "../home.ts";
import { skillsFolder } from "./instructions.ts";

// Each person's skills folder reaches every machine as the settings do (PL25 IH12): at every tick the main machine
// keeps each person's folder as it is now in the store when it differs from what the store holds, an empty one
// included, and an added machine whose folder differs from it writes that one in its place. Only the main machine's
// folder is ever the truth. A file keeps whether it runs, since a skill may run its own scripts.

/** One file of a skills folder: its bytes, and whether it runs. */
interface SkillFile { bytes: string; runs: boolean }

/** A person's skills folder as files, each by its path in the folder, and a fingerprint of all of them. */
export function skillFiles(home: Home, person: number): { version: string; files: Record<string, SkillFile> } {
  const root = skillsFolder(home, person);
  const files: Record<string, SkillFile> = {};
  const walk = (dir: string) => {
    if (linkFree(home.root, dir) !== "ok") return;
    for (const name of readdirSync(dir).sort()) {
      const at = join(dir, name);
      // A link is none of the person's skill files, whichever way it points.
      const st = lstatSync(at, { throwIfNoEntry: false });
      if (st?.isDirectory()) walk(at);
      else if (st?.isFile()) files[relative(root, at).split(sep).join("/")] = { bytes: readFileSync(at).toString("base64"), runs: (st.mode & 0o100) !== 0 };
    }
  };
  walk(root);
  const paths = Object.keys(files).sort();
  return { version: createHash("sha256").update(JSON.stringify(paths.map((p) => [p, files[p]!.bytes, files[p]!.runs]))).digest("hex").slice(0, 16), files };
}

const people = async (sql: SQL) => (await sql`select id from people order by id` as { id: number }[]).map((p) => Number(p.id));

/** The main machine's side: each person's folder as it is now goes into the store when it differs from what the store holds. */
export async function publishSkills(sql: SQL, home: Home): Promise<void> {
  for (const person of await people(sql)) {
    const now = skillFiles(home, person);
    await sql`insert into skill_folders (person, version, files) values (${person}, ${now.version}, ${now.files})
              on conflict (person) do update set version = excluded.version, files = excluded.files where skill_folders.version <> excluded.version`;
  }
}

/** The added machine's side: a person's folder that differs from the one in the store is made that one, whole. */
export async function fetchSkills(sql: SQL, home: Home): Promise<void> {
  for (const person of await people(sql)) {
    const kept = (await sql`select version, files from skill_folders where person = ${person}` as { version: string; files: Record<string, SkillFile> | string }[])[0];
    if (!kept || skillFiles(home, person).version === kept.version) continue;
    const root = skillsFolder(home, person);
    const at = linkFree(home.root, root);
    if (at === "refused" || linkFree(home.root, personFolder(home, person)) === "refused") continue;
    if (at === "ok") rmSync(root, { recursive: true, force: true });
    const files = typeof kept.files === "string" ? JSON.parse(kept.files) as Record<string, SkillFile> : kept.files;
    for (const [path, f] of Object.entries(files)) {
      // A path the store gives stays inside the folder: no part of it climbs out.
      if (path.split("/").some((p) => !p || p === "." || p === "..")) continue;
      const file = join(root, ...path.split("/"));
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeInHome(home, file, Buffer.from(f.bytes, "base64"), { mode: f.runs ? 0o700 : 0o600 });
    }
  }
}
