/* Writable.toWeb over a writable-like object and over a native Writable: the
 * settlement contracts the adapter owns when the wrapped writable errors
 * from inside the call that drove it, asserted as the compiled program's own
 * answers. A differential case cannot state the dynamic ones: Node leaves
 * that write pending, while the adapter settles it so a pipe cannot strand.
 * For the native writable the same synchronous error runs the adapter's own
 * end-of-stream watcher, which retires it and releases the writable before
 * the call returns; the write, close and abort must settle on the recorded
 * error rather than read through the retired adapter. Each native fixture
 * builds its writable inline and gives the callback no completion parameter,
 * so the adapter's own reference is the stream's only owner across the call
 * and the runtime keeps no stream-owning completion closure for the
 * callback: a missing adapter retain frees the stream inside end(), write()
 * or destroy(), which the sanitized lane reports. */
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

const PRELUDE = `import { Writable } from "node:stream";
const encoder = new TextEncoder();
function fake(highWaterMark = 16) {
  const listeners = new Map();
  const emit = (name, arg) => {
    for (const fn of listeners.get(name) ?? []) fn(arg);
  };
  const target = {
    writable: true,
    destroyed: false,
    writableNeedDrain: false,
    writableHighWaterMark: highWaterMark,
    chunks: [],
    write(chunk) {
      target.chunks.push(Buffer.from(chunk).toString());
      return true;
    },
    end() {
      target.writable = false;
      setImmediate(() => emit("finish"));
    },
    destroy(error) {
      target.destroyed = true;
      target.writable = false;
      if (error) emit("error", error);
      setImmediate(() => emit("close"));
    },
    on(name, fn) {
      const list = listeners.get(name);
      if (list) list.push(fn);
      else listeners.set(name, [fn]);
      return target;
    },
    removeListener(name, fn) {
      const list = listeners.get(name);
      if (list) listeners.set(name, list.filter((entry) => entry !== fn));
      return target;
    },
    emitLocal(name, arg) {
      emit(name, arg);
    },
  };
  return target;
}
`;

// Node leaves this write pending: its eos clean-end branch errors the stream
// but never rejects the backpressure promise. The adapter settles the write
// with the same AbortError it errors the stream with, so a write or pipe
// waiting on drain cannot strand.
const FINISH_PENDING = `${PRELUDE}
const target = fake(1);
target.write = function (chunk) {
  target.chunks.push(Buffer.from(chunk).toString());
  target.writableNeedDrain = true;
  return false;
};
const web = Writable.toWeb(target);
const writer = web.getWriter();
const write = writer.write(encoder.encode("xy")).then(
  () => "resolved",
  (error) => "rejected " + error.name + " " + error.code,
);
setTimeout(() => target.end(), 5);
const outcome = await Promise.race([
  write,
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("finish pending " + outcome);
`;

// Node resolves this write too: the error clears needDrain, the sink write
// answers at once, and the stream's error reaches the writer through the
// controller. The adapter must not read writableNeedDrain through a target
// the synchronous error already released.
const SYNC_ERROR_DURING_WRITE = `${PRELUDE}
const target = fake();
target.write = function (chunk) {
  target.chunks.push(Buffer.from(chunk).toString());
  target.writableNeedDrain = false;
  target.emitLocal("error", new Error("sync fail"));
  return false;
};
const web = Writable.toWeb(target);
const writer = web.getWriter();
const outcome = await Promise.race([
  writer.write(encoder.encode("x")).then(
    () => "resolved",
    (error) => "rejected " + error.message,
  ),
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("sync error " + outcome);
`;

// A userland sink can emit 'finish' synchronously inside end(). The adapter
// retires there, so the close it is asked for must already be recorded when
// end() runs; otherwise the returned promise never settles.
const SYNC_FINISH_ON_CLOSE = `${PRELUDE}
const target = fake();
target.end = function () {
  target.writable = false;
  target.emitLocal("finish");
};
const web = Writable.toWeb(target);
const writer = web.getWriter();
const outcome = await Promise.race([
  writer.close().then(
    () => "resolved",
    (error) => "rejected " + error.name + " " + error.code,
  ),
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("sync finish close " + outcome);
`;

// A native Writable whose _write emits 'error' synchronously while the chunk
// is still buffered past the high water mark: the adapter's end-of-stream
// watcher fails the pending work and retires the adapter inside write(), and
// the native write then answers false. The writer's write must settle with
// that error instead of reading the stream the retirement released.
const NATIVE_SYNC_ERROR_DURING_WRITE = `import { Writable } from "node:stream";
class FailingWrite extends Writable {
  constructor() {
    super({ highWaterMark: 1 });
  }
  _write() {
    this.emit("error", new Error("sync write fail"));
  }
}
const web = Writable.toWeb(new FailingWrite());
const outcome = await Promise.race([
  web.getWriter().write(new Uint8Array([120, 121])).then(
    () => "resolved",
    (error) => "rejected " + error.name + " " + error.message,
  ),
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("native sync write " + outcome);
`;

// The same reentrancy in the close path: the writable's _final emits 'error'
// synchronously, so end() retires the adapter before it returns and the
// close the sink recorded has to reject with that error.
const NATIVE_SYNC_ERROR_DURING_CLOSE = `import { Writable } from "node:stream";
class FailingFinal extends Writable {
  _write(chunk, encoding, done) {
    done();
  }
  _final() {
    this.emit("error", new Error("sync final fail"));
  }
}
const web = Writable.toWeb(new FailingFinal());
const outcome = await Promise.race([
  web.getWriter().close().then(
    () => "resolved",
    (error) => "rejected " + error.name + " " + error.message,
  ),
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("native sync close " + outcome);
`;

// And in the abort path: the writable's _destroy emits 'error' synchronously,
// so the destroy retires the adapter while it is still running. The abort
// resolves, as Node's writer.abort() does, and the destroy finishes on the
// stream it retained across the call.
const NATIVE_SYNC_ERROR_DURING_ABORT = `import { Writable } from "node:stream";
class FailingDestroy extends Writable {
  _write(chunk, encoding, done) {
    done();
  }
  _destroy() {
    this.emit("error", new Error("sync destroy fail"));
  }
}
const web = Writable.toWeb(new FailingDestroy());
const outcome = await Promise.race([
  web.getWriter().abort(new Error("stop")).then(
    () => "resolved",
    (error) => "rejected " + error.name + " " + error.message,
  ),
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("native sync abort " + outcome);
`;

// Creating the write's promise runs the async_hooks init callbacks. A hook
// that destroys the backpressured writable and emits its error there runs the
// adapter's end-of-stream handling before the write is recorded, so the
// write must reject with that error rather than wait for a 'drain' the
// destroyed stream never emits. Node resolves this write (the destroy clears
// its writableNeedDrain before the adapter reads it) and errors the web
// stream; the adapter answers it the way it answers a write whose own call
// retired it, with the recorded error.
const NATIVE_HOOK_DESTROY_DURING_WRITE = `import { Writable } from "node:stream";
import { createHook } from "node:async_hooks";
let armed = false;
class Stuck extends Writable {
  constructor() {
    super({ highWaterMark: 1 });
  }
  _write() {
    armed = true;
  }
}
const target = new Stuck();
target.on("error", () => {});
createHook({
  init(id, type) {
    if (armed && type === "PROMISE") {
      armed = false;
      const error = new Error("hook destroy");
      target.destroy(error);
      target.emit("error", error);
    }
  },
}).enable();
const web = Writable.toWeb(target);
const outcome = await Promise.race([
  web.getWriter().write(new Uint8Array([120, 121])).then(
    () => "resolved",
    (error) => "rejected " + error.name + " " + error.message,
  ),
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("hook destroy write " + outcome);
console.log("destroyed " + target.destroyed);
`;

// The same window when the hook only emits 'error': the end-of-stream
// handling retires the adapter before the write is recorded. Node leaves this
// write pending; the adapter rejects it with the emitted error so a write
// cannot strand.
const NATIVE_HOOK_ERROR_DURING_WRITE = `import { Writable } from "node:stream";
import { createHook } from "node:async_hooks";
let armed = false;
class Stuck extends Writable {
  constructor() {
    super({ highWaterMark: 1 });
  }
  _write() {
    armed = true;
  }
}
const target = new Stuck();
target.on("error", () => {});
createHook({
  init(id, type) {
    if (armed && type === "PROMISE") {
      armed = false;
      target.emit("error", new Error("hook error"));
    }
  },
}).enable();
const web = Writable.toWeb(target);
const outcome = await Promise.race([
  web.getWriter().write(new Uint8Array([120, 121])).then(
    () => "resolved",
    (error) => "rejected " + error.name + " " + error.message,
  ),
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("hook error write " + outcome);
console.log("destroyed " + target.destroyed);
`;

// A hook that destroys the backpressured writable without emitting 'error',
// over a _destroy that holds its callback until the write settles: the
// stream is errored and destroyed, but no 'error' or 'close' has run, so the
// adapter's end-of-stream handling has not reached the write. The write must
// still reject with the destroy's error, read from the stream's own state,
// rather than wait for a 'drain' that never comes. Node resolves this write
// (the destroy clears its writableNeedDrain before the adapter reads it).
const NATIVE_HOOK_DESTROY_ERROR_WITHHELD = `import { Writable } from "node:stream";
import { createHook } from "node:async_hooks";
let armed = false;
let release = null;
class Stuck extends Writable {
  constructor() {
    super({ highWaterMark: 1 });
  }
  _write() {
    armed = true;
  }
  _destroy(error, callback) {
    release = () => callback(error);
  }
}
const target = new Stuck();
target.on("error", () => {});
createHook({
  init(id, type) {
    if (armed && type === "PROMISE") {
      armed = false;
      target.destroy(new Error("boom"));
    }
  },
}).enable();
const web = Writable.toWeb(target);
const outcome = await Promise.race([
  web.getWriter().write(new Uint8Array([120, 121])).then(
    () => "resolved",
    (error) => "rejected " + error.name + " " + error.message,
  ),
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("withheld destroy error write " + outcome);
console.log("destroyed " + target.destroyed);
if (release) release();
`;

// The same window when the hook destroys the writable without an error: the
// stream is destroyed with no recorded error and no 'close' has run, so the
// write rejects with the AbortError of a premature close.
const NATIVE_HOOK_DESTROY_CLEAN_WITHHELD = `import { Writable } from "node:stream";
import { createHook } from "node:async_hooks";
let armed = false;
let release = null;
class Stuck extends Writable {
  constructor() {
    super({ highWaterMark: 1 });
  }
  _write() {
    armed = true;
  }
  _destroy(error, callback) {
    release = () => callback(error);
  }
}
const target = new Stuck();
target.on("error", () => {});
createHook({
  init(id, type) {
    if (armed && type === "PROMISE") {
      armed = false;
      target.destroy();
    }
  },
}).enable();
const web = Writable.toWeb(target);
const outcome = await Promise.race([
  web.getWriter().write(new Uint8Array([120, 121])).then(
    () => "resolved",
    (error) => "rejected " + error.name,
  ),
  new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
]);
console.log("withheld clean destroy write " + outcome);
console.log("destroyed " + target.destroyed);
if (release) release();
`;

async function run(source: string): Promise<{ stdout: string; stderr: string; code: number }> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-writable-to-web-robustness-"));
  const entry = join(outDir, "main.mjs");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return { stdout: "", stderr: "", code: -1 };
  try {
    const { stdout, stderr } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failed.stdout ?? "", stderr: failed.stderr ?? "", code: failed.code ?? -1 };
  }
}

test("a finish without a close rejects a write waiting on drain", async () => {
  const { stdout } = await run(FINISH_PENDING);
  expect(stdout).toContain("finish pending rejected AbortError ABORT_ERR");
});

test("a synchronous error during write settles the write", async () => {
  const { stdout } = await run(SYNC_ERROR_DURING_WRITE);
  expect(stdout).toContain("sync error resolved");
});

test("a finish emitted inside end settles the close", async () => {
  const { stdout } = await run(SYNC_FINISH_ON_CLOSE);
  expect(stdout).toContain("sync finish close resolved");
});

test("a synchronous error inside a native write settles the write", async () => {
  const { stdout, code } = await run(NATIVE_SYNC_ERROR_DURING_WRITE);
  expect(code).toBe(0);
  expect(stdout).toContain("native sync write rejected Error sync write fail");
});

test("a synchronous error inside a native close settles the close", async () => {
  const { stdout, code } = await run(NATIVE_SYNC_ERROR_DURING_CLOSE);
  expect(code).toBe(0);
  expect(stdout).toContain("native sync close rejected Error sync final fail");
});

test("a synchronous error inside a native abort settles the abort", async () => {
  const { stdout, code } = await run(NATIVE_SYNC_ERROR_DURING_ABORT);
  expect(code).toBe(0);
  expect(stdout).toContain("native sync abort resolved");
});

test("a destroy from an async_hooks init callback settles a backpressured write", async () => {
  const { stdout, code } = await run(NATIVE_HOOK_DESTROY_DURING_WRITE);
  expect(code).toBe(0);
  expect(stdout).toContain("hook destroy write rejected Error hook destroy");
  expect(stdout).toContain("destroyed true");
});

test("an error emitted from an async_hooks init callback settles a backpressured write", async () => {
  const { stdout, code } = await run(NATIVE_HOOK_ERROR_DURING_WRITE);
  expect(code).toBe(0);
  expect(stdout).toContain("hook error write rejected Error hook error");
});

test("a destroy with an error and no 'error' event from an async_hooks init callback rejects a backpressured write", async () => {
  const { stdout, code } = await run(NATIVE_HOOK_DESTROY_ERROR_WITHHELD);
  expect(code).toBe(0);
  expect(stdout).toContain("withheld destroy error write rejected Error boom");
  expect(stdout).toContain("destroyed true");
});

test("a destroy without an error from an async_hooks init callback rejects a backpressured write with AbortError", async () => {
  const { stdout, code } = await run(NATIVE_HOOK_DESTROY_CLEAN_WITHHELD);
  expect(code).toBe(0);
  expect(stdout).toContain("withheld clean destroy write rejected AbortError");
  expect(stdout).toContain("destroyed true");
});
