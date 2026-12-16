import { describe, expect, test } from "vitest";
import { compileAndRun } from "./compile-run.js";

interface Case {
  name: string;
  source: string;
  stdout: string;
  stderr?: string;
  exit?: number;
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
const emitter = new EventEmitterAsyncResource({ name: "Surplus" }, (marks.push("arg2"), "extra"), (marks.push("arg3"), "extra"));
const destroyed = emitter.emitDestroy((marks.push("arg4"), "extra"));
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
    const result = await compileAndRun(entry.source, {
      name: entry.name,
      ext: entry.name === "surplus" ? "mjs" : "ts",
    });
    expect(result.stdout).toBe(entry.stdout);
    expect(result.stderr).toBe(entry.stderr ?? "");
    expect(result.exitCode).toBe(entry.exit ?? 0);
  });
});
