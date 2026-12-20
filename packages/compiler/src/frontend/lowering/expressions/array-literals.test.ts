/* The destructuring pattern's positional build follows the literal through
 * the wrappers Node erases, and a conditional's ARMS wear those wrappers
 * too: `ok ? ([...bytes]) : [9, 10]` and `ok ? [...bytes]! : [9, 10]` are
 * the same value at run time as the unwrapped source, so they lower
 * identically instead of refilling the fixed-tuple spread fence. The
 * value-position and assignment forms keep their fence: neither reads the
 * value by position. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import type { IrModule } from "../../../ir/ir.js";
import { compile, deserializeModule } from "../../../index.js";

const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function lowerProgram(source: string): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-array-literals-")));
  dirs.push(dir);
  await writeFile(join(dir, "main.ts"), source);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.ts"), {
    outDir: dir,
    outPath,
    outputKind: "ir",
    tier: "static-only",
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
  // The scratch directory is the one thing two runs cannot share: a global's
  // source scope records it, and nothing else in the module does.
  return deserializeModule((await readFile(outPath, "utf8")).replaceAll(dir, "<dir>"));
}

/** The module without the fields that record where the source said it: the
 * file's path, each node's position, and the spans a declaration's scope
 * covers. What the lowering decided, not where it read it. */
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shape);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !DROPPED.has(key))
      .map(([key, inner]) => [key, shape(inner)]),
  );
}

const DROPPED = new Set(["loc", "sourceFile", "start", "end"]);

const head = `const bytes = new Uint8Array([1, 2]);
const ok = true;
`;
const tail = `console.log(x, y);
`;

test("a wrapped variable-length spread arm lowers like the unwrapped source", async () => {
  // Each pair differs only in the wrappers around one arm, so the two
  // lowerings have to agree; a plain baseline per arm ORDER keeps the
  // comparison honest.
  const pairs = [
    {
      plain: "(ok ? [...bytes] : [9, 10])",
      wrapped: ["(ok ? ([...bytes]) : [9, 10])", "(ok ? [...bytes]! : [9, 10])"],
    },
    {
      plain: "(ok ? [9, 10] : [...bytes])",
      wrapped: ["(ok ? [9, 10] : ([...bytes]))", "(ok ? [9, 10] : [...bytes]!)"],
    },
  ];
  for (const { plain: plainArm, wrapped } of pairs) {
    const plain = await lowerProgram(
      `${head}const [x, y] = ${plainArm} as [number, number];\n${tail}`,
    );
    for (const arm of wrapped) {
      const lowered = await lowerProgram(
        `${head}const [x, y] = ${arm} as [number, number];\n${tail}`,
      );
      expect(shape(lowered), arm).toEqual(shape(plain));
    }
  }
});

test("the value-position and assignment forms keep their spread fence", async () => {
  await expect(
    lowerProgram(`${head}const copy = [...bytes] as [number, number];\nconsole.log(copy);\n`),
  ).rejects.toThrow(/SC1090/);
  await expect(
    lowerProgram(
      `${head}let x = 0;\nlet y = 0;\n[x, y] = [...bytes] as [number, number];\n${tail}`,
    ),
  ).rejects.toThrow(/SC1090/);
});
