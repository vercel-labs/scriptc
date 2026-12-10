import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { prepareDev } from "../scripts/prepare-dev.mjs";

const temporary: string[] = [];

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("packing the development command", () => {
  test("copies the refusal table and the @scriptc shims into the package", () => {
    const root = mkdtempSync(join(tmpdir(), "scriptc-dev-pack-"));
    temporary.push(root);
    const cli = join(root, "packages", "cli");
    for (const [name, body] of Object.entries({
      "packages/cli/package.json": "{}",
      "packages/experimental/refusals.json": '{"schemaVersion":1}\n',
      "packages/experimental/index.js": "export const x = 1;\n",
      "packages/experimental/dual-run.js": "export const d = 1;\n",
      "packages/experimental/dual-run-core.js": "export const c = 1;\n",
      "packages/experimental/dual-run/reporter.js": "export const r = 1;\n",
      "packages/experimental/register.js": "export const g = 1;\n",
      "packages/node/index.js": "export const n = 1;\n",
      "packages/threads/index.js": "export const t = 1;\n",
    })) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }
    prepareDev(cli);
    expect(readFileSync(join(cli, "dev", "refusals.json"), "utf8")).toBe('{"schemaVersion":1}\n');
    for (const name of [
      "experimental/index.js",
      "experimental/dual-run.js",
      "experimental/dual-run-core.js",
      "experimental/dual-run/reporter.js",
      "experimental/register.js",
      "node/index.js",
      "threads/index.js",
    ])
      expect(existsSync(join(cli, "dev", "shims", name)), name).toBe(true);
  });
});
