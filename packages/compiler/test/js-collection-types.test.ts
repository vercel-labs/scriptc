import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

// Corpus 7985 exercises every refusal: only the collections whose uses
// prove their types lower as typed collections; the rest stay untyped.
test("untyped JavaScript collections take the types their uses prove, and only those", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-js-collection-types-"));
  try {
    const entry = join(
      import.meta.dirname,
      "../../../tests/corpus/7985-untyped-collection-types.mjs",
    );
    const output = join(dir, "main.ir.json");
    const lowered = await compile(entry, { outputKind: "ir", outDir: dir, outPath: output });
    if (!lowered.ok) throw new Error(JSON.stringify(lowered.diagnostics));
    const module = deserializeModule(readFileSync(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    const types = new Map(module.globals.map((g) => [g.name, JSON.stringify(g.type)]));
    const map = (key: string, value: string) =>
      JSON.stringify({ kind: "map", key: { kind: key }, value: { kind: value } });
    const set = (elem: string) => JSON.stringify({ kind: "set", elem: { kind: elem } });
    const array = (elem: string) => JSON.stringify({ kind: "array", elem: { kind: elem } });
    // Untyped collections hold checked-dynamic keys, values and elements.
    const typed = (t: string) => !t.includes('"dyn"');
    expect(Object.fromEntries([...types].filter(([, t]) => typed(t)))).toEqual({
      counts: map("string", "f64"),
      seen: set("f64"),
      stack: array("f64"),
      words: array("string"),
      byNumber: map("f64", "string"),
      nums: array("f64"),
      flags: set("bool"),
      cache: map("string", "f64"),
      "%loaded": '{"kind":"bool"}',
    });
    for (const untyped of [
      "strings",
      "numbers",
      "mixedKeys",
      "mixedValues",
      "mixedElements",
      "passed",
      "stored",
      "iterated",
      "eachSet",
      "shown",
      "chained",
      "optional",
      "indexed",
      "truncated",
      "spread",
      "unread",
      "exported",
      "listed",
      "renamed",
    ])
      expect(typed(types.get(untyped)!), untyped).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// `typeof x`, `"dark" | "light"` and `0 | 1` are unions of primitive literals.
// Such a union proves the same collection type as a single literal of it.
test("a literal union proves the primitive type of a JavaScript collection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-js-collection-unions-"));
  try {
    const entry = join(dir, "main.js");
    writeFileSync(
      entry,
      [
        'const mode = Math.random() > 0.5 ? "dark" : "light";',
        "const themes = new Map();",
        "themes.set(mode, 1);",
        'console.log(themes.get("dark") ?? 0);',
        "const level = Math.random() > 0.5 ? 0 : 1;",
        "const levels = new Map();",
        'levels.set(level, "low");',
        'console.log(levels.get(0) ?? "");',
        "const amounts = [];",
        "amounts.push(level);",
        "console.log(amounts.at(0) ?? -1);",
        "const kinds = new Map();",
        "kinds.set(typeof mode, 1);",
        'console.log(kinds.get("string") ?? 0);',
        "/** @type {`k-${string}`} */",
        'const route = "k-route-a";',
        "const routes = new Map();",
        "routes.set(route, 1);",
        'console.log(routes.get("k-route-a") ?? 0);',
        "export function themeCount(dark) {",
        "  const m = new Map();",
        '  m.set(dark ? "dark" : "light", 1);',
        '  return m.get("dark") ?? 0;',
        "}",
        "console.log(themeCount(true));",
        "",
      ].join("\n"),
    );
    const output = join(dir, "main.ir.json");
    const lowered = await compile(entry, { outputKind: "ir", outDir: dir, outPath: output });
    if (!lowered.ok) throw new Error(JSON.stringify(lowered.diagnostics));
    const module = deserializeModule(readFileSync(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    const map = (key: string, value: string) =>
      JSON.stringify({ kind: "map", key: { kind: key }, value: { kind: value } });
    const array = (elem: string) => JSON.stringify({ kind: "array", elem: { kind: elem } });
    const globals = new Map(module.globals.map((g) => [g.name, JSON.stringify(g.type)]));
    expect(globals.get("themes")).toBe(map("string", "f64"));
    expect(globals.get("levels")).toBe(map("f64", "string"));
    expect(globals.get("amounts")).toBe(array("f64"));
    expect(globals.get("kinds")).toBe(map("string", "f64"));
    expect(globals.get("routes")).toBe(map("string", "f64"));
    const themeCount = module.functions.find((f) => f.name === "themeCount");
    const local = themeCount?.locals.find((l) => l.name === "m" || l.name.startsWith("m."));
    expect(JSON.stringify(local?.type)).toBe(map("string", "f64"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A union whose constituents are not all one primitive (`s.match(re) || []`
// is a match result or an array) proves no primitive type, so a collection
// that holds only such a value stays untyped instead of guessing one.
test("a union of unlike constituents leaves its collection untyped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-js-collection-unreadable-"));
  try {
    const entry = join(dir, "main.js");
    writeFileSync(
      entry,
      [
        'const found = "a1".match(/\\d/) || [];',
        "const byMatch = new Map();",
        "byMatch.set(found, 1);",
        "console.log(byMatch.get(found) ?? 0);",
        "",
      ].join("\n"),
    );
    const output = join(dir, "main.ir.json");
    const lowered = await compile(entry, { outputKind: "ir", outDir: dir, outPath: output });
    if (!lowered.ok) throw new Error(JSON.stringify(lowered.diagnostics));
    const module = deserializeModule(readFileSync(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    const globals = new Map(module.globals.map((g) => [g.name, JSON.stringify(g.type)]));
    expect(globals.get("byMatch")).toBe(
      JSON.stringify({ kind: "map", key: { kind: "dyn" }, value: { kind: "dyn" } }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A collection whose lookups reject its type is untyped, so the collections
// that inferred their types from its reads must infer again without it.
test("a rejected collection's readers do not keep the type it proved", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-js-collection-reject-"));
  try {
    const entry = join(dir, "main.js");
    writeFileSync(
      entry,
      [
        "const rejected = new Map();",
        "const reader = new Map();",
        'rejected.set("k", 1);',
        'reader.set("k", (rejected.get("k") ?? 0) + 1);',
        'console.log(reader.get("k") ?? 0);',
        "rejected.has(0);",
        "const first = new Map();",
        "const second = new Map();",
        "const third = new Map();",
        'first.set("k", 1);',
        'second.set("k", (first.get("k") ?? 0) + 1);',
        'third.set("k", (second.get("k") ?? 0) + 1);',
        'console.log(third.get("k") ?? 0);',
        "first.has(0);",
        // A collection whose lookup compares with a rejected collection's
        // value loses its type too.
        "const source = new Map();",
        "const probe = new Map();",
        'source.set("k", 1);',
        "probe.set(0, 1);",
        "source.has(0);",
        'probe.has(source.get("k") ?? 0);',
        "console.log(probe.size);",
        "const kept = new Map();",
        "const derives = new Map();",
        'kept.set("k", 1);',
        'derives.set("k", (kept.get("k") ?? 0) + 1);',
        'console.log(derives.get("k") ?? 0);',
        "const anchor = new Map();",
        "const follower = new Map();",
        'anchor.set("k", 2);',
        "follower.set(0, 1);",
        'follower.has(anchor.get("k") ?? 0);',
        "console.log(anchor.size, follower.size);",
        "",
      ].join("\n"),
    );
    const output = join(dir, "main.ir.json");
    const lowered = await compile(entry, { outputKind: "ir", outDir: dir, outPath: output });
    if (!lowered.ok) throw new Error(JSON.stringify(lowered.diagnostics));
    const module = deserializeModule(readFileSync(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    const map = (key: string, value: string) =>
      JSON.stringify({ kind: "map", key: { kind: key }, value: { kind: value } });
    const globals = new Map(module.globals.map((g) => [g.name, JSON.stringify(g.type)]));
    expect(globals.get("rejected")).toBe(map("dyn", "dyn"));
    expect(globals.get("reader")).toBe(map("dyn", "dyn"));
    expect(globals.get("first")).toBe(map("dyn", "dyn"));
    expect(globals.get("second")).toBe(map("dyn", "dyn"));
    expect(globals.get("third")).toBe(map("dyn", "dyn"));
    expect(globals.get("source")).toBe(map("dyn", "dyn"));
    expect(globals.get("probe")).toBe(map("dyn", "dyn"));
    // A reader of a collection that keeps its type keeps its own.
    expect(globals.get("kept")).toBe(map("string", "f64"));
    expect(globals.get("derives")).toBe(map("string", "f64"));
    expect(globals.get("anchor")).toBe(map("string", "f64"));
    expect(globals.get("follower")).toBe(map("f64", "f64"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A rejection can clear one type of a collection that is not itself rejected
// (`intermediate` keeps its string key but loses the value `source` proved).
// A lookup that compares with that value is checked again even though the
// collection that makes it writes nothing that changed.
test("a lookup is checked again when a type it reads is cleared", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-js-collection-cascade-"));
  try {
    const entry = join(dir, "main.js");
    writeFileSync(
      entry,
      [
        "const source = new Map();",
        "const intermediate = new Map();",
        "const dependent = new Map();",
        'source.set("k", 1);',
        "source.has(0);",
        'intermediate.set("k", (source.get("k") ?? 0) + 1);',
        "dependent.set(1, 2);",
        'dependent.has(intermediate.get("k") ?? 0);',
        "console.log(intermediate.size, dependent.size);",
        "",
      ].join("\n"),
    );
    const output = join(dir, "main.ir.json");
    const lowered = await compile(entry, { outputKind: "ir", outDir: dir, outPath: output });
    if (!lowered.ok) throw new Error(JSON.stringify(lowered.diagnostics));
    const module = deserializeModule(readFileSync(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    const map = (key: string, value: string) =>
      JSON.stringify({ kind: "map", key: { kind: key }, value: { kind: value } });
    const globals = new Map(module.globals.map((g) => [g.name, JSON.stringify(g.type)]));
    expect(globals.get("source")).toBe(map("dyn", "dyn"));
    expect(globals.get("intermediate")).toBe(map("dyn", "dyn"));
    expect(globals.get("dependent")).toBe(map("dyn", "dyn"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A Map's key may be computed from its own values: the value is decided
// first and the key writes are typed with it.
test("a Map whose keys read its own values takes both types", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-js-collection-self-key-"));
  try {
    const entry = join(dir, "main.js");
    writeFileSync(
      entry,
      [
        "const self = new Map();",
        "self.set(self.get(0) ?? 0, 1);",
        "console.log(self.get(0) ?? 0);",
        "",
      ].join("\n"),
    );
    const output = join(dir, "main.ir.json");
    const lowered = await compile(entry, { outputKind: "ir", outDir: dir, outPath: output });
    if (!lowered.ok) throw new Error(JSON.stringify(lowered.diagnostics));
    const module = deserializeModule(readFileSync(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    const globals = new Map(module.globals.map((g) => [g.name, JSON.stringify(g.type)]));
    expect(globals.get("self")).toBe(
      JSON.stringify({ kind: "map", key: { kind: "f64" }, value: { kind: "f64" } }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Resolving a candidate's constructor through a destructured require reads
// types while the inference runs; those reads must not start it again.
test("the inference runs once when a candidate's values come from a destructured require", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-js-collection-reentry-"));
  try {
    const entry = join(dir, "main.cjs");
    writeFileSync(
      entry,
      [
        'const util = require("node:util");',
        "const { TextDecoder } = util;",
        "const decoder = new TextDecoder();",
        'const decoders = new Map([["utf-8", decoder]]);',
        "const seen = new Set([decoder]);",
        "console.log(decoders.size, seen.size);",
        "",
      ].join("\n"),
    );
    const output = join(dir, "main.ir.json");
    const lowered = await compile(entry, { outputKind: "ir", outDir: dir, outPath: output });
    if (!lowered.ok) throw new Error(JSON.stringify(lowered.diagnostics));
    expect(validateModule(deserializeModule(readFileSync(output, "utf8")))).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
