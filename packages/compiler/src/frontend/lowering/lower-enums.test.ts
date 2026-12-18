/* An ambient enum declared in the type companion of a runtime module
 * (`.d.mts` beside `.mjs`, `.d.ts` beside `.js`) names an object that module
 * exports: a member read evaluates that value, exactly as Node reads it. A
 * plain `declare enum` defines no object, so its member read keeps Node's
 * catchable ReferenceError. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrModule } from "../../ir/ir.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function lower(files: Record<string, string>): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-enums-")));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

const RUNTIME = `export const proto = { History: { Kind: { FULL: 2 } } };\n`;
const DECLARATION = `export declare namespace proto {
  namespace History {
    enum Kind {
      FULL = 2,
    }
  }
}
`;

test("a nested enum declared beside its ESM module reads the module's object", async () => {
  const mod = await lower({
    "main.ts": `import { proto } from "./runtime.mjs";\nconsole.log(proto.History.Kind.FULL);\n`,
    "runtime.mjs": RUNTIME,
    "runtime.d.mts": DECLARATION,
  });
  // No bare-name ReferenceError: the read is a property read of the value the
  // module exports (checked-dynamic storage carries the object).
  expect(JSON.stringify(mod)).not.toContain("undefRead");
});

test("the object of a twin-declared enum is a readable value", async () => {
  const mod = await lower({
    "main.ts": `import { proto } from "./runtime.mjs";
const kind = proto.History.Kind;
console.log(kind.FULL, Object.values(kind).join(","));
`,
    "runtime.mjs": RUNTIME,
    "runtime.d.mts": DECLARATION,
  });
  expect(JSON.stringify(mod)).not.toContain("undefRead");
});

test("a plain declared enum keeps Node's ReferenceError", async () => {
  const mod = await lower({
    "main.ts": `declare enum Ghost {
  A = 1,
}
console.log(Ghost.A);
`,
  });
  expect(JSON.stringify(mod)).toContain('"fn":"global.undefRead"');
});

test("a `declare global` enum beside a runtime module is not a module export", async () => {
  // The declaration file implements a module, but `Ghost` lives in the global
  // scope augmentation, not the module's exported object. Node defines no such
  // binding, so the member read keeps its catchable ReferenceError instead of
  // being lowered as a property read of a module value.
  const mod = await lower({
    "main.ts": `import { setup } from "./runtime.mjs";
if (!setup) throw new Error("unreachable");
try {
  console.log(Ghost.A);
} catch (e) {
  console.log(e instanceof ReferenceError);
}
`,
    "runtime.mjs": `export const setup = true;\n`,
    "runtime.d.mts": `export declare const setup: boolean;
declare global {
  enum Ghost {
    A = 1,
  }
}
`,
  });
  expect(JSON.stringify(mod)).toContain('"fn":"global.undefRead"');
});

test("a namespace the module exports as `global` owns its enum", async () => {
  // `declare global { … }` augments the global scope, while `export declare
  // namespace global { … }` declares a namespace the module exports. The
  // enum hangs off that exported value, so the read evaluates it: the AST's
  // global-augmentation record decides, not the namespace's spelling.
  const mod = await lower({
    "main.ts": `import { global as scope } from "./runtime.mjs";
console.log(scope.Kind.FULL);
`,
    "runtime.mjs": `export const global = { Kind: { FULL: 2, "2": "FULL" } };\n`,
    "runtime.d.mts": `export declare namespace global {
  enum Kind {
    FULL = 2,
  }
}
`,
  });
  expect(JSON.stringify(mod)).not.toContain("undefRead");
});

test("a namespace the module exports in an export list owns its enum", async () => {
  // No `export` modifier on the declaration: the name reaches the module's
  // exports through the export list, which the ownership test resolves.
  const mod = await lower({
    "main.ts": `import { listed } from "./runtime.mjs";
console.log(listed.Kind.FULL);
`,
    "runtime.mjs": `export const listed = { Kind: { FULL: 2 } };\n`,
    "runtime.d.mts": `declare namespace listed {
  enum Kind {
    FULL = 2,
  }
}
export { listed };
`,
  });
  expect(JSON.stringify(mod)).not.toContain("undefRead");
});

test("an export list alias of a namespace owns its enum", async () => {
  const mod = await lower({
    "main.ts": `import { renamed } from "./runtime.mjs";
console.log(renamed.Kind.FULL);
`,
    "runtime.mjs": `export const renamed = { Kind: { FULL: 2 } };\n`,
    "runtime.d.mts": `declare namespace listed {
  enum Kind {
    FULL = 2,
  }
}
export { listed as renamed };
`,
  });
  expect(JSON.stringify(mod)).not.toContain("undefRead");
});

test("a top-level enum the module exports in an export list reads its object", async () => {
  const mod = await lower({
    "main.ts": `import { Kind } from "./runtime.mjs";
console.log(Kind.FULL);
`,
    "runtime.mjs": `export const Kind = { FULL: 2, "2": "FULL" };\n`,
    "runtime.d.mts": `declare enum Kind {
  FULL = 2,
}
export { Kind };
`,
  });
  expect(JSON.stringify(mod)).not.toContain("undefRead");
});

test("a CommonJS declaration that assigns its export owns a nested enum", async () => {
  // `export = proto` makes the namespace the module's whole export: the
  // export table holds only the `export=` entry, not a binding named `proto`.
  const mod = await lower({
    "main.ts": `import proto from "./runtime.cjs";
console.log(proto.Kind.FULL);
`,
    "runtime.cjs": `module.exports = { Kind: { FULL: 2 } };
`,
    "runtime.d.cts": `declare namespace proto {
  enum Kind {
    FULL = 2,
  }
}
export = proto;
`,
  });
  expect(JSON.stringify(mod)).not.toContain("undefRead");
});

test("a CommonJS declaration that assigns an enum as its export owns it", async () => {
  const mod = await lower({
    "main.ts": `import Kind from "./runtime.cjs";
console.log(Kind.FULL);
`,
    "runtime.cjs": `module.exports = { FULL: 2, "2": "FULL" };
`,
    "runtime.d.cts": `declare enum Kind {
  FULL = 2,
}
export = Kind;
`,
  });
  expect(JSON.stringify(mod)).not.toContain("undefRead");
});
