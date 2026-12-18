import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { distContentIdentity } from "./compiler-identity.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function dist(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "scriptc-dist-identity-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  }
  return root;
}

test("the same dist tree has the same identity", () => {
  const root = dist({ "index.js": "export const a = 1;\n", "native/prepare.js": "x\n" });
  expect(distContentIdentity(root)).toBe(distContentIdentity(root));
});

test("a rebuilt module changes the identity", () => {
  const root = dist({ "index.js": "export const a = 1;\n" });
  const before = distContentIdentity(root);
  const path = join(root, "index.js");
  writeFileSync(path, "export const a = 2;\n");
  utimesSync(path, new Date(Date.now() + 5_000), new Date(Date.now() + 5_000));
  expect(distContentIdentity(root)).not.toBe(before);
});

test("an added module changes the identity, maps and declarations do not", () => {
  const root = dist({ "index.js": "x\n" });
  const before = distContentIdentity(root);
  writeFileSync(join(root, "index.js.map"), "{}");
  writeFileSync(join(root, "index.d.ts"), "export {};\n");
  expect(distContentIdentity(root)).toBe(before);
  writeFileSync(join(root, "extra.js"), "y\n");
  expect(distContentIdentity(root)).not.toBe(before);
});

test("an unreadable tree has no identity", () => {
  expect(distContentIdentity(join(tmpdir(), "scriptc-dist-missing-" + process.pid))).toBeNull();
});
