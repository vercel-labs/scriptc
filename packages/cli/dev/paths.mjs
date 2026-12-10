// Cache locations for the development loop. They follow scriptc's build
// cache roots: $XDG_CACHE_HOME on Linux and other Unix systems,
// ~/Library/Caches on macOS and %LOCALAPPDATA% on Windows.
//
// A downloaded Node.js binary is code this command executes, so a cache is
// only used when it is private to the current user. Directories this command
// creates are 0700, and an existing one is repaired to 0700 when it belongs
// to the user. An ancestor other than a sticky directory (such as /tmp) must
// not be writable by other users, or another user could replace the cache
// directory itself.

import { chmodSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** `<cache root>/scriptc/<kind>` for this operating system. */
function scriptcCacheRoot(kind, env) {
  if (env["XDG_CACHE_HOME"]) return join(env["XDG_CACHE_HOME"], "scriptc", kind);
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "scriptc", kind);
  if (process.platform === "win32")
    return join(env["LOCALAPPDATA"] ?? homedir(), "scriptc", "cache", kind);
  return join(homedir(), ".cache", "scriptc", kind);
}

/** The root the Node.js binaries live under. With SCRIPTC_CACHE_DIR, the
 * Node.js cache is a child of that private directory, never a sibling an
 * attacker can plant in the shared parent. */
export function nodeCacheRoot(env = process.env) {
  if (env["SCRIPTC_NODE_CACHE_DIR"]) return resolve(env["SCRIPTC_NODE_CACHE_DIR"]);
  if (env["SCRIPTC_CACHE_DIR"]) return join(resolve(env["SCRIPTC_CACHE_DIR"]), "node");
  return scriptcCacheRoot("node", env);
}

/** The root the per-file transform cache lives under. */
export function devCacheRoot(env = process.env) {
  if (env["SCRIPTC_DEV_CACHE_DIR"]) return resolve(env["SCRIPTC_DEV_CACHE_DIR"]);
  return scriptcCacheRoot("dev", env);
}

function currentUid() {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

/** Fails when an ancestor of `directory` can be renamed or replaced by
 * another user. A sticky directory such as /tmp is safe for the entry the
 * user owns there, and root-owned system directories are trusted. */
export function assertSafeAncestors(directory, { owner = currentUid() } = {}) {
  if (process.platform === "win32") return directory;
  let current = resolve(directory);
  for (;;) {
    const parent = dirname(current);
    if (parent === current) return directory;
    let stats;
    try {
      stats = statSync(parent);
    } catch {
      current = parent;
      continue;
    }
    const writableByOthers = (stats.mode & 0o022) !== 0;
    const sticky = (stats.mode & 0o1000) !== 0;
    const rootOwned = stats.uid === 0;
    const ownedByUser = !rootOwned && (owner === null || stats.uid === owner);
    if (!sticky && !rootOwned && !ownedByUser)
      throw new Error(
        `scriptc will not use a cache under ${parent}: another user owns it; set SCRIPTC_CACHE_DIR or SCRIPTC_NODE_CACHE_DIR to a private directory`,
      );
    if (writableByOthers && !sticky)
      throw new Error(
        `scriptc will not use a cache under ${parent}: another user can write there; set SCRIPTC_CACHE_DIR or SCRIPTC_NODE_CACHE_DIR to a private directory`,
      );
    current = parent;
  }
}

/** Creates `directory` (and its parents) private to the user, or repairs an
 * existing directory the user owns that other users can write. Throws when
 * the directory belongs to another user. */
export function ensurePrivateDirectory(directory, { owner = currentUid() } = {}) {
  const path = resolve(directory);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") return path;
  let stats = statSync(path);
  if (!stats.isDirectory()) throw new Error(`${path} is not a directory`);
  if (owner !== null && stats.uid !== owner)
    throw new Error(`${path} is owned by another user; scriptc will not use it`);
  if ((stats.mode & 0o022) !== 0) {
    try {
      chmodSync(path, 0o700);
    } catch (error) {
      throw new Error(
        `${path} is writable by other users and could not be made private: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    stats = statSync(path);
    if ((stats.mode & 0o022) !== 0)
      throw new Error(`${path} is writable by other users; scriptc will not use it`);
  }
  return path;
}
