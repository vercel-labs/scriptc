// Regressions for the package-record member pruning review: a demand that
// arrives late through an edge, an opaque destination, arrays under
// JSON.stringify, and source order around a pruned initializer. The package
// is TypeScript source, which is what the narrowing applies to.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { compile, setProvenanceSources } from "../src/index.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  setProvenanceSources(null);
  delete process.env["SCRIPTC_PACKAGE_MEMBER_BUDGET"];
});

/** Compiles a program against a TypeScript-source package and answers its IR
 * text with every temp path folded away. */
async function ir(packageSource: string, main: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-package-findings-"));
  dirs.push(dir);
  const pkgDir = join(dir, "node_modules", "pkg");
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    join(dir, "node_modules", "pkg", "package.json"),
    JSON.stringify({ name: "pkg", version: "1.0.0", types: "index.ts" }),
  );
  writeFileSync(join(pkgDir, "index.ts"), packageSource);
  // The package is mapped from its source, as a provenance package is.
  setProvenanceSources({
    packages: [
      {
        name: "pkg",
        version: "1.0.0",
        repo: "https://example.invalid/pkg",
        commit: "0000000",
        dir: pkgDir,
        entries: { pkg: join(pkgDir, "index.ts") },
      },
    ],
    notes: [],
  });
  const entry = join(dir, "main.ts");
  writeFileSync(entry, main);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return readFileSync(outPath, "utf8").split(dir).join("<dir>");
}

const ROW_PACKAGE = `
export interface Row {
  value: number;
  toJSON(): { value: number };
}
export declare function makeRow(): Row;
`;

describe("package record member pruning regressions", () => {
  test("a deny flag carried by a late demand stays when the work budget trips", async () => {
    // The demand for 'deny' arrives after the flow edges were walked; with
    // no budget the analysis keeps every member instead of pruning it.
    process.env["SCRIPTC_PACKAGE_MEMBER_BUDGET"] = "0";
    const text = await ir(
      `
export interface Inner { deny?: boolean; value: number }
export interface Outer { inner: Inner }
export function check(outer: Outer): boolean { return outer.inner.deny === true }
`,
      `import { check } from "pkg";
const outer = { inner: { deny: true, value: 1 } };
console.log(check(outer));
`,
    );
    expect(text).toContain('"deny"');
  });

  test("a value passed to an unknown parameter keeps its toJSON hook", async () => {
    const text = await ir(
      ROW_PACKAGE,
      `import { makeRow } from "pkg";
function show(value: unknown): string { return JSON.stringify(value); }
console.log(show(makeRow()));
`,
    );
    expect(text).toContain('"toJSON"');
    // The hook's RESULT is what a serializer prints: an anonymous result
    // type narrowed to no members would print '{}'.
    const records = [...text.matchAll(/\{"id":"([^"]+)","fields":\[(.*?)\]\}/g)];
    expect(records.length).toBeGreaterThan(0);
    for (const [, , fields] of records) expect(fields).not.toBe("");
  });

  test("JSON.stringify of an array keeps the elements' toJSON hook", async () => {
    const text = await ir(
      ROW_PACKAGE,
      `import { makeRow } from "pkg";
console.log(JSON.stringify([makeRow()]));
`,
    );
    expect(text).toContain('"toJSON"');
    const records = [...text.matchAll(/\{"id":"([^"]+)","fields":\[(.*?)\]\}/g)];
    for (const [, , fields] of records) expect(fields).not.toBe("");
  });

  test("a conversion into a local interface demands the members it copies", async () => {
    // The local interface's shape needs `value`; the program never reads it,
    // but the conversion copies it, so the source must keep it.
    const text = await ir(
      ROW_PACKAGE,
      `import { makeRow } from "pkg";
interface Local { value: number }
const row = makeRow();
const local: Local = row;
console.log(typeof local);
`,
    );
    expect(text).toContain('"value"');
  });

  test("a pruned initializer's effect runs before a retained value", async () => {
    const text = await ir(
      `export interface Data { value: number; other: number }`,
      `import type { Data } from "pkg";
declare function prunedEffect(): number;
declare function retainedValue(): number;
const data: Data = { other: prunedEffect(), value: retainedValue() };
console.log(data.value);
`,
    );
    const effect = text.indexOf("prunedEffect");
    const retained = text.indexOf("retainedValue");
    expect(effect).toBeGreaterThanOrEqual(0);
    expect(retained).toBeGreaterThanOrEqual(0);
    expect(effect).toBeLessThan(retained);
  });
});

describe("package member reachability review regressions", () => {
  test("a deferred package object member's body contributes its field reads", async () => {
    const text = await ir(
      `
export interface Widget { id: number; extra: string; render(): void }
export declare function make(): Widget;
export interface Api { run(): string }
export const api: Api = {
  run(): string { return make().extra; },
};
`,
      `import { api, make } from "pkg";
console.log(make().id);
console.log(api.run());
`,
    );
    expect(text).toContain('"id"');
    expect(text).toContain('"extra"');
  });

  test("a value returned through an unknown return type keeps its toJSON hook", async () => {
    const text = await ir(
      ROW_PACKAGE,
      `import { makeRow } from "pkg";
console.log(makeRow().value);
function wrap(): unknown { return makeRow(); }
console.log(JSON.stringify(wrap()));
`,
    );
    expect(text).toContain('"toJSON"');
    const records = [...text.matchAll(/\{"id":"([^"]+)","fields":\[(.*?)\]\}/g)];
    expect(records.length).toBeGreaterThan(0);
    for (const [, , fields] of records) expect(fields).not.toBe("");
  });

  test("JSON.stringify of a nullable array widens its record element", async () => {
    const text = await ir(
      ROW_PACKAGE,
      `import { makeRow, type Row } from "pkg";
console.log(makeRow().value);
const rows: (Row | null)[] = [makeRow(), null];
console.log(JSON.stringify(rows));
`,
    );
    expect(text).toContain('"toJSON"');
    const records = [...text.matchAll(/\{"id":"([^"]+)","fields":\[(.*?)\]\}/g)];
    for (const [, , fields] of records) expect(fields).not.toBe("");
  });
});
