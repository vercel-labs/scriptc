/** Points a package manager's local bin entry at the installed native command,
 * so later invocations skip the Node launcher and reach the compiler directly.
 *
 * Runs from the launcher on its first run. Best effort: a read-only store,
 * an entry this package does not own, and a global install all keep using the
 * launcher, which stays correct.
 *
 * The native command lives inside this package's bin/, which npm removes on
 * uninstall. Only an entry that provably runs this package's launcher is
 * replaced. pnpm keeps the package in its content-addressed store and links it
 * from the project, so the project's bin directory is found by walking up from
 * the working directory as well as from the package itself. */

import {
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

const LAUNCHER = "launcher.mjs";

/** The bin entry names this package's launcher answers to. */
function launcherEntries(packageRoot) {
  try {
    const bin = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")).bin ?? {};
    return Object.entries(bin)
      .filter(([, target]) => target === LAUNCHER)
      .map(([name]) => name);
  } catch {
    return [];
  }
}

/** A fresh staging name in the entry's own directory: unpredictable, and
 * created exclusively so nothing another process planted there is opened or
 * replaced. */
function stagingName(entry) {
  return join(dirname(entry), `.${basename(entry)}-${randomBytes(12).toString("hex")}.tmp`);
}

function sameFile(a, b) {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The directories that may hold this package's bin entries: beside the
 * package (npm's layout), and in the project and every parent (pnpm links the
 * package from its store, so the invoked path is not the project's). */
function binDirectories(packageRoot) {
  const directories = [join(dirname(packageRoot), ".bin")];
  let directory;
  try {
    directory = realpathSync(process.cwd());
  } catch {
    return directories;
  }
  while (true) {
    directories.push(join(directory, "node_modules", ".bin"));
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return directories;
}

/** Replaces a pnpm shim that runs the launcher with one that runs the native
 * command, keeping the `# cmd-shim-target=` marker pnpm uses to recognise and
 * later replace its own shim. The replacement reaches the compiler relative
 * to the shim's own directory, as pnpm's shims do, so the installed project
 * can be moved or copied; if the compiler is not where it was recorded, it
 * falls back to the package's launcher, which can set the compiler up again. */
function relinkShim(entry, launcher, command) {
  let content;
  try {
    // Only a regular file is a shim. A symlink is the other layout (handled
    // by relinkEntry), and reading one would follow it out of the bin dir.
    if (!lstatSync(entry).isFile()) return false;
    content = readFileSync(entry, "utf8");
  } catch {
    return false;
  }
  if (!content.startsWith("#!/bin/sh\n")) return false;
  const marker = content.match(/^# cmd-shim-target=(.+)$/m)?.[1];
  if (marker === undefined) return false;
  // pnpm writes its marker as the shim's last line. A file that merely
  // mentions the marker is not a shim we made and is left alone.
  if (!content.replace(/[ \t\r\n]+$/, "").endsWith(`# cmd-shim-target=${marker}`)) return false;
  // pnpm writes the marker relative to the shim's own directory (it may also
  // be absolute); resolve it the same way before judging it ours.
  const shimDirectory = resolve(dirname(entry));
  const declared = isAbsolute(marker) ? marker : resolve(shimDirectory, marker);
  if (!sameFile(declared, launcher)) return false;
  const compiler = relative(shimDirectory, resolve(command));
  const fallback = relative(shimDirectory, resolve(launcher));
  // The shim runs with node_modules/.bin first on PATH, where a dependency
  // could ship a 'dirname' or 'node' of its own. Compute the directory with
  // shell parameter expansion and name the node that linked it absolutely:
  // no PATH-resolved helper runs before the compiler.
  const nodeExecutable = process.execPath;
  const staged = stagingName(entry);
  let created = false;
  try {
    // O_CREAT|O_EXCL: a path planted at the staging name (even a symlink) is
    // never followed or overwritten.
    writeFileSync(
      staged,
      `#!/bin/sh\n# cmd-shim-target=${marker}\n` +
        `case "$0" in\n` +
        `  */*) basedir=\${0%/*} ;;\n` +
        `  *) basedir=. ;;\n` +
        `esac\n` +
        `compiler="$basedir"/${shellQuote(compiler)}\n` +
        `if [ -x "$compiler" ]; then exec "$compiler" "$@"; fi\n` +
        `node_exec=${shellQuote(nodeExecutable)}\n` +
        `if [ -x "$node_exec" ]; then exec "$node_exec" "$basedir"/${shellQuote(fallback)} "$@"; fi\n` +
        `printf '%s\\n' 'scriptc: the native compiler and its Node launcher are both missing; reinstall scriptc' >&2\n` +
        `exit 1\n`,
      { flag: "wx", mode: 0o755 },
    );
    created = true;
    renameSync(staged, entry);
    return true;
  } catch {
    if (created) rmSync(staged, { force: true });
    return false;
  }
}

function relinkEntry(entry, launcher, command) {
  try {
    const current = lstatSync(entry);
    if (current.isSymbolicLink()) {
      // Only the package manager's link to our launcher is replaced. A link
      // to anything else is left alone (and never followed).
      if (!sameFile(entry, launcher)) return false;
      const staged = stagingName(entry);
      let created = false;
      try {
        symlinkSync(relative(resolve(dirname(entry)), command), staged);
        created = true;
        renameSync(staged, entry);
        return true;
      } catch {
        if (created) rmSync(staged, { force: true });
        return false;
      }
    }
    // A directory, FIFO or device at the entry is not a shim.
    if (!current.isFile()) return false;
    return relinkShim(entry, launcher, command);
  } catch {
    // Missing or unreadable entry: nothing to relink.
    return false;
  }
}

export function linkNativeBin(packageRoot, command) {
  // Windows shims are .cmd/.ps1 files that run Node; they are the package
  // manager's layout to own, and the launcher works through them.
  if (process.platform === "win32") return false;
  const launcher = join(packageRoot, LAUNCHER);
  const target = resolve(command);
  let changed = false;
  const seen = new Set();
  for (const bin of binDirectories(packageRoot)) {
    if (seen.has(bin)) continue;
    seen.add(bin);
    let stat;
    try {
      stat = lstatSync(bin);
    } catch {
      continue;
    }
    // A symlinked .bin would move the staging file and the rename into an
    // arbitrary directory.
    if (!stat.isDirectory()) continue;
    for (const name of launcherEntries(packageRoot))
      changed = relinkEntry(join(bin, name), launcher, target) || changed;
  }
  return changed;
}
