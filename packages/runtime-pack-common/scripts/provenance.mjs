// The revision a runtime pack is built from: the commit, its date, and whether
// the sources the pack is made of have uncommitted changes. build.mjs records
// this in the pack manifest so a compiler that cannot serve a feature from the
// pack (SC3002) can name the pack's tree instead of reading as a compiler bug.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Package manifests a release rewrites with only a version bump, which is not
 * a change to the sources a pack is built from. */
const VERSION_ONLY_MANIFESTS = new Set(["packages/runtime/package.json"]);

/** The paths the pack is made of. Every platform pack's scripts directory is
 * found from the packages tree, so a pack added later cannot be left out of
 * the dirty check. */
export function packSourcePaths(repoRoot) {
  const paths = ["packages/runtime", "packages/runtime-pack-common"];
  const packagesRoot = join(repoRoot, "packages");
  for (const name of readdirSync(packagesRoot).sort()) {
    if (name === "runtime-pack-common" || !name.startsWith("runtime-")) continue;
    if (existsSync(join(packagesRoot, name, "scripts"))) paths.push(`packages/${name}/scripts`);
  }
  return paths;
}

/** The changed lines of the working tree against HEAD, headers excluded. */
function changedLines(repoRoot, path) {
  const diff = execFileSync("git", ["-C", repoRoot, "diff", "HEAD", "--", path], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return diff
    .split("\n")
    .filter((line) => !line.startsWith("+++") && !line.startsWith("---"))
    .filter((line) => line.startsWith("+") || line.startsWith("-"));
}

/** Whether a manifest's only change is its version, as a release's version
 * stamp leaves it. Any other edit (or a deleted or added file) is a change. */
function onlyVersionChanged(repoRoot, path) {
  const changed = changedLines(repoRoot, path);
  return changed.length > 0 && changed.every((line) => /^[+-]\s*"version"\s*:/.test(line));
}

/** The path a `git status --porcelain` line names. */
function statusPath(line) {
  const rest = line.slice(3);
  const arrow = rest.indexOf(" -> ");
  return arrow === -1 ? rest : rest.slice(arrow + 4);
}

/** The revision this pack is built from, recorded in the manifest. The commit
 * date, not the wall clock, keeps two builds of one tree byte-identical; a
 * dirty tree is marked. A build outside a git checkout (an unpacked tarball)
 * records "unknown". */
export function packProvenance(repoRoot) {
  try {
    const commit = execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const date = execFileSync("git", ["-C", repoRoot, "show", "-s", "--format=%cI", commit], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const status = execFileSync(
      "git",
      [
        "-C",
        repoRoot,
        "status",
        "--porcelain",
        "--untracked-files=no",
        "--",
        ...packSourcePaths(repoRoot),
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const dirty = status
      .split("\n")
      .filter((line) => line.length > 0)
      .some((line) => {
        const path = statusPath(line);
        return !(VERSION_ONLY_MANIFESTS.has(path) && onlyVersionChanged(repoRoot, path));
      });
    return { commit, date, dirty };
  } catch {
    return { commit: "unknown", date: "", dirty: true };
  }
}
