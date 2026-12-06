import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

// A checked conversion reads a dictionary source's accessors while it
// copies. The key it read from may be gone by the time the getter returns
// (a getter that deletes its own property), and a throwing getter answers
// no value at all: neither may read the freed key or hand a null value to
// the type checker.
async function run(source: string, hidden: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-dict-getter-"));
  writeFileSync(join(dir, "hidden.mjs"), hidden);
  writeFileSync(join(dir, "main.ts"), source);
  const result = await compile(join(dir, "main.ts"), {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir: dir,
    outPath: join(dir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return "";
  const { stdout } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
  return stdout;
}

test("a self-removing dictionary getter's key survives the conversion read", async () => {
  const stdout = await run(
    `import { make } from "./hidden.mjs";
const rec: Record<string, string> = make();
console.log(JSON.stringify(rec));`,
    `export function make() {
  const key = "a_deliberately_long_dynamic_key_name" + "_that_is_heap_allocated_under_asan";
  const o = {};
  Object.defineProperty(o, key, {
    get() {
      delete o["a_deliberately_long_dynamic_key_name" + "_that_is_heap_allocated_under_asan"];
      return "value";
    },
    enumerable: true,
    configurable: true,
  });
  return o;
}`,
  );
  expect(stdout.trim()).toBe(
    `{"a_deliberately_long_dynamic_key_name_that_is_heap_allocated_under_asan":"value"}`,
  );
});

test("a throwing dictionary getter fails the conversion with its own error", async () => {
  const stdout = await run(
    `import { make } from "./hidden.mjs";
try {
  const rec: Record<string, string> = make();
  console.log("converted", Object.keys(rec).length);
} catch (error: any) {
  console.log(error.name, error.message);
}`,
    `export function make() {
  const o = {};
  Object.defineProperty(o, "boom", {
    get() { throw new Error("getter failed"); },
    enumerable: true,
    configurable: true,
  });
  return o;
}`,
  );
  expect(stdout.trim()).toBe("Error getter failed");
});

// A getter can delete its own property, a sibling before or after it, or
// several siblings, and can add properties. The conversion snapshots the
// source's keys before running any accessor and re-reads each key from the
// live object, skipping the ones gone by their turn, so no entry-table
// pointer outlives program code and a key an earlier getter deleted never
// reappears through the kept-source view that typed JSON and dynamic views
// read. Each shape runs in its own program so the check does not depend on
// another conversion's allocation history.
test("getter deletion and addition shapes convert without reading freed entries", async () => {
  const cases: Array<[string, string]> = [
    [
      "getterThenSibling",
      ['{"boom":"value-boom","after":"a"}', "boom,after", "boom,after undefined undefined"].join(
        "\n",
      ),
    ],
    [
      "siblingThenGetter",
      ['{"before":"b","boom":"value-boom"}', "before,boom", "before,boom undefined undefined"].join(
        "\n",
      ),
    ],
    [
      "getterThenSeveralSiblings",
      [
        '{"boom":"value-boom","s1":"1","s2":"2","s3":"3"}',
        "boom,s1,s2,s3",
        "boom,s1,s2,s3 1 undefined",
      ].join("\n"),
    ],
    [
      "getterDeletesSibling",
      ['{"boom":"value-boom","s2":"2"}', "boom,s2", "boom,s2 undefined undefined"].join("\n"),
    ],
    [
      "getterAddsProperty",
      ['{"boom":"value-boom","after":"a"}', "boom,after", "boom,after undefined undefined"].join(
        "\n",
      ),
    ],
    [
      "mutualDeleters",
      ['{"first":"1","tail":"t"}', "first,tail", "first,tail undefined undefined"].join("\n"),
    ],
  ];
  for (const [name, expected] of cases) {
    const stdout = await run(
      `import { ${name} } from "./hidden.mjs";
const rec: Record<string, string> = ${name}();
console.log(JSON.stringify(rec));
console.log(Object.keys(rec).join(","));
const view: any = rec;
console.log(Object.keys(view).join(","), String(view.s1), String(view.added));`,
      `function remove(o, key) {
  delete o[key];
}
function selfDeleting(o, name = "boom") {
  Object.defineProperty(o, name, {
    get() { remove(o, name); return "value-" + name; },
    enumerable: true,
    configurable: true,
  });
  return o;
}
export function getterThenSibling() {
  const o = {};
  selfDeleting(o);
  o.after = "a";
  return o;
}
export function siblingThenGetter() {
  const o = { before: "b" };
  selfDeleting(o);
  return o;
}
export function getterThenSeveralSiblings() {
  const o = {};
  selfDeleting(o);
  o.s1 = "1"; o.s2 = "2"; o.s3 = "3";
  return o;
}
export function getterDeletesSibling() {
  const o = {};
  Object.defineProperty(o, "boom", {
    get() { remove(o, "s1"); return "value-boom"; },
    enumerable: true,
    configurable: true,
  });
  o.s1 = "1"; o.s2 = "2";
  return o;
}
export function getterAddsProperty() {
  const o = {};
  Object.defineProperty(o, "boom", {
    get() { o.added = "new"; return "value-boom"; },
    enumerable: true,
    configurable: true,
  });
  o.after = "a";
  return o;
}
export function mutualDeleters() {
  const o = {};
  Object.defineProperty(o, "first", {
    get() { remove(o, "second"); remove(o, "first"); return "1"; },
    enumerable: true,
    configurable: true,
  });
  Object.defineProperty(o, "second", {
    get() { remove(o, "first"); return "2"; },
    enumerable: true,
    configurable: true,
  });
  o.tail = "t";
  return o;
}
`,
    );
    expect(stdout.trim(), name).toBe(expected);
  }
});
