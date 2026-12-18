import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

test("native styleText colorizes custom streams by their own isTTY and getColorDepth", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-style-text-"));
  try {
    const entry = join(dir, "main.cjs");
    writeFileSync(
      entry,
      `
const { styleText } = require("node:util");
const custom = { write() {}, on() {}, isTTY: true };
const plain = { write() {}, on() {}, isTTY: false };
const shallow = { write() {}, on() {}, isTTY: true, getColorDepth: () => 1 };
console.log(JSON.stringify(styleText("red", "x", {stream: custom})));
console.log(JSON.stringify(styleText("red", "x", {stream: plain})));
console.log(JSON.stringify(styleText("red", "x", {stream: shallow})));
console.log(JSON.stringify(styleText("red", "x", {validateStream: false, stream: custom})));
`,
    );
    const result = await compile(entry, {
      sanitize: process.env["SCRIPTC_SAN"] === "1",
      outDir: dir,
      outPath: join(dir, "program"),
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok) return;
    const env = { ...process.env };
    delete env["FORCE_COLOR"];
    delete env["NO_COLOR"];
    delete env["NODE_DISABLE_COLORS"];
    const child = spawnSync(result.binaryPath, [], { encoding: "utf8", env });
    expect(child.status, child.stdout + child.stderr).toBe(0);
    expect(child.stderr).toBe("");
    expect(child.stdout).toBe('"\\u001b[31mx\\u001b[39m"\n"x"\n"x"\n"\\u001b[31mx\\u001b[39m"\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
