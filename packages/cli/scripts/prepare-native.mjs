import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Prepares a package directory to be packed.
 *
 * The launcher ships in the tarball and runs the compiler from the installed
 * platform package, so the tarball carries no compiler of its own. A local
 * install may have materialized one into bin/, which belongs to this host and
 * must never enter the package. */
export function prepareNativeCommand(directory) {
  const bin = join(directory, "bin");
  mkdirSync(bin, { recursive: true });
  rmSync(join(bin, "scriptc.exe"), { force: true });
  rmSync(join(bin, "scriptc.exe.json"), { force: true });
  // A fixture package built beside this one gets its own copy; the real
  // package already has the launcher.
  const launcher = join(directory, "launcher.mjs");
  if (!existsSync(launcher)) {
    copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "launcher.mjs"), launcher);
  }
  chmodSync(launcher, 0o755);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepareNativeCommand(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
}
