#!/usr/bin/env node
/* Prints the content hash of one cache group's build inputs.
 *
 * .github/actions/native-packages/cache-inputs.json is the one list of files
 * the native builds read. The helper key and the runtime pack key both hash a
 * group from here, and the runtime group starts from the helper group, so a
 * change to any helper input always changes the pack key too: a pack built by
 * an older helper is never restored.
 *
 *   node scripts/cache-input-hash.mjs helper|runtime
 */
import { createHash } from "node:crypto";
import { globSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const list = JSON.parse(
  readFileSync(join(root, ".github/actions/native-packages/cache-inputs.json"), "utf8"),
);

/** The hashFiles patterns of one group; the runtime group includes the helper's. */
export function patternsFor(group) {
  if (group === "helper") return [...list.helper];
  if (group === "runtime") return [...new Set([...list.helper, ...list.runtime])];
  throw new Error(`unknown cache input group: ${group}`);
}

/** The SHA-256 of every file the patterns name, in path order. */
export function hashOf(patterns) {
  const files = [...new Set(patterns.flatMap((pattern) => globSync(pattern, { cwd: root })))]
    .map((file) => file.split(sep).join("/"))
    .filter((file) => statSync(join(root, file)).isFile())
    .sort();
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(join(root, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const group = process.argv[2] ?? "";
  try {
    process.stdout.write(`${hashOf(patternsFor(group))}\n`);
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(2);
  }
}
