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

test("a comma expression does not hide a writable binding's literal", async () => {
  const result = await compileSource(`
let ok = false;
const state = {
  arm(): number {
    ok = true;
    return 0;
  },
};
function side(): number {
  return 1;
}
function check(): string {
  console.log("check ran");
  return "yes";
}
state.arm();
console.log((side(), ok) && check());
`);
  // The comma's value is `ok`, whose flow type is the checker's stale
  // `false`; the callback made it true, so the pair must not fold.
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC1042");
});

test("a const copy of a callback-mutated binding does not fold", async () => {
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
const copy = ok;
console.log(copy && check());
`);
  // The const holds the runtime value the callback wrote (true), whatever
  // its literal flow/declared type says; only a literal initializer may fold.
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC1042");
});

test("nested const copies of a callback-mutated binding do not fold", async () => {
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
const first = ok;
const second = first;
const third = second;
console.log(third && check());
`);
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC1042");
});

test("nested const copies of a literal still fold", async () => {
  const result = await compileSource(`
const first = false;
const second = first;
const third = second;
function check(): string {
  console.log("check ran");
  return "yes";
}
console.log(third && check());
`);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
});

test("an await between the narrowing and the copy does not fold", async () => {
  const result = await compileSource(`
let ok: false = false;
const state = {
  arm(): number {
    ok = true as any;
    return 0;
  },
};
function check(): string {
  console.log("check ran");
  return "yes";
}
async function run(): Promise<void> {
  state.arm();
  const copy = await Promise.resolve(ok);
  console.log(copy && check());
}
void run();
`);
  // The awaited value comes from a binding a callback wrote before the copy;
  // the initializer is not a literal.
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC1042");
});

test("a declared all-falsy type lowers through its union", async () => {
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
  // The operand is union-typed, so it takes the ordinary union lowering
  // rather than the literal fold, and its runtime value decides the pair.
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
});

test("a member read narrowed past its declared type does not fold the pair", async () => {
  const result = await compileSource(`
type Gate = { open: "yes" | "" };
const gate: Gate = { open: "yes" };
function closeGate(): void {
  gate.open = "";
}
function grant(): number {
  console.log("grant ran");
  return 1;
}
if (gate.open === "yes") {
  closeGate();
  console.log(gate.open && grant());
}
`);
  // closeGate made the member "", so the pair's value is the left operand.
  // The checker still types it from the "yes" it saw before the call; the
  // build says so rather than always calling grant().
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC1042");
});

test("a member read does not fold on its literal flow type", async () => {
  const result = await compileSource(`
const cfg: { readonly flag: true } = { flag: true };
function check(): string {
  console.log("check ran");
  return "yes";
}
console.log(cfg.flag && check());
`);
  // The declared type is `true`, but a callback can still write the member
  // through an untyped or `any`-typed alias, so the flow type is not the
  // value's type.
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC1042");
});

test("a member written through an any-cast does not fold the pair", async () => {
  const result = await compileSource(`
const gate: { readonly open: true } = { open: true };
const close = (): void => {
  (gate as { open: boolean }).open = false;
};
function audit(): { ok: true } {
  console.log("audit ran");
  return { ok: true };
}
close();
console.log(gate.open && audit());
`);
  // close made the member false, so the program's value is the left
  // operand. Folding on the declared/flow `true` would always call audit.
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("SC1042");
});
