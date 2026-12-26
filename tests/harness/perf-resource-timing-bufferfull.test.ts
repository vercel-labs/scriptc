/* The resource-timing buffer-full drain, scriptc-only.
 *
 * A handler that raises setResourceTimingBufferSize on
 * 'resourcetimingbufferfull' makes room for the entries the buffer held when
 * it filled. The drain moves each held entry into the timeline exactly once,
 * in arrival order, and fires the event once per time the timeline is
 * actually full with entries still waiting.
 *
 * Node recopies the held list from its start on the next pass, so growing the
 * buffer there duplicates entries and re-fires the handler. That divergence
 * is deliberate, so the program is not a corpus case compared against Node:
 * it asserts scriptc's own output.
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

async function compileAndRun(name: string, source: string): Promise<string> {
  const key = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests", `resource-bufferfull-${key}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${name}.ts`);
  writeFileSync(file, source);
  const result = await compile(file, {
    outPath: join(outDir, name),
    outDir,
    backend: "llvm",
  });
  if (!result.ok) {
    throw new Error(
      "resource-timing program failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  const { stdout } = await execFileAsync(result.binaryPath, [], {
    encoding: "utf8",
    timeout: 60_000,
  });
  return stdout;
}

/** The program every case starts from: a two-entry buffer, five resources,
 * and a handler that grows the buffer. `grow` answers the size to set on the
 * handler's n-th call. */
function program(grow: string): string {
  return `import { performance } from "node:perf_hooks";

performance.setResourceTimingBufferSize(2);
const calls: string[] = [];
let full = 0;
performance.addEventListener("resourcetimingbufferfull", () => {
  full += 1;
  calls.push(\`full \${performance.getEntriesByType("resource").length}\`);
  performance.setResourceTimingBufferSize(${grow});
});

function entries(): string[] {
  return performance.getEntriesByType("resource").map((entry) => entry.name);
}

function resource(name: string): void {
  performance.markResourceTiming(
    { startTime: 0, endTime: 1, encodedBodySize: 1, decodedBodySize: 1 },
    name,
    "fetch",
    {},
    "",
    {},
    200,
  );
}

resource("a");
resource("b");
resource("c");
resource("d");
resource("e");
console.log("sync", JSON.stringify(entries()), JSON.stringify(calls));

setImmediate(() => {
  console.log("drained", JSON.stringify(entries()), JSON.stringify(calls));
  resource("f");
  setImmediate(() => console.log("again", JSON.stringify(entries()), JSON.stringify(calls)));
});
`;
}

/** The batch program the differential corpus used to hold: the buffer is
 * grown outside the handler (a synchronous setResourceTimingBufferSize) and a
 * second phase keeps the size at zero while the handler queues another
 * resource. Node refills the timeline with the same held entry there; scriptc
 * moves each entry once, so the case is asserted here instead of against
 * Node. */
const batchProgram = `import { performance } from "node:perf_hooks";

class Listener {
  handleEvent(event: { type: string; isTrusted: boolean }) {
    if (phase === "resize") events.push(\`object \${event.type} \${event.isTrusted}\`);
  }
}
const events: string[] = [];
let phase = "resize";

function entries(): string {
  return performance.getEntriesByType("resource").map((entry) => entry.name).join(",");
}

function resource(name: string): void {
  performance.markResourceTiming({ startTime: 0, endTime: 1 }, name, "fetch", {}, "", {}, 200);
}

performance.addEventListener("resourcetimingbufferfull", new Listener());
performance.addEventListener("resourcetimingbufferfull", () => {
  if (phase === "resize") events.push(\`resize \${entries()}\`);
});
performance.setResourceTimingBufferSize(1);
resource("A");
resource("B");
performance.setResourceTimingBufferSize(4);
console.log("resize sync", JSON.stringify(entries()), events.join(","));

setImmediate(() => {
  const listed = performance.getEntriesByType("resource");
  console.log("resize after", entries(), events.join(","), listed[1] === listed[2]);

  phase = "batch";
  events.length = 0;
  performance.clearResourceTimings();
  performance.setResourceTimingBufferSize(0);
  performance.addEventListener("resourcetimingbufferfull", () => {
    events.push(\`zero \${JSON.stringify(entries())}\`);
    resource("m");
  });
  resource("a");
  console.log("zero sync", JSON.stringify(entries()), events.join(","));
  setImmediate(() => {
    console.log("zero check", JSON.stringify(entries()), events.join(","));
  });
});
`;

/** A listener that clears the timeline and records an entry in the same
 * callback, every time it fires. The drain must not follow the pending list's
 * live length: every pass would leave the list as long as it found it and the
 * loop would never return to JavaScript. One pass is bounded, and the entry
 * recorded during it is the next pass's work, so a queued immediate still
 * runs. */
const churnProgram = `import { performance } from "node:perf_hooks";

let fired = 0;
performance.setResourceTimingBufferSize(1);
performance.markResourceTiming({ startTime: 0, endTime: 1 }, "a", "fetch", {}, "", {}, 200);
performance.addEventListener("resourcetimingbufferfull", () => {
  fired += 1;
  performance.clearResourceTimings();
  performance.markResourceTiming({ startTime: 0, endTime: 1 }, "churn", "fetch", {}, "", {}, 200);
});
performance.markResourceTiming({ startTime: 0, endTime: 1 }, "b", "fetch", {}, "", {}, 200);

setImmediate(() => {
  console.log("yielded", fired > 0);
  process.exit(0);
});
`;

describe("resource-timing buffer-full drain (scriptc-only)", () => {
  test("a handler that grows the buffer drains each held entry once", async () => {
    // Room for all three held entries arrives with the first event, so the
    // drain moves them without asking again and nothing is copied twice.
    const stdout = await compileAndRun("grow-once", program("6"));
    expect(stdout.trimEnd().split("\n")).toEqual([
      'sync ["a","b"] []',
      'drained ["a","b","c","d","e"] ["full 2"]',
      'again ["a","b","c","d","e","f"] ["full 2"]',
    ]);
  });

  test("a handler that grows the buffer in steps keeps them in order", async () => {
    // The first event makes room for one entry, the second for the rest: the
    // pass continues from where it stopped, so the entry moved first is not
    // moved again.
    const stdout = await compileAndRun("grow-steps", program("full === 1 ? 3 : 6"));
    expect(stdout.trimEnd().split("\n")).toEqual([
      'sync ["a","b"] []',
      'drained ["a","b","c","d","e"] ["full 2","full 3"]',
      'again ["a","b","c","d","e","f"] ["full 2","full 3"]',
    ]);
  });

  test("a listener that clears and records per callback does not stall the drain", async () => {
    // Unbounded, the drain would follow the live length: the listener leaves
    // the pending list as long as it found it on every pass. The queued
    // immediate is the witness — it runs only if the pass returns.
    const stdout = await compileAndRun("churn", churnProgram);
    expect(stdout).toContain("yielded true");
  });

  test("a buffer grown outside the handler holds each entry once", async () => {
    const stdout = await compileAndRun("batch", batchProgram);
    // The first phase grows the buffer before the drain runs; the held "B"
    // lands in the timeline once, and the handler fires once.
    expect(stdout).toContain("resize after A,B ");
    expect(stdout).not.toContain("A,B,B");
    // The second phase keeps the size at zero: nothing fits, the queued
    // entries are dropped, and the event does not repeat for them.
    expect(stdout).toContain("zero check");
    expect(stdout).not.toContain("zero zero");
  });
});
