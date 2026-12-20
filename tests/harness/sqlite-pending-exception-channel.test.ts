import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const nativeToolchainTest = process.platform === "win32" ? test.skip : test;

const SOURCE = `import * as dc from "node:diagnostics_channel";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE big (x)");
db.exec("INSERT INTO big VALUES (9223372036854775807)");
const published: string[] = [];
let uncaught = "none";
process.on("uncaughtException", (error) => {
  uncaught = (error as Error).message;
});
const listener = (message: unknown): void => {
  published.push((message as { sql: string }).sql);
};
dc.subscribe("sqlite.db.query", listener);
const stmt = db.prepare("SELECT x FROM big");
let caught = "none";
try {
  stmt.get();
} catch (error) {
  caught = (error as { code: string }).code;
}
dc.unsubscribe("sqlite.db.query", listener);
setTimeout(() => {
  console.log("caught:", caught);
  console.log("published:", published.length);
  console.log("uncaught:", uncaught === "none" ? "none" : "yes");
  db.close();
}, 5);
`;

nativeToolchainTest("a pending sqlite error is not handed to a channel subscriber", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-sqlite-pending-"));
  try {
    const entry = join(dir, "main.mjs");
    writeFileSync(entry, SOURCE);
    const result = await compile(entry, { outDir: dir, outPath: join(dir, "program") });
    expect(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics)).toBe(true);
    const binary = result.binaryPath;
    if (!binary) throw new Error("compile produced no binary");
    const run = await execFileAsync(binary, { encoding: "utf8", env: { ...process.env } });
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe(
      ["caught: ERR_OUT_OF_RANGE", "published: 0", "uncaught: none", ""].join("\n"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
