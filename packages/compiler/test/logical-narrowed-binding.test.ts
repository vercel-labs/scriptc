// A `let` binding narrowed to a literal by the checker can be written by a
// closure before the pair runs. The flow type is then not the value's type:
// folding the pair on it would answer one operand while the program's value
// selects the other, dropping a call the left operand's runtime value
// requires. The pair keeps the ordinary lowering, which names the mixed
// operand kinds it cannot represent (SC1042) instead of compiling a wrong
// answer.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { compile } from "../src/index.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function compileSource(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-logical-narrowed-"));
  directories.push(dir);
  const entry = join(dir, "main.ts");
  await writeFile(entry, source);
  return compile(entry, {
    entry,
    outDir: dir,
    outPath: join(dir, "program.ll"),
    outputKind: "llvm",
  });
}

test("a writable binding's narrowed literal does not fold the pair", async () => {
  const result = await compileSource(`
let ok = false;
const state = {
  arm(): number {
    ok = true;
    return 0;
  },
};
function check(): string {
  console.log("check ran");
  return "yes";
}
state.arm();
console.log(ok && check());
`);
  // The callback made `ok` true, so the program's value is check()'s. The
  // checker still types the pair from the `false` it saw at the declaration,
  // so no lowering can represent both answers; the build says so rather than
  // dropping the call.
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC1042");
});

test("a const binding keeps its literal type and still folds", async () => {
  const result = await compileSource(`
const zero = 0;
function check(): string {
  console.log("check ran");
  return "yes";
}
console.log(zero && check());
`);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
});

test("a declared all-falsy type folds even when written later", async () => {
  const result = await compileSource(`
let missing: null | undefined = null;
const state = {
  clear(): void {
    missing = undefined;
  },
};
function check(): string {
  console.log("check ran");
  return "yes";
}
state.clear();
console.log(missing && check());
`);
  // Both values the declared type holds select the left operand, so folding
  // is sound however the callback wrote it.
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
});
