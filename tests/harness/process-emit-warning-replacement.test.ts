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

// The warning is queued while process.emitWarning still holds Node's own
// function; replacing the property afterwards must not intercept it.
const queuedThenReplaced = `"use strict";
setTimeout(() => {}, 2 ** 31);
process.emitWarning = function (message) {
  console.log("replacement", String(message).split("\\n")[0]);
};
process.on("warning", (w) => console.log("event", w.name));
process.on("exit", () => console.log("exit"));
`;

// NODE_NO_WARNINGS=1 leaves out the default report; the timer's warning is
// queued either way.
const silencedReport = `"use strict";
setTimeout(() => {}, 2 ** 31);
console.log("done");
`;

async function runNative(
  name: string,
  source: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string }> {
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
  return await execFileAsync(result.binaryPath, [], { cwd: dir, encoding: "utf8", env });
}

async function runNode(
  name: string,
  source: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ stdout: string; stderr: string }> {
  const file = join(dir, `${name}.js`);
  writeFileSync(file, source);
  return await execFileAsync(process.execPath, [file], { cwd: dir, encoding: "utf8", env });
}

async function nativeOf(name: string, source: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return (await runNative(name, source, env)).stdout;
}

async function nodeOf(name: string, source: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return (await runNode(name, source, env)).stdout;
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

  test("a replacement installed after the warning was queued does not intercept it", async () => {
    const node = await nodeOf("queued", queuedThenReplaced);
    expect(node).toBe("event TimeoutOverflowWarning\nexit\n");
    expect(await nativeOf("queued", queuedThenReplaced)).toBe(node);
  }, 300_000);

  test("NODE_NO_WARNINGS=1 leaves out the default report", async () => {
    const env = { ...process.env, NODE_NO_WARNINGS: "1" };
    const node = await runNode("silenced", silencedReport, env);
    expect(node.stdout).toBe("done\n");
    expect(node.stderr).toBe("");
    const native = await runNative("silenced", silencedReport, env);
    expect(native.stdout).toBe(node.stdout);
    expect(native.stderr).toBe("");
  }, 300_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
});
