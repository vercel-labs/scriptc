// Where the installed package keeps the `scriptc dev` implementation.
//
// A source checkout has packages/cli/dev. A published `scriptc` does not: the
// development files ride in the platform compiler package beside the native
// compiler, so a user who never runs `scriptc dev` installs none of them in
// the `scriptc` package. The launcher imports `main.mjs` from whichever
// exists.

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { hostNativePackage } from "./install-native.mjs";

/** The development entry as a URL. A plain absolute path must not be passed
 * to import(): on Windows `C:\...` reads as a URL with scheme `c:`. */
export function devEntryUrl(packageRoot) {
  return pathToFileURL(devEntryPath(packageRoot)).href;
}

export function devEntryPath(packageRoot) {
  const local = join(packageRoot, "dev", "main.mjs");
  if (existsSync(local)) return local;
  const staged = join(packageRoot, "bin", "dev", "main.mjs");
  if (existsSync(staged)) return staged;
  try {
    const requireFrom = createRequire(join(packageRoot, "package.json"));
    const manifest = requireFrom.resolve(`${hostNativePackage()}/package.json`);
    const packed = join(dirname(manifest), "dist", "dev", "main.mjs");
    if (existsSync(packed)) return packed;
  } catch {
    // No platform package for this host; the error below says what is missing.
  }
  throw new Error(
    "scriptc dev is missing its development files; reinstall scriptc (the platform package carries them)",
  );
}
