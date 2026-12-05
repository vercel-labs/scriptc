import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { closeSourceParser, parseSourceFile } from "../frontend/ts7/source-parser-node.js";
import { scanModuleSyntax, sourceKindOf } from "./tla-syntax.js";
import { islandGraphTopLevelAwait as scanGraph } from "./tla-graph.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
  closeSourceParser();
});

const syntax = (file: string, text: string) =>
  scanModuleSyntax(parseSourceFile(file, text, sourceKindOf(file)));

const islandGraphTopLevelAwait = (
  entry: string,
  memo?: Map<string, string | null>,
): string | null => scanGraph(entry, memo, syntax);

/** A temporary package tree: `files` maps package-relative paths to text. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "scriptc-tla-graph-"));
  directories.push(root);
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

const pkg = (name: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name, version: "1.0.0", type: "module", main: "index.js", ...extra });

test("finds a module that awaits at its top level", () => {
  const root = tree({
    "node_modules/asyncpkg/package.json": pkg("asyncpkg"),
    "node_modules/asyncpkg/index.js":
      "export const ready = true;\nawait Promise.resolve();\nexport const done = true;\n",
  });
  expect(islandGraphTopLevelAwait(join(root, "node_modules/asyncpkg/index.js"))).toBe(
    join(root, "node_modules/asyncpkg/index.js"),
  );
});

test("follows a static edge into the module that awaits", () => {
  const root = tree({
    "node_modules/asyncpkg/package.json": pkg("asyncpkg"),
    "node_modules/asyncpkg/index.js": "export { ready } from './ready.js';\n",
    "node_modules/asyncpkg/ready.js": "export const ready = true;\nfor await (const _ of []) {}\n",
  });
  expect(islandGraphTopLevelAwait(join(root, "node_modules/asyncpkg/index.js"))).toBe(
    join(root, "node_modules/asyncpkg/ready.js"),
  );
});

test("an await inside a function is not top-level await", () => {
  const root = tree({
    "node_modules/syncpkg/package.json": pkg("syncpkg"),
    "node_modules/syncpkg/index.js":
      "export async function load() { await Promise.resolve(); }\nexport const ready = true;\n",
  });
  expect(islandGraphTopLevelAwait(join(root, "node_modules/syncpkg/index.js"))).toBeNull();
});

test("a dynamic import is not a static edge", () => {
  const root = tree({
    "node_modules/syncpkg/package.json": pkg("syncpkg"),
    "node_modules/syncpkg/index.js": "export const load = () => import('./later.js');\n",
    "node_modules/syncpkg/later.js": "await Promise.resolve();\nexport const ok = true;\n",
  });
  expect(islandGraphTopLevelAwait(join(root, "node_modules/syncpkg/index.js"))).toBeNull();
});

test("a CommonJS graph is synchronous", () => {
  const root = tree({
    "package.json": JSON.stringify({ name: "cjs", type: "commonjs" }),
    "index.js": "const value = 1;\nmodule.exports = { value };\n",
  });
  expect(islandGraphTopLevelAwait(join(root, "index.js"))).toBeNull();
});

test("the build's answer is memoized per entry", () => {
  const root = tree({
    "node_modules/asyncpkg/package.json": pkg("asyncpkg"),
    "node_modules/asyncpkg/index.js": "await Promise.resolve();\n",
  });
  const entry = join(root, "node_modules/asyncpkg/index.js");
  const memo = new Map<string, string | null>();
  expect(islandGraphTopLevelAwait(entry, memo)).toBe(entry);
  expect(memo.get(entry)).toBe(entry);
  expect(islandGraphTopLevelAwait(entry, memo)).toBe(entry);
});
