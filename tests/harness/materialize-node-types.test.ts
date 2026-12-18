/* The build's @types/node materialization (scripts/materialize-node-types.mjs):
 * a pnpm install can leave index.d.ts linked to the content-addressable
 * store, and tsc-ts then resolves the declaration's /// <reference path>
 * entries beside the store copy, which has no such siblings. The build
 * materializes that one file first. */
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { materializeNodeTypes } from "../../scripts/materialize-node-types.mjs";

const directories: string[] = [];

function fixture(): { root: string; packageDir: string; storeFile: string; index: string } {
  const root = mkdtempSync(join(tmpdir(), "scriptc-node-types-"));
  directories.push(root);
  const packageDir = join(root, "node_modules", "@types", "node");
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, "sibling.d.ts"), "export {};\n");
  const storeFile = join(root, "store-file");
  writeFileSync(storeFile, '/// <reference path="sibling.d.ts" />\n');
  return { root, packageDir, storeFile, index: join(packageDir, "index.d.ts") };
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("materializeNodeTypes", () => {
  test("breaks a hardlink to the store so the package's siblings resolve", () => {
    const { root, storeFile, index } = fixture();
    linkSync(storeFile, index);
    expect(lstatSync(index).nlink).toBe(2);

    expect(materializeNodeTypes(root)).toBe(index);
    const stat = lstatSync(index);
    expect(stat.isSymbolicLink()).toBe(false);
    expect(stat.nlink).toBe(1);
    expect(readFileSync(index)).toEqual(readFileSync(storeFile));
  });

  test("breaks a symlink to the store", (context) => {
    const { root, storeFile, index } = fixture();
    try {
      symlinkSync(storeFile, index);
    } catch {
      context.skip(); // unprivileged Windows cannot create file symlinks
      return;
    }

    expect(materializeNodeTypes(root)).toBe(index);
    const stat = lstatSync(index);
    expect(stat.isSymbolicLink()).toBe(false);
    expect(stat.nlink).toBe(1);
    expect(readFileSync(index)).toEqual(readFileSync(storeFile));
  });

  test("replaces a regular file with an equivalent copy", () => {
    const { root, index } = fixture();
    writeFileSync(index, "export {};\n");
    expect(materializeNodeTypes(root)).toBe(index);
    expect(readFileSync(index, "utf8")).toBe("export {};\n");
  });

  test("answers null when no Node type package is installed", () => {
    const { root } = fixture();
    rmSync(join(root, "node_modules"), { recursive: true, force: true });
    expect(materializeNodeTypes(root)).toBeNull();
  });
});
