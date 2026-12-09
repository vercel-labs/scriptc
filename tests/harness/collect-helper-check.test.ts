import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { collectHelperProblem } from "../../native/llvm-codegen/helper-check.mjs";
import { LLVM_VERSION } from "../../native/llvm-codegen/llvm-dist.mjs";
import { stageHelperOverride } from "../../scripts/native-cli-assets.mjs";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(dir: string, args: string[]): void {
  execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    {
      stdio: "ignore",
    },
  );
}

/** A checkout whose native/llvm-codegen sources are committed. */
function committedSources(): string {
  const dir = tempDir("collect-helper-");
  mkdirSync(join(dir, "native/llvm-codegen/src"), { recursive: true });
  writeFileSync(join(dir, "native/llvm-codegen/CMakeLists.txt"), "project(helper)\n");
  writeFileSync(join(dir, "native/llvm-codegen/src/main.cpp"), "int main() { return 0; }\n");
  git(dir, ["init", "-q"]);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-q", "-m", "sources"]);
  return dir;
}

/** An executable that answers `version --format=json`. */
function helperStub(dir: string, llvm = LLVM_VERSION): string {
  const path = join(dir, "scriptc-llvm-codegen");
  writeFileSync(path, `#!/bin/sh\nprintf '{"llvm_version":"${llvm}"}\\n'\n`);
  chmodSync(path, 0o755);
  return path;
}

function writtenAt(path: string, ms: number): void {
  utimesSync(path, new Date(ms), new Date(ms));
}

test("a helper written after the sources' last commit passes", () => {
  const root = committedSources();
  const helper = helperStub(tempDir("collect-helper-bin-"));
  expect(collectHelperProblem({ root, helper })).toBeUndefined();
});

test("a helper written before the sources' last commit is rejected", () => {
  const root = tempDir("collect-helper-");
  mkdirSync(join(root, "native/llvm-codegen/src"), { recursive: true });
  const helper = helperStub(tempDir("collect-helper-bin-"));
  writtenAt(helper, Date.now() - 60_000);
  writeFileSync(join(root, "native/llvm-codegen/src/main.cpp"), "int main() { return 0; }\n");
  git(root, ["init", "-q"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "sources"]);
  expect(collectHelperProblem({ root, helper })).toMatch(
    /predates the last native\/llvm-codegen change/,
  );
});

test("a shallow checkout cannot date the helper against the source history", () => {
  // A shallow clone grafts the tip with no parents, so a path-limited log
  // reports the tip that never touched native/llvm-codegen as its last
  // change. Comparing the helper's build time with that would reject a
  // content-correct helper restored from the cache; the check names the
  // shallow checkout instead.
  const origin = committedSources();
  writeFileSync(join(origin, "README.md"), "unrelated\n");
  git(origin, ["add", "."]);
  git(origin, ["commit", "-q", "-m", "unrelated"]);
  const clone = join(tempDir("collect-helper-shallow-"), "clone");
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${origin}`, clone], {
    stdio: "ignore",
  });
  const helper = helperStub(tempDir("collect-helper-bin-"));
  expect(collectHelperProblem({ root: clone, helper })).toMatch(/shallow checkout/);
});

test("a helper older than an uncommitted source edit is rejected", () => {
  const root = committedSources();
  const helper = helperStub(tempDir("collect-helper-bin-"));
  const edited = join(root, "native/llvm-codegen/src/edited.cpp");
  writeFileSync(edited, "int edited() { return 1; }\n");
  writtenAt(edited, Date.now() + 60_000);
  expect(collectHelperProblem({ root, helper })).toMatch(
    /predates uncommitted native\/llvm-codegen edits/,
  );
});

test("sources added in a new untracked directory are checked", () => {
  // git status names the new directory alone, not the files inside it.
  const root = committedSources();
  const helper = helperStub(tempDir("collect-helper-bin-"));
  const added = join(root, "native/llvm-codegen/src/added/extra.cpp");
  mkdirSync(join(root, "native/llvm-codegen/src/added"), { recursive: true });
  writeFileSync(added, "int extra() { return 1; }\n");
  writtenAt(added, Date.now() + 60_000);
  expect(collectHelperProblem({ root, helper })).toMatch(
    /predates uncommitted native\/llvm-codegen edits/,
  );
});

test("deleted helper sources leave the helper unverifiable", () => {
  const root = committedSources();
  const helper = helperStub(tempDir("collect-helper-bin-"));
  rmSync(join(root, "native/llvm-codegen/src/main.cpp"));
  expect(collectHelperProblem({ root, helper })).toMatch(/deleted native\/llvm-codegen sources/);
});

test("a helper built against another LLVM is rejected", () => {
  const root = committedSources();
  const helper = helperStub(tempDir("collect-helper-bin-"), "21.1.0");
  expect(collectHelperProblem({ root, helper })).toMatch(new RegExp(`the pin is ${LLVM_VERSION}`));
});

test("the published package's helper is rejected", () => {
  const root = committedSources();
  const helper = helperStub(tempDir("collect-helper-bin-"));
  const published = join(tempDir("collect-helper-npm-"), "scriptc-llvm-codegen");
  writeFileSync(published, readFileSync(helper));
  expect(collectHelperProblem({ root, helper, published })).toMatch(/published package's helper/);
});

test("the checked helper replaces the package's copy when staged", () => {
  const helperDir = tempDir("collect-helper-staged-");
  mkdirSync(join(helperDir, "bin"), { recursive: true });
  const packageHelper = join(helperDir, "bin", "scriptc-llvm-codegen");
  writeFileSync(packageHelper, "package helper\n");
  const checked = helperStub(tempDir("collect-helper-bin-"));
  const staged = stageHelperOverride(helperDir, checked);
  expect(staged).toBe(packageHelper);
  expect(readFileSync(staged, "utf8")).toBe(readFileSync(checked, "utf8"));
  expect((statSync(staged).mode & 0o111) !== 0).toBe(true);
});
