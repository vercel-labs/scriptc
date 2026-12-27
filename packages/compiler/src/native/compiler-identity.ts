import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { contentDigest } from "./cache.js";

/** The files under a compiler build's dist directory that decide what it
 * compiles to, by path and stat identity: every .js module (a run from the
 * TypeScript sources walks .ts), the .json data modules read at build time,
 * and a native .node addon. Source maps and type declarations do not change
 * an output, so they are left out. */
const CODE_FILE = /(?:\.js|\.ts|\.json|\.node)$/;

/** The identity of a compiler build's dist tree.
 *
 * The frontend cache key names the tools a build runs (the node executable,
 * the checker, the comptime evaluator) and the compiler's version, which a
 * development build shares with every other build of the same package. Two
 * builds of one version then read the same cache entries although their
 * compiler code differs, and a program unchanged since an earlier build gets
 * the earlier build's IR and LLVM back. This digest covers the compiler's own
 * modules, so a rebuilt module changes the key.
 *
 * Stat identity (size, mtime, ctime) is what nativeFileIdentity records for
 * the other tools; a rebuild rewrites the file and its timestamps. Walked in
 * sorted order, so the digest does not depend on the directory order. Null
 * when the tree cannot be read, which leaves the cache entry unpublished. */
export function distContentIdentity(root: string): string | null {
  try {
    const entries: string[] = [];
    const walk = (directory: string): void => {
      for (const item of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, item.name);
        if (item.isDirectory()) {
          walk(path);
          continue;
        }
        // A declaration ends in `.ts` too, and carries no code.
        if (!CODE_FILE.test(item.name) || item.name.endsWith(".d.ts")) continue;
        const info = statSync(path);
        entries.push(`${relative(root, path)}\0${info.size}\0${info.mtimeMs}\0${info.ctimeMs}`);
      }
    };
    walk(root);
    entries.sort();
    return contentDigest(entries.join("\n"));
  } catch {
    return null;
  }
}
