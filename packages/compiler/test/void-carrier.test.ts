import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";
import type { IrFunction, IrModule } from "../src/ir/ir.js";
import { everyStmtList } from "../src/ir/traverse.js";

async function compileToIr(source: string, file = "main.mjs"): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-void-carrier-"));
  try {
    const entry = join(dir, file);
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const mod = deserializeModule(await readFile(outPath, "utf8"));
    expect(validateModule(mod)).toEqual([]);
    return mod;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function refusal(source: string, file = "main.mjs"): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-void-carrier-"));
  try {
    const entry = join(dir, file);
    await writeFile(entry, source);
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    return result.ok ? [] : result.diagnostics.map((d) => `${d.code}: ${d.message}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function countKind(mod: IrModule, kind: string): number {
  let count = 0;
  for (const fn of mod.functions)
    everyStmtList(fn.body, {
      expr: (e) => {
        if (e.kind === kind) count++;
        return true;
      },
      stmt: () => true,
    });
  return count;
}

const ALLOWLIST = "not a named function or method with a declared void return";

test("a named function declaration's read result is carried", async () => {
  const mod = await compileToIr(`/** @returns {void} */
function answer() { return 42; }
console.log(answer());
`);
  expect(countKind(mod, "dynCall")).toBeGreaterThan(0);
});

test("a class method's and an object method's read result are carried", async () => {
  const mod = await compileToIr(`class C {
  /** @returns {void} */
  answer() { return 42; }
}
const o = { /** @returns {void} */ answer() { return 42; } };
console.log(new C().answer(), o.answer());
`);
  expect(countKind(mod, "dynCall")).toBeGreaterThan(0);
});

test("a typed void function or method that returns an erased value keeps it", async () => {
  const mod = await compileToIr(
    `function answer(): void {
  return 42 as never;
}
class Counter {
  count(): void {
    return 7 as never;
  }
}
console.log(answer(), new Counter().count());
`,
    "main.ts",
  );
  const answer = mod.functions.find((fn: IrFunction) => fn.name === "answer");
  const count = mod.functions.find((fn: IrFunction) => fn.name.endsWith("count"));
  expect(answer?.returnType.kind).toBe("dyn");
  expect(count?.returnType.kind).toBe("dyn");
});

test("a discarded call to a named function keeps the erased ABI", async () => {
  const mod = await compileToIr(`/** @returns {void} */
function answer() { return 42; }
answer();
console.log("done");
`);
  expect(countKind(mod, "dynCall")).toBe(0);
});

test("a function expression bound to a variable carries its read result", async () => {
  const mod = await compileToIr(`/** @type {() => void} */
var answer = function () { return 42; };
console.log(answer());
`);
  expect(countKind(mod, "dynCall")).toBeGreaterThan(0);
});

test("a written binding, a parameter, a field, an optional call, a choice, a tag and a getter are refused", async () => {
  for (const [name, source] of [
    [
      "written binding",
      `/** @type {() => void} */ let value = () => 42;\nvalue = () => 7;\nconsole.log(value());`,
    ],
    [
      "parameter",
      `/** @param {() => void} check */\nfunction guard(check) { return Boolean(check({ path: "/" })); }\nconsole.log(guard(() => 42));`,
    ],
    [
      "field",
      `/** @type {{ cb: () => void }} */ const o = { cb: () => 42 };\nconsole.log(o.cb());`,
    ],
    ["optional", `/** @type {() => void} */ const value = () => 42;\nconsole.log(value?.());`],
    [
      "choice",
      `/** @type {() => void} */ const value = () => 42;\nconst other = () => 7;\nconsole.log((true ? value : other)());`,
    ],
    [
      "tag",
      `/** @type {(s: TemplateStringsArray) => void} */ const tag = (s) => s[0].length;\nconsole.log(tag\`ab\`);`,
    ],
    [
      "getter",
      `/** @type {() => void} */ const value = () => 42;\nconst o = { get v() { return value(); } };\nconsole.log(o.v);`,
    ],
  ] as const) {
    const messages = await refusal(source);
    expect(
      messages.some((m) => m.includes(ALLOWLIST) || m.includes("getter") || m.includes("tag")),
      name,
    ).toBe(true);
  }
});

test("a callee whose body answers undefined compiles", async () => {
  const mod = await compileToIr(`const tag = (...args) => {
  console.log(args.length);
};
console.log(tag(1, 2));
`);
  expect(mod.functions.length).toBeGreaterThan(0);
});

test("a property-held function that can be replaced is refused", async () => {
  const messages = await refusal(`const holder = { cb: (() => {}) satisfies () => void };
holder.cb = () => true;
console.log(Boolean(holder.cb()));
`);
  expect(messages.some((m) => m.includes(ALLOWLIST))).toBe(true);
});

test("a declaration file's free function keeps its native lowering", async () => {
  const mod = await compileToIr(
    `import { unlinkSync } from "node:fs";
const removed = unlinkSync("missing-void-carrier.tmp");
console.log(typeof removed);
`,
    "main.ts",
  );
  expect(countKind(mod, "dynCall")).toBe(0);
});

test("a host callback keeps its void ABI even where a void result is read", async () => {
  const mod = await compileToIr(`/** @returns {void} */
function answer() { return 42; }
console.log(answer());
setTimeout(() => 43, 1);
`);
  const lifted = mod.functions.filter((fn: IrFunction) => fn.name.startsWith("%fn."));
  expect(lifted.some((fn) => fn.returnType.kind === "void")).toBe(true);
});
