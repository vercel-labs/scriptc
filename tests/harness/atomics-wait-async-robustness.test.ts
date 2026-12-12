/* Atomics.waitAsync robustness (scriptc-only, sanitized where it matters).
 *
 * The result promise is created after the wait is registered, so its
 * async_hooks PROMISE init callbacks run outside the wait bucket's lock: a
 * hook may use Atomics on the same location (this program notifies it from
 * the init callback) without deadlocking the bucket. A hook that throws
 * leaves no waiter or reference behind either.
 *
 * Each thread's waitAsync wake pipe is a temporary pair of descriptors: it
 * closes when the thread's last waiter settles and when the thread's loop
 * tears down, so many short-lived workers (each waiting once) leave the
 * process's descriptor count unchanged.
 */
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

async function compileAndRun(
  name: string,
  source: string,
  timeoutMs = 30_000,
): Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean }> {
  const key = createHash("sha256")
    .update(source)
    .update(sanitize ? "san" : "plain")
    .digest("hex")
    .slice(0, 16);
  const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests", `wait-async-robust-${key}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${name}.ts`);
  writeFileSync(file, source);
  const result = await compile(file, {
    outPath: join(outDir, name),
    outDir,
    sanitize,
    backend: "llvm",
  });
  if (!result.ok) {
    throw new Error(
      "waitAsync robustness program failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  try {
    const { stdout, stderr } = await execFileAsync(result.binaryPath, [], {
      encoding: "utf8",
      timeout: timeoutMs,
    });
    return { stdout, stderr: stripAsanFiberWarning(stderr), exitCode: 0, timedOut: false };
  } catch (err) {
    const e = err as {
      code?: unknown;
      signal?: unknown;
      killed?: boolean;
      stdout?: string;
      stderr?: string;
    };
    if (typeof e.code !== "number" && typeof e.signal !== "string") throw err;
    return {
      stdout: e.stdout ?? "",
      stderr: stripAsanFiberWarning(e.stderr ?? ""),
      exitCode: typeof e.code === "number" ? e.code : -1,
      timedOut: e.killed === true || e.signal === "SIGTERM",
    };
  }
}

/** Linux ASan's once-per-process context-swap warning (not program output). */
function stripAsanFiberWarning(s: string): string {
  return s.replace(
    /^==\d+==WARNING: ASan doesn't fully support makecontext\/swapcontext.*\n/gm,
    "",
  );
}

describe(`Atomics.waitAsync robustness (scriptc-only${sanitize ? ", sanitized" : ""})`, () => {
  test("a PROMISE init hook can use Atomics on the wait's location", async () => {
    const r = await compileAndRun(
      "init-atomics",
      `import { createHook } from "node:async_hooks";
import { Worker, isMainThread, parentPort } from "node:worker_threads";

if (!isMainThread) {
  parentPort!.postMessage("hi");
} else {
  const cells = new Int32Array(new SharedArrayBuffer(16));
  let ran = false;
  const hook = createHook({
    init(_id: number, type: string) {
      if (type !== "PROMISE" || ran) return;
      ran = true;
      // Node creates the result promise before it registers the waiter, so
      // this finds nothing to wake and returns 0; the wait then expires.
      // Notifying here must not deadlock on the wait bucket's lock either.
      console.log("notify", Atomics.notify(cells, 0, 1));
    },
  });
  hook.enable();
  const waited = Atomics.waitAsync(cells, 0, 0, 100);
  hook.disable();
  const keepAlive = setTimeout(() => {}, 200);
  if (waited.async) console.log("resolved", await waited.value);
  clearTimeout(keepAlive);
  const worker = new Worker(new URL(import.meta.url));
  await new Promise<void>((resolve) => worker.once("exit", () => resolve()));
  console.log("done");
}
`,
    );
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("notify 0\nresolved timed-out\ndone\n");
  });

  test("a throwing PROMISE init hook leaves no waiter behind", async () => {
    const r = await compileAndRun(
      "init-throw",
      `import { createHook } from "node:async_hooks";
import { Worker, isMainThread, parentPort } from "node:worker_threads";

if (!isMainThread) {
  parentPort!.postMessage("hi");
} else {
  const cells = new Int32Array(new SharedArrayBuffer(16));
  let ran = false;
  const hook = createHook({
    init(_id: number, type: string) {
      if (type !== "PROMISE" || ran) return;
      ran = true;
      throw new Error("boom");
    },
  });
  hook.enable();
  let caught = "none";
  try {
    Atomics.waitAsync(cells, 0, 0, 100);
  } catch (error) {
    caught = (error as Error).message;
  }
  hook.disable();
  const keepAlive = setTimeout(() => {}, 200);
  console.log("caught", caught);
  clearTimeout(keepAlive);
  const worker = new Worker(new URL(import.meta.url));
  await new Promise<void>((resolve) => worker.once("exit", () => resolve()));
  console.log("done");
}
`,
    );
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("caught boom\ndone\n");
  });

  test("an init hook that frees an earlier argument's value keeps it owned", async () => {
    const r = await compileAndRun(
      "init-free-earlier-argument",
      `import { createHook } from "node:async_hooks";

const holder: { view: Int32Array | null } = {
  view: new Int32Array(new SharedArrayBuffer(16)),
};
let dropped = false;
const hook = createHook({
  init(_id: number, type: string) {
    if (type !== "PROMISE" || dropped) return;
    dropped = true;
    // The call borrows its earlier argument for the enclosing call. This
    // drops the field's reference while the later argument, Atomics.waitAsync,
    // runs the PROMISE init callback; the enclosing call then reads the view.
    holder.view = null;
  },
});
function combine(view: Int32Array, pending: boolean): number {
  return Atomics.load(view, 0) + (pending ? 1 : 0);
}
hook.enable();
const combined = combine(holder.view!, Atomics.waitAsync(holder.view!, 0, 0, 100).async);
hook.disable();
console.log("combined", combined);
`,
    );
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("combined 1\n");
  });

  test("a notifier in the promise-creation window is not lost", async () => {
    const r = await compileAndRun(
      "registration-race",
      `import { createHook } from "node:async_hooks";
import { Worker, isMainThread, workerData } from "node:worker_threads";

interface Shared {
  cells: SharedArrayBuffer;
  sync: SharedArrayBuffer;
}

const ITERATIONS = 256;

if (!isMainThread) {
  const target = new Int32Array((workerData as Shared).cells);
  const sync = new Int32Array((workerData as Shared).sync);
  for (;;) {
    Atomics.wait(sync, 0, 0, 2000);
    if (Atomics.load(sync, 0) !== 1) continue;
    Atomics.store(target, 0, 1);
    Atomics.notify(target, 0, 1);
    Atomics.store(sync, 0, 0);
    Atomics.store(sync, 1, 1);
    Atomics.notify(sync, 1, 1);
  }
} else {
  const cells = new Int32Array(new SharedArrayBuffer(4));
  const sync = new Int32Array(new SharedArrayBuffer(8));
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { cells: cells.buffer, sync: sync.buffer },
  });
  let outcomes = "";
  for (let i = 0; i < ITERATIONS; i++) {
    Atomics.store(cells, 0, 0);
    Atomics.store(sync, 0, 0);
    Atomics.store(sync, 1, 0);
    let fired = false;
    const hook = createHook({
      init(_id: number, type: string) {
        if (type !== "PROMISE" || fired) return;
        fired = true;
        Atomics.store(sync, 0, 1);
        Atomics.notify(sync, 0, 1);
        // The worker may have stored its acknowledgement before this wait
        // begins, which makes Atomics.wait answer "not-equal" — the same
        // completed handshake, not a failure. Only a timeout is anomalous.
        if (Atomics.wait(sync, 1, 0, 5000) === "timed-out") outcomes += "!";
      },
    });
    hook.enable();
    const waited = Atomics.waitAsync(cells, 0, 0, 100);
    hook.disable();
    outcomes += waited.async ? "a" : waited.value === "not-equal" ? "n" : "t";
  }
  console.log("outcomes", outcomes);
  await worker.terminate();
  console.log("done");
}
`,
      120_000,
    );
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe(`outcomes ${"n".repeat(256)}\ndone\n`);
  });

  test.skipIf(process.platform !== "linux")(
    "short-lived workers leave the descriptor count unchanged",
    async () => {
      const r = await compileAndRun(
        "worker-fds",
        `import { existsSync, readdirSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const fdDir = existsSync("/proc/self/fd") ? "/proc/self/fd" : "/dev/fd";
const fdCount = (): number => readdirSync(fdDir).length;

if (!isMainThread) {
  const cells = new Int32Array((workerData as { buffer: SharedArrayBuffer }).buffer);
  const keepAlive = setTimeout(() => {}, 2000);
  const waited = Atomics.waitAsync(cells, 0, 0, 1000);
  parentPort!.postMessage("waiting");
  if (waited.async) await waited.value;
  clearTimeout(keepAlive);
} else {
  const buffer = new SharedArrayBuffer(4);
  const cells = new Int32Array(buffer);
  const one = (): Promise<void> =>
    new Promise((resolve, reject) => {
      Atomics.store(cells, 0, 0);
      const worker = new Worker(new URL(import.meta.url), { workerData: { buffer } });
      worker.on("message", (message: unknown) => {
        if (message !== "waiting") return;
        Atomics.store(cells, 0, 1);
        Atomics.notify(cells, 0, 1);
      });
      worker.on("exit", (code: number) => (code === 0 ? resolve() : reject(new Error(\`exit \${code}\`))));
      worker.on("error", reject);
    });
  await one();
  const before = fdCount();
  for (let i = 0; i < 32; i++) await one();
  const afterFirst = fdCount() - before;
  for (let i = 0; i < 32; i++) await one();
  const afterSecond = fdCount() - before;
  console.log("fds", afterFirst, afterSecond);
}
`,
        120_000,
      );
      expect(r.timedOut).toBe(false);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe("fds 0 0\n");
    },
  );

  test.skipIf(process.platform !== "linux")(
    "a worker that exits with a pending wait leaves no descriptors",
    async () => {
      const r = await compileAndRun(
        "pending-worker-fds",
        `import { existsSync, readdirSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const fdDir = existsSync("/proc/self/fd") ? "/proc/self/fd" : "/dev/fd";
const fdCount = (): number => readdirSync(fdDir).length;

if (!isMainThread) {
  const cells = new Int32Array((workerData as { buffer: SharedArrayBuffer }).buffer);
  const waited = Atomics.waitAsync(cells, 0, 0, 100000);
  if (waited.async) void waited.value;
  parentPort!.postMessage("registered");
  // Never settles: the worker's loop exhausts and tears down with the wait
  // still pending.
  await new Promise<void>(() => {});
} else {
  const buffer = new SharedArrayBuffer(4);
  const one = (): Promise<void> =>
    new Promise((resolve) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { buffer } });
      worker.on("exit", () => resolve());
      worker.on("error", () => resolve());
    });
  await one();
  const before = fdCount();
  for (let i = 0; i < 32; i++) await one();
  console.log("fds", fdCount() - before);
}
`,
        120_000,
      );
      expect(r.timedOut).toBe(false);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe("fds 0\n");
    },
  );
});
