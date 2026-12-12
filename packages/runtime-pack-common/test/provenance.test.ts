import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { packProvenance, packSourcePaths } from "../scripts/provenance.mjs";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

const git = (root: string, ...args: string[]): string =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A checkout shaped like the repository: every kind of pack, the shared
 * builder, and the runtime sources, all committed. */
function makeCheckout(): string {
  const root = mkdtempSync(join(tmpdir(), "scriptc-provenance-"));
  git(root, "init", "-q");
  write(
    root,
    "packages/runtime/package.json",
    `{\n  "name": "@scriptc/runtime",\n  "version": "1.0.0"\n}\n`,
  );
  write(root, "packages/runtime/src/runtime.c", "int a;\n");
  write(root, "packages/runtime/vendor/vendor.c", "int v;\n");
  write(root, "packages/runtime-pack-common/scripts/build.mjs", "export const x = 1;\n");
  for (const name of [
    "runtime-linux-x64-gnu",
    "runtime-darwin-arm64",
    "runtime-wasm32-wasi",
    "runtime-ios-arm64",
    "runtime-ios-simulator-arm64",
    "runtime-android-arm64",
  ]) {
    write(root, `packages/${name}/scripts/build.mjs`, "export const x = 1;\n");
  }
  write(root, "packages/compiler/src/other.ts", "export const x = 1;\n");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
  return root;
}

function reset(root: string): void {
  git(root, "reset", "-q", "--hard", "HEAD");
  git(root, "clean", "-qfd");
}

/** Every pack's build script is a source of the pack: an uncommitted change
 * there must be recorded, including packs added after the query was written. */
test("every platform pack's scripts directory is a pack source", () => {
  const paths = packSourcePaths(repoRoot);
  const packagesRoot = join(repoRoot, "packages");
  const packs = readdirSync(packagesRoot)
    .filter((name) => name.startsWith("runtime-") && name !== "runtime-pack-common")
    .filter((name) => existsSync(join(packagesRoot, name, "scripts")))
    .sort();
  expect(packs.length).toBeGreaterThan(10);
  for (const name of packs) expect(paths).toContain(`packages/${name}/scripts`);
  expect(paths).toContain("packages/runtime");
  expect(paths).toContain("packages/runtime-pack-common");
});

test("a clean checkout records its commit and is not dirty", () => {
  const root = makeCheckout();
  try {
    const provenance = packProvenance(root);
    expect(provenance.commit).toBe(git(root, "rev-parse", "HEAD").trim());
    expect(provenance.date).not.toBe("");
    expect(provenance.dirty).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an uncommitted pack build-script change marks the pack dirty", () => {
  const root = makeCheckout();
  try {
    for (const name of [
      "runtime-wasm32-wasi",
      "runtime-ios-arm64",
      "runtime-ios-simulator-arm64",
      "runtime-android-arm64",
      "runtime-linux-x64-gnu",
    ]) {
      reset(root);
      write(root, `packages/${name}/scripts/build.mjs`, "export const x = 2;\n");
      expect(packProvenance(root).dirty, name).toBe(true);
    }
    reset(root);
    write(root, "packages/runtime-pack-common/scripts/build.mjs", "export const x = 2;\n");
    expect(packProvenance(root).dirty).toBe(true);
    reset(root);
    write(root, "packages/runtime/src/runtime.c", "int a = 2;\n");
    expect(packProvenance(root).dirty).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a version-only stamp of the runtime manifest is not a source change", () => {
  const root = makeCheckout();
  try {
    const path = join(root, "packages/runtime/package.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.version = "1.0.1-dev.abc1234";
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    expect(packProvenance(root).dirty).toBe(false);

    // Any other edit to the manifest is a source change.
    manifest.files = ["src"];
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    expect(packProvenance(root).dirty).toBe(true);

    // So is deleting it.
    reset(root);
    rmSync(join(root, "packages/runtime/package.json"));
    expect(packProvenance(root).dirty).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("changes outside the pack's sources and untracked files do not mark it dirty", () => {
  const root = makeCheckout();
  try {
    write(root, "packages/compiler/src/other.ts", "export const x = 2;\n");
    expect(packProvenance(root).dirty).toBe(false);
    write(root, "packages/runtime/src/untracked.c", "int u;\n");
    expect(packProvenance(root).dirty).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a build outside a git checkout records an unknown, dirty revision", () => {
  const root = mkdtempSync(join(tmpdir(), "scriptc-provenance-plain-"));
  try {
    expect(packProvenance(root)).toEqual({ commit: "unknown", date: "", dirty: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
