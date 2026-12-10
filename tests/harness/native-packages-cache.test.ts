import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import { patternsFor } from "../../scripts/cache-input-hash.mjs";

// CI restores the LLVM helper and the runtime pack from caches keyed by the
// files their builds read (.github/actions/native-packages). A build input
// missing from a key restores the artifact built from the old input: a
// refreshed runtime profile was not built into the pack CI tested until the
// next change to a runtime source.
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const action = load(
  readFileSync(join(repoRoot, ".github/actions/native-packages/action.yml"), "utf8"),
) as {
  runs: { steps: { id?: string; uses?: string; run?: string; with?: { key?: string } }[] };
};
/** The key of the cache restore step `id`. */
function cacheKey(id: string): string {
  const step = action.runs.steps.find(
    (candidate) => candidate.id === id && candidate.uses?.startsWith("actions/cache/restore@"),
  );
  expect(step?.with?.key, `the ${id} cache step has a key`).toBeTruthy();
  return step!.with!.key!;
}

/** hashFiles patterns as used here: `**` crosses directories, `*` does not. */
const matcher = (pattern: string) =>
  new RegExp(
    `^${pattern
      .split("**")
      .map((part) =>
        part
          .split("*")
          .map((text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join("[^/]*"),
      )
      .join(".*")}$`,
  );

function filesBelow(directory: string, skip: (path: string) => boolean): string[] {
  const files: string[] = [];
  const walk = (relative: string) => {
    for (const entry of readdirSync(join(repoRoot, relative), { withFileTypes: true })) {
      const path = `${relative}/${entry.name}`;
      if (skip(path)) continue;
      if (entry.isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk(directory);
  return files;
}

test("the runtime pack's cache key names every file the pack build shares between targets", () => {
  const patterns = patternsFor("runtime").map(matcher);
  // Everything in the shared pack package but its tests is read by the pack
  // build: scripts, matrices, the forced include, the committed profiles.
  const inputs = filesBelow(
    "packages/runtime-pack-common",
    (path) => /\/(test|node_modules)$/.test(path) || path.endsWith(".test.ts"),
  );
  expect(inputs).toContain("packages/runtime-pack-common/profiles/linux-x64-gnu.profdata.gz");
  expect(
    inputs.filter((path) => !patterns.some((pattern) => pattern.test(path))),
    "pack build inputs that native-packages/cache-inputs.json leaves out of the runtime cache key",
  ).toEqual([]);
});

test("both cache keys hash one shared list, and the pack key starts from the helper's", () => {
  // One step hashes cache-inputs.json for both keys, so neither can drift.
  const step = action.runs.steps.find((candidate) => candidate.id === "inputs");
  expect(step?.run, "the inputs step hashes both groups").toContain(
    "node scripts/cache-input-hash.mjs helper",
  );
  expect(step?.run).toContain("node scripts/cache-input-hash.mjs runtime");
  expect(cacheKey("helper")).toContain("${{ steps.inputs.outputs.helper }}");
  expect(cacheKey("runtime")).toContain("${{ steps.inputs.outputs.runtime }}");
  // The helper compiles the pack's speed units and applies the runtime
  // profile to them, so a pack is rebuilt whenever its helper is.
  expect(patternsFor("runtime")).toEqual(expect.arrayContaining(patternsFor("helper")));
  for (const input of [
    ".github/actions/macos-lld/action.yml",
    ".github/actions/libxml2/action.yml",
    "scripts/build-static-lld.mjs",
    "scripts/toolchain.sha256",
  ])
    expect(patternsFor("runtime"), `${input} reaches the pack key`).toContain(input);
});

test("the helper's cache key names every native/llvm-codegen input", () => {
  // A helper restored from a content-keyed cache is the tree's own build, so
  // the profile collection can trust it even when its file time is older
  // than the tip commit. A source this key leaves out would restore a helper
  // that does not match the tree.
  const patterns = patternsFor("helper").map(matcher);
  const inputs = filesBelow("native/llvm-codegen", (path) => /\/(test|node_modules)$/.test(path));
  expect(inputs.length).toBeGreaterThan(0);
  expect(
    inputs.filter((path) => !patterns.some((pattern) => pattern.test(path))),
    "helper build inputs that native-packages/cache-inputs.json leaves out of the helper cache key",
  ).toEqual([]);
});

test("test jobs restore the cache of ICU's archives that the pack build saves", () => {
  // A cache is found by its key and its path list together, so the read-only
  // restore in .github/actions/icu-downloads repeats both exactly.
  type Step = { id?: string; uses?: string; with?: { key?: string; path?: string } };
  const restore = (
    load(readFileSync(join(repoRoot, ".github/actions/icu-downloads/action.yml"), "utf8")) as {
      runs: { steps: Step[] };
    }
  ).runs.steps.find((step) => step.uses?.startsWith("actions/cache/restore@"));
  const saved = (action.runs.steps as Step[]).find((step) => step.id === "icu");
  expect(saved?.with?.key).toContain("icu-downloads-");
  expect(restore?.with?.key).toBe(saved?.with?.key);
  expect(restore?.with?.path).toBe(saved?.with?.path);
});
