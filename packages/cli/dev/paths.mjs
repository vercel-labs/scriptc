// Cache locations for the development loop. They follow scriptc's build
// cache roots: $XDG_CACHE_HOME on Linux and other Unix systems,
// ~/Library/Caches on macOS and %LOCALAPPDATA% on Windows. Every directory
// the command creates for itself is private (0700) on POSIX.

import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** `<cache root>/scriptc/<kind>` for this operating system. */
function scriptcCacheRoot(kind, env) {
  if (env["XDG_CACHE_HOME"]) return join(env["XDG_CACHE_HOME"], "scriptc", kind);
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "scriptc", kind);
  if (process.platform === "win32")
    return join(env["LOCALAPPDATA"] ?? homedir(), "scriptc", "cache", kind);
  return join(homedir(), ".cache", "scriptc", kind);
}

/** The root the Node.js binaries live under. */
export function nodeCacheRoot(env = process.env) {
  if (env["SCRIPTC_NODE_CACHE_DIR"]) return env["SCRIPTC_NODE_CACHE_DIR"];
  if (env["SCRIPTC_CACHE_DIR"]) return join(env["SCRIPTC_CACHE_DIR"], "..", "node");
  return scriptcCacheRoot("node", env);
}

/** The root the per-file transform cache lives under. */
export function devCacheRoot(env = process.env) {
  if (env["SCRIPTC_DEV_CACHE_DIR"]) return env["SCRIPTC_DEV_CACHE_DIR"];
  return scriptcCacheRoot("dev", env);
}

/** Creates `directory` (and its parents) private to the user. */
export function ensurePrivateDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try {
      chmodSync(directory, 0o700);
    } catch {
      // A directory on a file system without POSIX modes is still usable.
    }
  }
  return directory;
}
