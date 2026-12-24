// The project root, the entry a bare `scriptc dev` runs, and the files the
// watch loop ignores.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** Whether `path` names a program source file the loop runs. */
export function isSourceFile(path) {
  return SOURCE_EXTENSIONS.test(path);
}

function readManifest(directory) {
  try {
    return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

/** The nearest directory above `start` with a package.json, or `start`. */
export function projectRootOf(start) {
  let directory = statSync(start).isDirectory() ? resolve(start) : dirname(resolve(start));
  for (;;) {
    if (existsSync(join(directory, "package.json"))) return directory;
    const parent = dirname(directory);
    if (parent === directory)
      return statSync(start).isDirectory() ? resolve(start) : dirname(resolve(start));
    directory = parent;
  }
}

/** The entry a bare `scriptc dev` runs: `scriptc.entry`, a single `bin`, an
 * existing `main`, then the usual source entry names. */
export function discoverEntry(directory) {
  const manifest = readManifest(directory);
  const candidates = [];
  const consider = (value, source) => {
    if (typeof value !== "string" || value === "") return;
    const path = isAbsolute(value) ? value : resolve(directory, value);
    if (existsSync(path) && statSync(path).isFile() && isSourceFile(path))
      candidates.push({ path, source });
  };
  consider(manifest?.scriptc?.entry, "scriptc.entry");
  if (typeof manifest?.bin === "string") consider(manifest.bin, "bin");
  else if (manifest?.bin !== null && typeof manifest?.bin === "object") {
    const entries = Object.values(manifest.bin).filter((value) => typeof value === "string");
    if (entries.length === 1) consider(entries[0], "bin");
  }
  consider(manifest?.main, "main");
  const ambiguousBin =
    typeof manifest?.bin === "object" &&
    manifest.bin !== null &&
    Object.keys(manifest.bin).length > 1;
  for (const name of ["src/index.ts", "src/main.ts", "index.ts", "main.ts"]) {
    const path = resolve(directory, name);
    if (existsSync(path)) candidates.push({ path, source: name });
  }
  const chosen = candidates[0];
  if (chosen === undefined && ambiguousBin)
    throw new Error(
      `package.json has ${Object.keys(manifest.bin).length} bin entries, so the entry is ambiguous; run scriptc dev <file.ts>`,
    );
  if (chosen === undefined) {
    const tried = [
      "scriptc.entry",
      "bin",
      "main",
      "src/index.ts",
      "src/main.ts",
      "index.ts",
      "main.ts",
    ];
    throw new Error(
      `no entry found in ${directory} (tried ${tried.join(", ")}); run scriptc dev <file.ts>`,
    );
  }
  return chosen;
}

/** Whether a path the watcher reports belongs to the loop: source files in
 * the project, outside generated and dependency directories. */
export function watchedFile(root, path) {
  if (!isSourceFile(path)) return false;
  const relative = path.slice(root.length).replaceAll("\\", "/");
  if (relative.startsWith("/node_modules/") || relative.startsWith("/.git/")) return false;
  if (relative.startsWith("/.scriptc/")) return false;
  if (relative.includes("/node_modules/")) return false;
  return true;
}
