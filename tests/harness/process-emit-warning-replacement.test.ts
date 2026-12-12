/* A program that replaces process.emitWarning with its own function: Node's
 * internals call that function synchronously (it IS process.emitWarning), so a
 * throw reaches the caller, and a non-throwing one runs before the next
 * statement. Only the DEFAULT emitWarning defers the 'warning' event to the
 * next tick. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const dir = mkdtempSync(join(tmpdir(), "scriptc-warning-replacement-"));
mkdirSync(dir, { recursive: true });

const throwing = `"use strict";
process.emitWarning = () => {
  throw new Error("boom");
};
console.log("registered");
try {
  process.finalization.register({}, () => {});
  console.log("no throw");
} catch (e) {
  console.log("caught", e.message);
}
console.log("after");
`;

const nonThrowing = `"use strict";
process.emitWarning = function (message) {
  console.log("replacement", String(message));
};
process.finalization.register({}, () => {});
console.log("after register");
`;

const deferredDefault = `"use strict";
process.on("warning", (w) => console.log("event", w.name));
process.emitWarning("plain", "CustomWarning");
console.log("sync done");
`;

async function nativeOf(name: string, source: string): Promise<string> {
  const file = join(dir, `${name}.js`);
  writeFileSync(file, source);
  const result = await compile(file, {
    outDir: join(dir, `out-${name}`),
    outPath: join(dir, `out-${name}/main`),
    sanitize,
  });
  if (!result.ok)
    throw new Error(
      result.diagnostics
        .map((d: { code: string; message: string }) => `${d.code}: ${d.message}`)
        .join("\n"),
    );
  const native = await execFileAsync(result.binaryPath, [], { cwd: dir, encoding: "utf8" });
  return native.stdout;
}

async function nodeOf(name: string, source: string): Promise<string> {
  const file = join(dir, `${name}.js`);
  writeFileSync(file, source);
  const node = await execFileAsync(process.execPath, [file], { cwd: dir, encoding: "utf8" });
  return node.stdout;
}

describe("a replaced process.emitWarning runs synchronously", () => {
  test("a throwing replacement reaches the caller", async () => {
    const node = await nodeOf("throwing", throwing);
    expect(node).toBe("registered\ncaught boom\nafter\n");
    expect(await nativeOf("throwing", throwing)).toBe(node);
  }, 300_000);

  test("a non-throwing replacement runs before the next statement", async () => {
    const node = await nodeOf("nonthrowing", nonThrowing);
    expect(node.startsWith("replacement")).toBe(true);
    expect(node.endsWith("after register\n")).toBe(true);
    expect(await nativeOf("nonthrowing", nonThrowing)).toBe(node);
  }, 300_000);

  test("the default emitWarning still defers the event", async () => {
    const node = await nodeOf("default", deferredDefault);
    expect(node).toBe("sync done\nevent CustomWarning\n");
    expect(await nativeOf("default", deferredDefault)).toBe(node);
  }, 300_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
});
