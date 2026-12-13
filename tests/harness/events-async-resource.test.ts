/* EventEmitterAsyncResource's edges: the emitter -> resource -> emitter
 * back-reference the sanitized RC audit fails the process for leaving live,
 * the surplus arguments a JavaScript call passes, the captureRejections
 * refusal, and a hook that throws. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

interface Case {
  name: string;
  source: string;
  stdout: string;
  stderr?: string;
  exit?: number;
}

/** Compiles one program and runs it, tolerating a nonzero exit. */
async function compileAndRun(
  source: string,
  ext: string,
  name: string,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const key = createHash("sha256")
    .update(source)
    .update(`${ext}${sanitize ? "san" : "plain"}`)
    .digest("hex")
    .slice(0, 16);
  const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests", `eaer-${key}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${name}.${ext}`);
  writeFileSync(file, source);
  const result = await compile(file, {
    outPath: join(outDir, name),
    outDir,
    sanitize,
    backend: "llvm",
  });
  if (!result.ok) {
    throw new Error(
      "edge program failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  try {
    const { stdout, stderr } = await execFileAsync(result.binaryPath, [], { timeout: 60_000 });
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
      exitCode: failure.code ?? -1,
    };
  }
}

const cases: Case[] = [
  {
    name: "dropped",
    source: `import { EventEmitterAsyncResource } from "node:events";
for (let round = 0; round < 4; round++) {
  const emitter = new EventEmitterAsyncResource("Round" + round);
  emitter.on("x", () => emitter.emit("y"));
  emitter.on("y", () => {});
  emitter.emit("x");
  console.log("dropped:", round, emitter.asyncResource.eventEmitter === emitter);
}
`,
    stdout: "dropped: 0 true\ndropped: 1 true\ndropped: 2 true\ndropped: 3 true\n",
  },
  {
    name: "after-drop",
    source: `import { EventEmitterAsyncResource } from "node:events";
const makeResource = () => new EventEmitterAsyncResource("Held").asyncResource;
const handler = makeResource();
console.log("after drop:", handler.eventEmitter.constructor.name, handler.eventEmitter === handler.eventEmitter);
const kept = [handler];
console.log("kept:", kept.length, kept[0].eventEmitter.constructor.name);
`,
    stdout: "after drop: EventEmitterAsyncResource true\nkept: 1 EventEmitterAsyncResource\n",
  },
  {
    name: "captured",
    source: `import { EventEmitterAsyncResource } from "node:events";
for (let round = 0; round < 4; round++) {
  const emitter = new EventEmitterAsyncResource("Round" + round);
  emitter.on("x", () => emitter.emit("y"));
  emitter.on("y", () => {});
  emitter.emit("x");
  const back = emitter.asyncResource.eventEmitter;
  console.log("captured:", round, back === emitter);
}
`,
    stdout: "captured: 0 true\ncaptured: 1 true\ncaptured: 2 true\ncaptured: 3 true\n",
  },
  {
    name: "surplus",
    source: `import { EventEmitterAsyncResource } from "node:events";
const marks = [];
const second = (marks.push("arg2"), "extra");
const third = (marks.push("arg3"), "extra");
const emitter = new EventEmitterAsyncResource({ name: "Surplus" }, second, third);
const extra = (marks.push("arg4"), "extra");
const destroyed = emitter.emitDestroy(extra);
emitter.emitDestroy((marks.push("arg5"), "extra"));
console.log("surplus:", destroyed === undefined, marks.join(" "));
`,
    stdout: "surplus: true arg2 arg3 arg4 arg5\n",
  },
  {
    name: "capture",
    source: `import { EventEmitterAsyncResource } from "node:events";
try {
  new EventEmitterAsyncResource({ name: "x", captureRejections: true });
  console.log("no throw");
} catch (error) {
  console.log("refused:", (error as { code?: string }).code, (error as Error).message);
}
console.log("after");
`,
    stdout:
      "refused: SC2020 EventEmitterAsyncResource with captureRejections: true is not supported yet\nafter\n",
  },
  {
    name: "fatal",
    source: `import { EventEmitterAsyncResource } from "node:events";
import { createHook } from "node:async_hooks";
const hook = createHook({
  before: () => {
    throw new Error("hook-boom");
  },
});
hook.enable();
process.on("uncaughtException", () => console.log("handler"));
const emitter = new EventEmitterAsyncResource("Fatal");
emitter.on("x", () => console.log("listener"));
emitter.emit("x");
console.log("after");
`,
    stdout: "",
    stderr: "Uncaught Error: hook-boom\n",
    exit: 1,
  },
];

describe("EventEmitterAsyncResource edges", () => {
  test.for(cases)("$name", async (entry) => {
    const ext = entry.name === "surplus" ? "mjs" : "ts";
    const result = await compileAndRun(entry.source, ext, entry.name);
    expect(result.stdout).toBe(entry.stdout);
    expect(result.stderr).toBe(entry.stderr ?? "");
    expect(result.exitCode).toBe(entry.exit ?? 0);
  });
});
