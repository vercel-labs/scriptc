import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test, vi } from "vitest";
import { compile } from "../src/index.js";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const execFileAsync = promisify(execFile);

/** Five workers of one statically compiled entry, each with its own module
 * bindings; the main thread keeps its own. Every worker reports a value
 * derived from its private counter, so a context shared between threads
 * changes the answers. */
async function buildAndRun(moduleContext: boolean): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-module-context-"));
  directories.push(dir);
  const entry = join(dir, "main.ts");
  await writeFile(
    entry,
    `import { Worker } from "node:worker_threads";
let mainCounter = 41;
const results: number[] = [];
const seeds = [5, 7, 5, 9, 7];
function next(index: number): void {
  if (index === seeds.length) {
    console.log(results.join(","));
    console.log("main", mainCounter);
    return;
  }
  const worker = new Worker(new URL("./task.js", import.meta.url), { workerData: seeds[index] });
  worker.on("message", (value: number) => {
    results.push(value);
    next(index + 1);
  });
  worker.on("error", () => {
    results.push(-1);
    next(index + 1);
  });
}
next(0);
`,
  );
  await writeFile(
    join(dir, "task.ts"),
    `import { parentPort, workerData } from "node:worker_threads";
let counter = 0;
const seen: number[] = [];
const label = "task";
counter += workerData as number;
seen.push(counter);
setTimeout(() => {
  counter += 1;
  seen.push(counter);
  parentPort!.postMessage(seen[0]! * 1000 + seen[1]! + label.length * 0);
}, 5);
`,
  );
  if (moduleContext) vi.stubEnv("SCRIPTC_MODULE_CONTEXT", "1");
  const outPath = join(dir, "program");
  const result = await compile(entry, { outDir: dir, outPath });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const { stdout } = await execFileAsync(outPath, [], { encoding: "utf8" });
  return stdout;
}

test("module context keeps every worker's module state private", async () => {
  // Each worker starts from zero: seed 5 -> 5006, 7 -> 7008 repeated, 9 -> 9010.
  const stdout = await buildAndRun(true);
  expect(stdout).toBe("5006,7008,5006,9010,7008\nmain 41\n");
});

test("the thread-local emission stays the default without the opt-in", async () => {
  const stdout = await buildAndRun(false);
  expect(stdout).toBe("5006,7008,5006,9010,7008\nmain 41\n");
});
