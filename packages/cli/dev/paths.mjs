// Cache locations for the development loop. They follow scriptc's build
// cache roots: $XDG_CACHE_HOME on Linux and other Unix systems,
// ~/Library/Caches on macOS and %LOCALAPPDATA% on Windows.
//
// A downloaded Node.js binary is code this command executes, so a cache is
// only used when it is private to the current user. Directories this command
// creates are 0700, and an existing one is repaired to 0700 when it belongs
// to the user. An ancestor must not be writable by other users unless it is a
// sticky directory (such as /tmp), and it must belong to root or to the user,
// sticky or not: the owner of a sticky directory can still replace what is
// under it, so another user's sticky directory is no safer than their plain
// one.

import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  statSync,
} from "node:fs";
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

/** A cache root made safe to use: this user's directory, 0700, under
 * ancestors no other user can replace or write. The transform cache holds
 * JavaScript the pinned Node.js process runs, so it follows the same rule as
 * the Node.js binary cache. */
export function prepareCacheRoot(directory, hint = "SCRIPTC_CACHE_DIR") {
  assertSafeAncestors(directory, { hint });
  return ensurePrivateDirectory(directory, { hint });
}

function currentUid() {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

/** Fails when an ancestor of `directory` can be renamed or replaced by
 * another user. A sticky directory such as /tmp is safe for the entry the
 * user owns there, and root-owned system directories are trusted, but an
 * ancestor another user owns is refused whether it is sticky or not: its
 * owner may replace anything under it. */
export function assertSafeAncestors(directory, { owner = currentUid(), hint } = {}) {
  if (process.platform === "win32") return directory;
  const set = hint ?? "SCRIPTC_CACHE_DIR or SCRIPTC_NODE_CACHE_DIR";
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
    // Stickiness keeps OTHER users from removing entries; the directory's own
    // owner can still replace the cache root under it, so the owner must be
    // root or this user.
    if (!rootOwned && !ownedByUser)
      throw new Error(
        `scriptc will not use a cache under ${parent}: another user owns it; set ${set} to a private directory`,
      );
    if (writableByOthers && !sticky)
      throw new Error(
        `scriptc will not use a cache under ${parent}: another user can write there; set ${set} to a private directory`,
      );
    current = parent;
  }
}

/** Creates `directory` (and its parents) private to the user, or repairs an
 * existing directory the user owns that other users can write. Throws when
 * the directory belongs to another user. */
export function ensurePrivateDirectory(directory, { owner = currentUid(), hint } = {}) {
  const set = hint ?? "SCRIPTC_CACHE_DIR or SCRIPTC_NODE_CACHE_DIR";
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
        `${path} is writable by other users and could not be made private: ${error instanceof Error ? error.message : String(error)}; set ${set} to a private directory`,
      );
    }
    stats = statSync(path);
    if ((stats.mode & 0o022) !== 0)
      throw new Error(
        `${path} is writable by other users; scriptc will not use it; set ${set} to a private directory`,
      );
  }
  return path;
}

/** Whether a cache entry may be read: a regular file this user owns that
 * other users cannot write, read without following a link. Another user
 * sharing the cache directory can plant or swap an entry, and a cached
 * transform is JavaScript this process runs, so an entry that fails this
 * check is a miss, never a hit. */
/** Whether an entry path names a regular file, for the platforms whose only
 * check is that the entry is still there. A path another process removed
 * between the lookup and the read is a miss, never a hit. */
export function entryExists(path) {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/** Whether an opened entry's own stats say it may be read: a regular file
 * this user owns that other users cannot write. Checked on the descriptor, not
 * on the name, so the answer is about the file that will be read. */
export function trustedEntryStats(stats, { owner = currentUid() } = {}) {
  if (process.platform === "win32") return stats.isFile();
  if (!stats.isFile()) return false;
  if (owner !== null && stats.uid !== owner) return false;
  return (stats.mode & 0o022) === 0;
}

/** Opens a cache entry for reading, or null when it is not one this user may
 * run. The path is walked one component at a time from the cache root's own
 * directory handles, each opened with O_NOFOLLOW, so a directory the attacker
 * swapped for a link between a check and the read fails the open instead of
 * redirecting it; the file that is finally open is then judged by its own
 * stats (owner, mode, kind) before any byte is read. Checking a path by name
 * and opening it by name leaves exactly that window.
 *
 * Node has no openat, so each step names the held handle through /proc/self/fd
 * (the /dev/fd link on Linux); a platform without it opens the final name in
 * one step, which still verifies the descriptor before reading. */
export function openTrustedEntry(root, relative, { owner = currentUid() } = {}) {
  const parts = relative.split(/[\\/]/).filter((part) => part !== "");
  if (parts.length === 0) return null;
  const descriptorPath = process.platform === "linux" ? (fd) => `/proc/self/fd/${fd}` : null;
  // The handle the walk holds: the cache root, then each directory it moves
  // into. Every path out of the walk closes it, so a rejected entry is a miss
  // that leaves the process with exactly the descriptors it had, and a reader
  // asked for one miss after another cannot exhaust the open-file limit.
  let held;
  try {
    held = openSync(root, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  } catch {
    return null;
  }
  try {
    for (let index = 0; index < parts.length; index++) {
      const last = index === parts.length - 1;
      const name = parts[index];
      if (name === "" || name === "." || name === "..") {
        closeSync(held);
        return null;
      }
      const at =
        descriptorPath === null
          ? join(root, ...parts.slice(0, index + 1))
          : `${descriptorPath(held)}/${name}`;
      const next = openSync(
        at,
        constants.O_RDONLY |
          (constants.O_NOFOLLOW ?? 0) |
          (last ? 0 : (constants.O_DIRECTORY ?? 0)),
      );
      let stats;
      try {
        stats = fstatSync(next);
      } catch (error) {
        // The descriptor's own stats were never read, so it was never judged:
        // close it before the walk reports the miss.
        closeSync(next);
        throw error;
      }
      if (last) {
        const trusted = trustedEntryStats(stats, { owner });
        closeSync(held);
        if (!trusted) {
          closeSync(next);
          return null;
        }
        return next;
      }
      const directory =
        stats.isDirectory() &&
        (owner === null || stats.uid === owner) &&
        (stats.mode & 0o022) === 0;
      closeSync(held);
      if (!directory) {
        closeSync(next);
        return null;
      }
      held = next;
    }
    return null;
  } catch {
    closeSync(held);
    return null;
  }
}

export function trustedCacheEntry(path, { owner = currentUid() } = {}) {
  // Windows has no owner or mode bits to check, but an entry that is not there
  // is still a miss: another process may remove an entry between a lookup and
  // its read, and a missing path must never be answered as a trusted hit.
  if (process.platform === "win32") return entryExists(path);
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    return false;
  }
  if (!stats.isFile()) return false;
  if (owner !== null && stats.uid !== owner) return false;
  return (stats.mode & 0o022) === 0;
}
