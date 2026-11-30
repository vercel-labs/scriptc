/* map.keys().next().value / map.values().next().value fold to the map's
 * first live entry. Reading it must start at the map's cached live head, the
 * way its own iterator does: starting at physical slot 0 rescans the deleted
 * prefix on every call and turns a FIFO drain (read first key, delete it,
 * repeat) quadratic. Node is linear; the compiled program must be too. */
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

const PROGRAM = `const n = Number(process.argv[2]);
const map = new Map<number, number>();
for (let i = 0; i < n; i++) map.set(i, i);
const start = performance.now();
let drained = 0;
for (;;) {
  const key = map.keys().next().value;
  if (key === undefined) break;
  const value = map.values().next().value;
  if (value !== undefined) drained++;
  map.delete(key);
}
console.log(JSON.stringify({ n, drained, size: map.size, ms: performance.now() - start }));
`;

interface Timed {
  n: number;
  drained: number;
  size: number;
  ms: number;
}

function parse(stdout: string): Timed {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  return JSON.parse(line) as Timed;
}

test("a FIFO drain reads the first entry in amortized linear time", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-map-iterator-first-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(entry, PROGRAM);
  const built = await compile(entry, {
    backend: "llvm",
    sanitize,
    outDir,
    outPath: join(outDir, process.platform === "win32" ? "program.exe" : "program"),
  });
  expect(built.ok, JSON.stringify(built.diagnostics)).toBe(true);
  if (!built.ok) return;
  const runCompiled = async (n: number): Promise<Timed> => {
    const { stdout } = await execFileAsync(built.binaryPath, [String(n)], {
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return parse(stdout);
  };
  const runNode = async (n: number): Promise<Timed> => {
    const { stdout } = await execFileAsync(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", entry, String(n)],
      { encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
    );
    return parse(stdout);
  };
  const sizes = [10_000, 100_000];
  const node = await Promise.all(sizes.map(runNode));
  const native = await Promise.all(sizes.map(runCompiled));
  for (const result of [...node, ...native]) {
    expect(result.drained).toBe(result.n);
    expect(result.size).toBe(0);
  }
  const growth = (results: Timed[]): number => results[1]!.ms / Math.max(results[0]!.ms, 0.5);
  // A quadratic scan crosses the 100k drain in minutes; a linear one takes
  // milliseconds (sanitized builds a little longer), so the additive bound
  // separates linear from quadratic without depending on the timer's floor at
  // 10k. Node is only an oracle here: its own drain measured superlinear on
  // Node 24.22.1, so the compiled drain is bounded by the same additive
  // growth and must not be slower than Node.
  expect(node[1]!.ms).toBeLessThan(30_000);
  expect(native[1]!.ms).toBeLessThan(sanitize ? 20_000 : 5_000);
  expect(native[1]!.ms).toBeLessThan(native[0]!.ms * 30 + 250);
  expect(native[1]!.ms).toBeLessThan(node[1]!.ms + 200);
  expect(growth(native)).toBeLessThan(30);
}, 300_000);
