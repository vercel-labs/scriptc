/* The standard library's inline type literals are records only where
 * TypeScript and Node publish the declaration: `{ async: false; value: ... }`
 * in lib.es2024.sharedmemory.d.ts is Atomics.waitAsync's immediate result,
 * which a program reads (tests/corpus/wait-async-result-type.ts pins it). A
 * literal written in scriptc's ambient overrides describes a surface the
 * compiler fences (`{ handleEvent(event: Event): void }` for
 * addEventListener, in the fallback declarations a project without
 * @types/node compiles against), so it must not become a record: mapping it
 * turned a union of a class, a collection and a callback into class arms
 * beside a record and refused ordinary `instanceof` programs (SC1090).
 *
 * The shape needs the real compiler and the differential oracle, so it runs
 * here rather than as a corpus program. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const outDir = join(
  import.meta.dirname,
  "../../node_modules/.cache/scriptc-tests/fallback-literals",
);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

async function compiledStdout(name: string, source: string): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), `scriptc-fallback-literal-${name}-`));
  const file = join(dir, `${name}.ts`);
  writeFileSync(file, source);
  try {
    const outPath = join(outDir, name);
    const result = await compile(file, { outPath, outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return (await execFileAsync(outPath, [], { encoding: "utf8" })).stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a fallback declaration literal beside a class keeps the dynamic class test", async () => {
  // A class, a Map, a callback and AbortSignal — an interface that brings the
  // fallback's `{ handleEvent(event: Event): void }` into the union. While
  // that literal mapped to a record, the union became class arms beside a
  // record and `instanceof` refused the program.
  const stdout = await compiledStdout(
    "fallback-callback-union",
    [
      "type Peer = Link | Map<string, (x: number) => string> | AbortSignal | (() => number);",
      "class Link {",
      "  constructor(readonly id: number) {}",
      "}",
      "const peer: Peer | undefined = new Link(3);",
      "const boxed: Peer = new Map<string, (x: number) => string>();",
      "const handler: Peer = () => 7;",
      "console.log(peer instanceof Link, boxed instanceof Link, handler instanceof Link);",
      "console.log(typeof peer, typeof boxed, typeof handler);",
      "",
    ].join("\n"),
  );
  expect(stdout).toBe("true false false\nobject object function\n");
});
