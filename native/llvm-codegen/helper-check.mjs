/* Whether a native codegen helper may collect the compiler profile: the profile
 * describes every function of the compiler the check build produces, the
 * helper's among them, so the collection must run the same helper CI builds
 * from native/llvm-codegen. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { LLVM_VERSION } from "./llvm-dist.mjs";

/** The files whose contents the helper build compiles. The directory's build
 * scripts, README and LLVM profile do not change the helper's functions. */
const HELPER_SOURCE = /(?:^|\/)(?:CMakeLists\.txt|.*\.(?:c|cc|cpp|h|hpp|inc))$/;

const BUILD_IT =
  "build it from native/llvm-codegen: LLVM_DIR=<llvm cmake dir> pnpm --filter @scriptc/llvm-linux-x64-gnu build:native";

/** The newest write time of the helper sources a working tree changed since its
 * last commit, Infinity when one was deleted (the helper may still embed it),
 * or NaN when the tree is not a git checkout. */
function newestEditedSource(root) {
  const status = spawnSync(
    "git",
    // --untracked-files=all: a new directory is listed as the directory alone,
    // which the source filter below would skip, hiding its edited sources.
    [
      "-C",
      root,
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=all",
      "--",
      "native/llvm-codegen",
    ],
    {
      encoding: "utf8",
    },
  );
  if (status.status !== 0) return NaN;
  let newest = 0;
  for (const record of status.stdout.split("\0")) {
    if (record.length < 4) continue;
    const path = record.slice(3);
    if (!HELPER_SOURCE.test(path)) continue;
    const full = join(root, path);
    if (!existsSync(full)) return Number.POSITIVE_INFINITY;
    newest = Math.max(newest, statSync(full).mtimeMs);
  }
  return newest;
}

/** Why `helper` may not collect the profile, or undefined when it may.
 * `published` names the helper the npm package ships, when the host has it. */
export function collectHelperProblem({ root, helper, published }) {
  if (!existsSync(helper)) return `${helper} is missing; ${BUILD_IT}`;
  const reported = spawnSync(helper, ["version", "--format=json"], { encoding: "utf8" });
  if (reported.status !== 0) return `${helper} did not report its version; ${BUILD_IT}`;
  let llvm;
  try {
    llvm = JSON.parse(reported.stdout).llvm_version;
  } catch {
    return `${helper} did not report its version; ${BUILD_IT}`;
  }
  if (llvm !== LLVM_VERSION)
    return `${helper} links LLVM ${llvm}, the pin is ${LLVM_VERSION}; ${BUILD_IT}`;
  // A shallow checkout grafts the tip commit with no parents, so a
  // path-limited log reports that tip as the commit that introduced every
  // file, including the helper's sources. Its date then says nothing about
  // when native/llvm-codegen last changed, and a helper restored from the
  // content-keyed cache (built from these exact sources before the tip
  // landed) would look stale. Name the real cause instead.
  const shallow = spawnSync("git", ["-C", root, "rev-parse", "--is-shallow-repository"], {
    encoding: "utf8",
  });
  if (shallow.status === 0 && shallow.stdout.trim() === "true")
    return `${helper} cannot be dated against native/llvm-codegen in a shallow checkout; fetch full history (actions/checkout fetch-depth: 0) before collecting the profile`;
  // The newest commit that touched the helper's sources, so a checkout's file
  // times do not decide it: git writes those when it writes the sources.
  const sourceLog = spawnSync(
    "git",
    ["-C", root, "log", "-1", "--format=%ct", "--", "native/llvm-codegen"],
    { encoding: "utf8" },
  );
  const committed =
    sourceLog.status === 0 && sourceLog.stdout.trim() !== ""
      ? Number(sourceLog.stdout.trim()) * 1000
      : NaN;
  const built = statSync(helper).mtimeMs;
  if (Number.isFinite(committed) && built < committed)
    return `${helper} predates the last native/llvm-codegen change; ${BUILD_IT}`;
  // Uncommitted edits keep the commit time; compare them by their own writes.
  const edited = newestEditedSource(root);
  if (edited === Number.POSITIVE_INFINITY)
    return `${helper} cannot be checked against deleted native/llvm-codegen sources; ${BUILD_IT}`;
  if (Number.isFinite(edited) && built < edited)
    return `${helper} predates uncommitted native/llvm-codegen edits; ${BUILD_IT}`;
  if (
    published !== undefined &&
    existsSync(published) &&
    statSync(published).size === statSync(helper).size &&
    readFileSync(helper).equals(readFileSync(published))
  )
    return `${helper} is the published package's helper, not the tree's build; ${BUILD_IT}`;
  return undefined;
}

/** Throws collectHelperProblem's message when `helper` may not collect. */
export function checkCollectHelper(options) {
  const problem = collectHelperProblem(options);
  if (problem !== undefined) throw new Error(problem);
}
