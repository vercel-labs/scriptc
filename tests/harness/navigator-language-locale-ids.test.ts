import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const BUILD_TIMEOUT_MS = 120_000;
const RUN_TIMEOUT_MS = 20_000;

const PROGRAM = `const show = (name, read) => {
  try {
    console.log(name, read());
  } catch (error) {
    console.log(name, "refused", error.code);
  }
};
show("language", () => navigator.language);
show("languages", () => navigator.languages[0]);
`;

const CONVERTED: readonly string[] = [
  "en_US.UTF-8",
  "zh_Hans_CN.UTF-8",
  "zh-hant-tw",
  "sr_Latn_RS",
  "ca_ES_VALENCIA",
  "de_DE.UTF-8@1901",
  "en_US_POSIX",
  "en_US@posix",
  "root@euro",
  "root_US",
  "C",
  "POSIX",
  "posix",
];

const REFUSED: readonly string[] = [
  "root",
  "ROOT",
  "root.UTF-8",
  "en_Latn_US_POSIX",
  "en_Latn_US@posix",
  "en_US@posix-1901",
  "en_US@euro-posix",
  "de_DE@posix",
  "en_GB_POSIX",
];

let dir = "";
let entry = "";
let binary = "";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "scriptc-navigator-language-"));
  entry = join(dir, "main.mjs");
  binary = join(dir, "main");
  writeFileSync(entry, PROGRAM);
  await execFileAsync(process.execPath, [cli, "build", entry, "-o", binary], {
    env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
    maxBuffer: 16 * 1024 * 1024,
    timeout: BUILD_TIMEOUT_MS,
  });
}, BUILD_TIMEOUT_MS * 2);

afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true });
});

async function output(file: string, args: readonly string[], locale: string): Promise<string> {
  const { stdout } = await execFileAsync(file, args, {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: locale, LANG: "", LC_MESSAGES: "" },
    maxBuffer: 16 * 1024 * 1024,
    timeout: RUN_TIMEOUT_MS,
  });
  return stdout;
}

describe("navigator.language over locale IDs", () => {
  test.for(CONVERTED)("%s answers Node's tag", async (locale) => {
    expect(await output(binary, [], locale)).toBe(await output(process.execPath, [entry], locale));
  });

  test.for(REFUSED)("%s raises SC2020 at the read", async (locale) => {
    expect(await output(binary, [], locale)).toBe(
      "language refused SC2020\nlanguages refused SC2020\n",
    );
  });
});
