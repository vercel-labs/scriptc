import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

// scriptc's Promise reject reason is `unknown extends T ? unknown : Error`.
// Inside a generic function the conditional stays symbolic, and a static
// build must still map the executor's parameters: the instance's binding
// decides the branch (Error for every concrete type argument).
async function compileStatic(source: string) {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-promise-executor-"));
  try {
    const entry = join(directory, "main.ts");
    writeFileSync(entry, source);
    const result = await compile(entry, {
      outDir: directory,
      outPath: join(directory, "program.ir"),
      outputKind: "ir",
      tier: "static-only",
    });
    return {
      ok: result.ok,
      errors: result.ok ? [] : result.diagnostics.map((d) => `${d.code}: ${d.message}`),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const EXECUTOR = `function run<T>(work: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    try {
      resolve(work());
    } catch (error) {
      reject(error as Error);
    }
  });
}
interface Result {
  value: string;
  count: number;
}
const result: Result = { value: "x", count: 1 };
run<Result>(() => result).then((value) => console.log(value.value));
`;

test("a generic function's Promise executor maps in a static build", async () => {
  const result = await compileStatic(EXECUTOR);
  expect(result.errors).toEqual([]);
  expect(result.ok).toBe(true);
});
