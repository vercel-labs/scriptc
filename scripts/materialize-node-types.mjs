/* tsc-ts resolves a declaration file's /// <reference path> entries relative
 * to its realpath. A pnpm install may leave @types/node/index.d.ts linked to
 * the content-addressable store (a file symlink or a hardlink), where the
 * sibling declaration files it references do not exist. Replace that one file
 * with a fresh copy in its package directory before a build: the package's
 * own siblings then resolve, and the file's content is unchanged. */
import { accessSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptFile = fileURLToPath(import.meta.url);
const repositoryRoot = dirname(dirname(scriptFile));

/** Materialize `root`'s installed @types/node/index.d.ts as a fresh file.
 * Returns the file it rewrote, or null when there is no installed copy. */
export function materializeNodeTypes(root = repositoryRoot) {
  const candidates = [join(root, "node_modules", "@types", "node", "index.d.ts")];
  if (root === repositoryRoot) {
    try {
      const require = createRequire(import.meta.url);
      candidates.push(join(dirname(require.resolve("@types/node/package.json")), "index.d.ts"));
    } catch {
      // no installed Node type package; the candidate above is all there is
    }
  }
  let file;
  for (const candidate of candidates) {
    try {
      accessSync(candidate);
      file = candidate;
      break;
    } catch {}
  }
  if (file === undefined) return null; // the build reports the missing types

  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const temporary = `${file}.scriptc-${process.pid}`;
  writeFileSync(temporary, bytes);
  try {
    unlinkSync(file);
    renameSync(temporary, file);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {}
    // A parallel build may have replaced the file; its copy is equivalent.
    try {
      accessSync(file);
      return file;
    } catch {
      throw error;
    }
  }
  return file;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptFile)
  materializeNodeTypes();
