import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compileLibrary } from "../src/index.js";

test("library data lookups do not reach dormant async methods", async () => {
  const dir = mkdtempSync("/tmp/scriptc-library-computed-");
  try {
    const entry = join(dir, "entry.mjs");
    const source = `
class Counter {
  constructor() { this.value = 7; }
  *values() { yield this.value; }
  *[Symbol.iterator]() { yield this.value; }
  async later() { return this.value; }
}
const counter = new Counter();
const reader = {
  read(object, key) { return object[key]; },
  sum(source) { let total = 0; for (const value of source) total += value; return Number(total); }
};
`;
    writeFileSync(
      entry,
      source +
        'export function result() { return Number(reader.read(counter, "value")) + reader.sum([1, 2]); }\n',
    );
    const profilePath = join(dir, "profile.json");
    writeFileSync(
      profilePath,
      JSON.stringify({
        profile_format: 1,
        name: "computed-methods",
        entry: "entry.mjs",
        emission: "llvm",
        abi: {
          prefix: "cm_",
          init_symbol: "cm_init",
          sink_register_symbol: "cm_sink",
          collect_symbol: "cm_collect",
        },
        exports: [{ export: "result", symbol: "cm_result", params: [], returns: "f64" }],
      }),
    );
    const result = await compileLibrary({ profilePath, outDir: join(dir, "out") });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok) return;
    if (process.env["SCRIPTC_PORTABLE_ONLY"] !== "1") {
      const host = join(dir, "host.c"),
        binary = join(dir, "host");
      writeFileSync(
        host,
        '#include <stdio.h>\nextern void cm_init(void); extern double cm_result(void);\nint main(void) { cm_init(); printf("%.0f\\n", cm_result()); }\n',
      );
      execFileSync("clang", [host, result.archivePath, "-lm", "-o", binary]);
      const actual = execFileSync(binary, { encoding: "utf8" });
      const expected = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { result } from ${JSON.stringify(entry)}; console.log(result());`,
        ],
        { encoding: "utf8" },
      );
      expect(actual).toBe(expected);
      expect(actual).toBe("10\n");
    }
    writeFileSync(
      entry,
      source + "export function result() { return Number(counter.values().next().value); }\n",
    );
    const refused = await compileLibrary({ profilePath, outDir: join(dir, "refused") });
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics.some((diagnostic) => diagnostic.code === "SC4005")).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reflected prototype omits a dormant symbol-keyed generator method", async () => {
  // Reflecting a class prototype builds the complete view, which lists every
  // declared member. A symbol-keyed generator method has no value a library
  // link can carry, so the view omits an unreplaced slot instead of making
  // the graph non-async_free; a real read or call still lowers the method and
  // refuses with SC4005 (the test above).
  const dir = mkdtempSync("/tmp/scriptc-library-symbol-view-");
  try {
    const entry = join(dir, "entry.mjs");
    writeFileSync(
      entry,
      `
class Vectors {
  constructor() { this.x = 1; }
  *[Symbol.iterator]() { yield this.x; }
}
const vectors = new Vectors();
const prototype = Vectors.prototype;
export function result() {
  return Number(Object.getOwnPropertyNames(prototype).length + (vectors.x > 0 ? 1 : 0));
}
`,
    );
    const profilePath = join(dir, "profile.json");
    writeFileSync(
      profilePath,
      JSON.stringify({
        profile_format: 1,
        name: "symbol-view",
        entry: "entry.mjs",
        emission: "llvm",
        abi: {
          prefix: "sv_",
          init_symbol: "sv_init",
          sink_register_symbol: "sv_sink",
          collect_symbol: "sv_collect",
        },
        exports: [{ export: "result", symbol: "sv_result", params: [], returns: "f64" }],
      }),
    );
    const result = await compileLibrary({ profilePath, outDir: join(dir, "out") });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an untyped unknown-key write leaves a dormant symbol iterator unreplaced", async () => {
  // An `any`-typed key can be a symbol, so any unknown-key write marks every
  // declared symbol slot replaceable, which would materialize the generator
  // above. In a library build that over-approximation stops at generator
  // slots: the write below is three.js's `Object.assign(this.spaces, …)`
  // shape, unrelated to the class, and the class's slot is never observed.
  const dir = mkdtempSync("/tmp/scriptc-library-symbol-replaced-");
  try {
    const entry = join(dir, "entry.mjs");
    writeFileSync(
      entry,
      `
class Vectors {
  constructor() { this.x = 1; this.spaces = {}; }
  *[Symbol.iterator]() { yield this.x; }
}
const vectors = new Vectors();
const spaces = Object.create(null);
Object.assign(vectors.spaces, spaces);
const prototype = Vectors.prototype;
export function result() {
  return Number(Object.getOwnPropertyNames(prototype).length + (vectors.x > 0 ? 1 : 0));
}
`,
    );
    const profilePath = join(dir, "profile.json");
    writeFileSync(
      profilePath,
      JSON.stringify({
        profile_format: 1,
        name: "symbol-replaced",
        entry: "entry.mjs",
        emission: "llvm",
        abi: {
          prefix: "sr_",
          init_symbol: "sr_init",
          sink_register_symbol: "sr_sink",
          collect_symbol: "sr_collect",
        },
        exports: [{ export: "result", symbol: "sr_result", params: [], returns: "f64" }],
      }),
    );
    const result = await compileLibrary({ profilePath, outDir: join(dir, "out") });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
