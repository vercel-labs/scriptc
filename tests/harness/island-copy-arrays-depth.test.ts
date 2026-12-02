/* Island arrays crossing as copies must not recurse once per level
 * (finding 1566). The declared type of the island call's result is what
 * forces the copy, so the package runs in a Node island (the project marks
 * it) and the result is typed `number[][]`: the boundary emits
 * `nodeIsland.copyArrays` for the graph. A client-built chain that nests
 * hundreds of thousands of levels deep, or an array that contains itself,
 * reaches `scr_node_island_copy_arrays`; the copy walks an explicit frame
 * stack and remembers the arrays it copied, so the depth costs heap and the
 * cycle copies once.
 *
 * A graph that breaks the declared `number[][]` type (a chain is not a
 * grid, and a cycle is not an array of arrays of numbers) is then refused
 * by the boundary's checked conversion with its named TypeError, which is
 * the compiler's answer to a value that contradicts the program's own
 * types; Node, which does not check at run time, hands back the raw array.
 * The point of the row is that the native program no longer dies in the
 * copy: the recursive runtime segfaults on both graphs, the iterative one
 * reaches the named refusal. The grid case pins the copy's value semantics
 * against Node.
 * Needs a libnode pack in SCRIPTC_LIBNODE (libnode.ts). */
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { libnodePack } from "./libnode.js";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const project = join(repoRoot, "node_modules/.cache/scriptc-tests/island-copy-arrays-depth");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const skip = libnodePack() === null;
const packageDir = join(project, "node_modules/deepmx");
const depth = 300_000;

const island = `exports.grid = function () { return [[1, 2], [3]]; };
exports.deep = function (depth) {
  var root = [];
  var cursor = root;
  for (var i = 1; i < depth; i++) {
    var next = [];
    cursor.push(next);
    cursor = next;
  }
  return root;
};
exports.cycle = function () {
  var a = [];
  a.push(a);
  return a;
};
`;

const declarations = `export declare function grid(): number[][];
export declare function deep(depth: number): number[][];
export declare function cycle(): number[][];
`;

const deepProgram = `import { deep } from "deepmx";
console.log("start");
const rows: number[][] = deep(Number(process.argv[2] ?? "300000"));
let levels = 0;
let cursor: any = rows;
while (Array.isArray(cursor) && cursor.length > 0) {
  levels += 1;
  cursor = cursor[0];
}
console.log("deep", levels);
`;

const cycleProgram = `import { cycle } from "deepmx";
console.log("start");
const ring: number[][] = cycle();
const anyRing: any = ring;
console.log("cycle", anyRing.length, anyRing[0] === anyRing);
`;

const gridProgram = `import { grid } from "deepmx";
const g: number[][] = grid();
console.log(g.length, g[0].length, g[1][0], JSON.stringify(g));
`;

function writeProject(): void {
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(
    join(packageDir, "package.json"),
    JSON.stringify({ name: "deepmx", version: "0.0.0", main: "index.js" }, null, 1),
  );
  writeFileSync(join(packageDir, "index.js"), island);
  writeFileSync(join(packageDir, "index.d.ts"), declarations);
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify(
      {
        name: "island-copy-depth-cell",
        private: true,
        type: "module",
        scriptc: { packages: { deepmx: "node" } },
      },
      null,
      1,
    ),
  );
  writeFileSync(join(project, "deep.ts"), deepProgram);
  writeFileSync(join(project, "cycle.ts"), cycleProgram);
  writeFileSync(join(project, "grid.ts"), gridProgram);
}

async function build(entry: string): Promise<string> {
  const result = await compile(join(project, entry), {
    outPath: join(project, entry.replace(/\.ts$/, "")),
    outDir: project,
    sanitize,
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return result.binaryPath;
}

const oracle = (): Promise<string> =>
  execFileAsync(
    process.execPath,
    [
      "-e",
      `const lib = require(${JSON.stringify(join(packageDir, "index.js"))});
const g = lib.grid();
console.log(g.length, g[0].length, g[1][0], JSON.stringify(g));`,
    ],
    { encoding: "utf8" },
  ).then((r) => r.stdout);

describe.skipIf(skip)("island array copies", () => {
  test("a deep or cyclic client graph is refused by name instead of overflowing", async () => {
    writeProject();
    const deep = await build("deep.ts");
    let deepRefused = false;
    try {
      await execFileAsync(deep, [String(depth)], { encoding: "utf8" });
    } catch (error) {
      deepRefused = true;
      const e = error as {
        code?: number;
        signal?: string | null;
        stdout?: string;
        stderr?: string;
      };
      expect(e.signal ?? null).toBeNull();
      expect(e.code).toBe(1);
      expect(e.stdout).toContain("start");
      expect(e.stderr).toContain("expected number at $[0][0], got array");
    }
    expect(deepRefused).toBe(true);
    const cycle = await build("cycle.ts");
    let cycleRefused = false;
    try {
      await execFileAsync(cycle, [], { encoding: "utf8" });
    } catch (error) {
      cycleRefused = true;
      const e = error as {
        code?: number;
        signal?: string | null;
        stdout?: string;
        stderr?: string;
      };
      expect(e.signal ?? null).toBeNull();
      expect(e.code).toBe(1);
      expect(e.stdout).toContain("start");
      expect(e.stderr).toContain("expected number at $[0][0], got array");
    }
    expect(cycleRefused).toBe(true);
  }, 300_000);

  test("a grid that meets its declared type copies exactly", async () => {
    writeProject();
    const binary = await build("grid.ts");
    const native = await execFileAsync(binary, [], { encoding: "utf8" });
    expect(native.stdout).toBe(await oracle());
    expect(native.stdout).toBe("2 2 3 [[1,2],[3]]\n");
  }, 120_000);
});
