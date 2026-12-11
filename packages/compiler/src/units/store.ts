/* The unit store (M0): `resolveBuildCacheRoot()/units-v2/<key>/` holding
 * `summary.json`, `meta.json` and, from M1 on, `objects/*.o`.
 *
 * `units-v1` belongs to the incremental lowering store (unit-reuse.ts), so
 * the separate-compilation family gets its own directory. Writes install
 * through a private sibling name and a rename (backend/build-cache.ts), so a
 * reader sees a whole file or nothing; every read failure is a miss.
 *
 * The store only ever names a root the host admitted (a build cache root the
 * privacy check accepted), never the raw configured path: a shared or
 * world-writable SCRIPTC_CACHE_DIR is one another local user can plant
 * entries in, including a FIFO that would block an unbounded read.
 *
 * The shared cache's LRU sweep (pruneCache) walks the whole root, so this
 * family is covered with the others; a build that stages an entry adds its
 * paths to the protected set it hands the sweeper (protectCachedArtifact).
 */

import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { privateSiblingPath, protectCachedArtifact } from "../backend/build-cache.js";
import type { UnitStoreMeta } from "./types.js";

export const UNITS_CACHE_FAMILY = "units-v2";

/** The unit store's root below an ADMITTED build cache root, or null when
 * the build has no shared cache or its cache root failed privacy admission.
 * Callers pass the root the host admitted (or null), never a re-resolution of
 * the configured path. */
export function unitStoreRootOf(buildRoot: string | null): string | null {
  return buildRoot === null ? null : join(buildRoot, UNITS_CACHE_FAMILY);
}

/** One key's directory. */
export function unitEntryDirectory(root: string, key: string): string {
  return join(root, key);
}

/** The paths one entry writes, for the sweeper's protected set. */
export function unitEntryPaths(root: string, key: string): string[] {
  const directory = unitEntryDirectory(root, key);
  return [join(directory, "summary.json"), join(directory, "meta.json")];
}

/** Add a staged entry to the executing build's protected set. */
export function protectUnitEntry(root: string, key: string, protectedPaths: Set<string>): void {
  for (const path of unitEntryPaths(root, key)) protectCachedArtifact(protectedPaths, path);
}

/** A stored entry, or null on any failure. */
export function readUnitEntry(
  root: string,
  key: string,
): { summary: string; meta: UnitStoreMeta | null } | null {
  const directory = unitEntryDirectory(root, key);
  try {
    const summary = readStoredText(join(directory, "summary.json"));
    if (summary === null) return null;
    let meta: UnitStoreMeta | null = null;
    const metaText = readStoredText(join(directory, "meta.json"));
    if (metaText !== null) {
      try {
        const parsed: unknown = JSON.parse(metaText);
        meta =
          parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as UnitStoreMeta)
            : null;
      } catch {
        meta = null;
      }
    }
    return { summary, meta };
  } catch {
    return null;
  }
}

/** A stored file's text, or null when it is not a regular file. `lstat`
 * comes first so a FIFO (or another special file) planted at an entry's name
 * is a miss instead of an unbounded open that can block the build; the
 * admitted root is private, so this only defends against an entry that was
 * swapped for a non-regular file. */
function readStoredText(path: string): string | null {
  try {
    if (!lstatSync(path).isFile()) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** Install one entry atomically. A write failure is the caller's to ignore:
 * the store is an optimization and the unit's summary was already computed. */
export function writeUnitEntry(
  root: string,
  key: string,
  summary: string,
  meta: UnitStoreMeta,
): void {
  const directory = unitEntryDirectory(root, key);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeAtomically(join(directory, "summary.json"), summary);
  writeAtomically(join(directory, "meta.json"), JSON.stringify(meta));
}

/** Write through a private sibling and rename; remove the sibling on
 * failure. */
function writeAtomically(destination: string, text: string): void {
  const temporary = privateSiblingPath(destination, "unit");
  try {
    writeFileSync(temporary, text, { mode: 0o600 });
    renameSync(temporary, destination);
  } finally {
    rmSync(temporary, { force: true });
  }
}
