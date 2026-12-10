import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { stageDev } from "../../../scripts/stage-dev.mjs";
import { devEntryPath, devEntryUrl } from "../scripts/dev-entry.mjs";
import { hostNativePackage } from "../scripts/install-native.mjs";

const temporary: string[] = [];

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("staging the development command", () => {
  test("copies the dev files, the refusal table and the @scriptc shims", () => {
    const root = mkdtempSync(join(tmpdir(), "scriptc-stage-dev-"));
    temporary.push(root);
    const write = (path: string, body: string) => {
      const full = join(root, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, body);
    };
    write("source/main.mjs", "export const main = 1;\n");
    write("source/node-manifest.json", "{}\n");
    write("packages/experimental/refusals.json", '{"schemaVersion":1}\n');
    for (const name of [
      "experimental/index.js",
      "experimental/dual-run.js",
      "experimental/dual-run-core.js",
      "experimental/dual-run/reporter.js",
      "experimental/register.js",
      "node/index.js",
      "threads/index.js",
    ])
      write(`packages/${name}`, "export const x = 1;\n");

    const platform = join(root, "platform");
    const staged = stageDev(platform, {
      source: join(root, "source"),
      packages: join(root, "packages"),
    });
    expect(staged).toBe(join(platform, "dist", "dev"));
    expect(existsSync(join(staged, "main.mjs"))).toBe(true);
    expect(existsSync(join(staged, "node-manifest.json"))).toBe(true);
    expect(readFileSync(join(staged, "refusals.json"), "utf8")).toBe('{"schemaVersion":1}\n');
    for (const name of [
      "experimental/index.js",
      "experimental/dual-run.js",
      "experimental/dual-run-core.js",
      "experimental/dual-run/reporter.js",
      "experimental/register.js",
      "node/index.js",
      "threads/index.js",
    ])
      expect(existsSync(join(staged, "shims", name)), name).toBe(true);
  });

  test("a packed scriptc finds the dev entry in its platform package", () => {
    let platformName;
    try {
      platformName = hostNativePackage();
    } catch {
      return;
    }
    const root = mkdtempSync(join(tmpdir(), "scriptc-dev-entry-"));
    temporary.push(root);
    writeFileSync(join(root, "package.json"), "{}");
    const platform = join(root, "node_modules", platformName);
    mkdirSync(join(platform, "dist", "dev"), { recursive: true });
    writeFileSync(join(platform, "package.json"), JSON.stringify({ name: platformName }));
    writeFileSync(join(platform, "dist", "dev", "main.mjs"), "export const main = 1;\n");
    expect(devEntryPath(root)).toBe(join(platform, "dist", "dev", "main.mjs"));
    expect(devEntryUrl(root)).toBe(pathToFileURL(join(platform, "dist", "dev", "main.mjs")).href);
    expect(devEntryUrl(root).startsWith("file:")).toBe(true);
  });
});
