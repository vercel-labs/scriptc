/* Module-level tree shaking: a package module no live module reads, whose top
 * level has no side effect, leaves the compiled order, so a construct the
 * native build has no lowering for cannot refuse the package for it. A module
 * the program reads, or one with a top-level effect, still compiles and still
 * refuses when it carries such a construct. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function program(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-tree-shake-"));
  scratch.push(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true, type: "module" }));
  for (const [name, text] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    if (!name.endsWith("/")) writeFileSync(path, text);
  }
  return join(dir, "main.ts");
}

const BARREL = `import { used } from "./used.mjs";
import { dead } from "./dead.mjs";
export { used, dead };
`;

const BARREL_TYPES = `export declare function used(): string;
export declare function dead(): string;
`;

function packageFiles(deadModule: string): Record<string, string> {
  return {
    "node_modules/barrelpkg/package.json": JSON.stringify({
      name: "barrelpkg",
      type: "module",
      exports: { ".": { types: "./index.d.mts", default: "./index.mjs" } },
    }),
    "node_modules/barrelpkg/index.mjs": BARREL,
    "node_modules/barrelpkg/index.d.mts": BARREL_TYPES,
    "node_modules/barrelpkg/used.mjs": 'export function used() {\n  return "used";\n}\n',
    "node_modules/barrelpkg/dead.mjs": deadModule,
  };
}

/** A function body the native subset has no lowering for ("code from
 * strings"), reachable only through the package's dead export. */
const DEAD_FENCED = `export function dead() {
  return new Function("return 1")();
}
`;

async function build(entry: string): Promise<{ ok: boolean; messages: string[] }> {
  const result = await compile(entry, {
    outPath: entry.replace(/\.ts$/, ""),
    outDir: dirname(entry),
    nodeIslands: { mode: "off" },
  });
  return {
    ok: result.ok,
    messages: (result.ok ? [] : result.diagnostics).map((d) => `${d.code}: ${d.message}`),
  };
}

describe("module-level tree shaking", () => {
  test("a dead module with a fence does not refuse the package", async () => {
    const entry = program({
      ...packageFiles(DEAD_FENCED),
      "main.ts": 'import { used } from "barrelpkg";\nconsole.log(used());\n',
    });
    const result = await build(entry);
    expect(result.messages).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test("a read module with a fence still refuses the package", async () => {
    const entry = program({
      ...packageFiles(DEAD_FENCED),
      "main.ts": 'import { dead } from "barrelpkg";\nconsole.log(dead());\n',
    });
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });

  test("a dead module with a top-level effect is kept and still refuses", async () => {
    const entry = program({
      ...packageFiles(`globalThis.__dead = 1;
export function dead() {
  return new Function("return 1")();
}
`),
      "main.ts": 'import { used } from "barrelpkg";\nconsole.log(used());\n',
    });
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });
});

/** A fence only a module the build KEEPS can reach: the refusal proves the
 * side-effect module stayed in the program. */
const FENCED_EXPORT = `export function dead() {
  return new Function("return 1")();
}
`;

/** A package whose index imports one module for its side effect alone; that
 * module imports the package's shared object and does `effect`. */
function sidePackage(
  effect: string,
  shared = "export const shared = {};\n",
): Record<string, string> {
  return {
    "node_modules/sidepkg/package.json": JSON.stringify({
      name: "sidepkg",
      type: "module",
      exports: { ".": { types: "./index.d.mts", default: "./index.mjs" } },
    }),
    "node_modules/sidepkg/index.mjs":
      'import "./effect.mjs";\nimport { used } from "./used.mjs";\nexport { used };\n',
    "node_modules/sidepkg/index.d.mts": "export declare function used(): string;\n",
    "node_modules/sidepkg/used.mjs": 'export function used() {\n  return "used";\n}\n',
    "node_modules/sidepkg/shared.mjs": shared,
    "node_modules/sidepkg/effect.mjs": `import { shared } from "./shared.mjs";\n${effect}\n${FENCED_EXPORT}`,
    "main.ts": 'import { used } from "sidepkg";\nconsole.log(used());\n',
  };
}

describe("module-level tree shaking: code-running effects", () => {
  test("a write through a container that holds an import keeps the module", async () => {
    const entry = program(sidePackage("const state = { shared };\nstate.shared.flag = 1;"));
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });

  test("a read that may run a getter keeps the module", async () => {
    const entry = program(
      sidePackage(
        "const seen = shared.value;",
        "export const shared = {\n  get value() {\n    return 1;\n  },\n};\n",
      ),
    );
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });

  test("a comma expression or a class expression's static block keeps the module", async () => {
    const entry = program(
      sidePackage(`function available() {
  return 1;
}
const pair = (available(), 1);
const Wrapper = class {
  static {
    available();
  }
};`),
    );
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });

  test("a write through a member that now aliases an import keeps the module", async () => {
    const entry = program(
      sidePackage(
        'const state = { child: { flag: "" } };\nstate.child = shared;\nstate.child.flag = "set";',
      ),
    );
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });

  test("a write through a member the module still owns stays pure", async () => {
    const entry = program(
      sidePackage('const state = { child: { flag: "" } };\nstate.child.flag = "set";'),
    );
    const result = await build(entry);
    expect(result.messages).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test("Object.assign over a source with a getter keeps the module", async () => {
    const entry = program(
      sidePackage(
        "const target = {};\nObject.assign(target, shared);",
        "export const shared = {\n  get value() {\n    return 1;\n  },\n};\n",
      ),
    );
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });

  test("Object.assign over an object literal stays pure", async () => {
    const entry = program(sidePackage("const target = {};\nObject.assign(target, { a: 1 });"));
    const result = await build(entry);
    expect(result.messages).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test("a template interpolation of an import keeps the module", async () => {
    const entry = program(sidePackage("const text = `${shared}`;"));
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });

  test("a builtin conversion and a coercing operator over an import keep the module", async () => {
    const entry = program(sidePackage("const count = Number(shared);\nconst total = +shared;"));
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });

  test("a template over a literal stays pure", async () => {
    const entry = program(sidePackage("const text = `value ${1}`;"));
    const result = await build(entry);
    expect(result.messages).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test("a container of an import with no write stays pure", async () => {
    const entry = program(sidePackage("const state = { shared };"));
    const result = await build(entry);
    expect(result.messages).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

/** A barrel with three exports: `a`, `b`, and `mid` (which itself reads `b`
 * back through the barrel). The program reads `a` and `mid`. */
function requeuePackage(bModule: string): Record<string, string> {
  return {
    "node_modules/requeuepkg/package.json": JSON.stringify({
      name: "requeuepkg",
      type: "module",
      exports: { ".": { types: "./index.d.mts", default: "./index.mjs" } },
    }),
    "node_modules/requeuepkg/index.mjs":
      'export { a } from "./a.mjs";\nexport { b } from "./b.mjs";\nexport { mid } from "./mid.mjs";\n',
    "node_modules/requeuepkg/index.d.mts":
      "export declare function a(): string;\nexport declare function b(): string;\nexport declare function mid(): string;\n",
    "node_modules/requeuepkg/a.mjs": 'export function a() {\n  return "a";\n}\n',
    "node_modules/requeuepkg/b.mjs": bModule,
    "node_modules/requeuepkg/mid.mjs":
      'import { b } from "./index.mjs";\nexport function mid() {\n  return b();\n}\n',
    "main.ts": 'import { a, mid } from "requeuepkg";\nconsole.log(a(), mid());\n',
  };
}

describe("module-level tree shaking: barrel liveness", () => {
  test("a name a later-live module reads keeps its module", async () => {
    // The program reads `a` and `mid` from the barrel; `mid` reads `b` from
    // the same barrel only once it is live. The module behind `b` carries a
    // fence, so the refusal proves it stayed in the program.
    const entry = program({
      ...requeuePackage(`export function b() {
  return new Function("return 1")();
}
`),
    });
    const result = await build(entry);
    expect(result.ok).toBe(false);
    expect(result.messages.join("\n")).toContain("code from strings");
  });

  test("the same package compiles when the late-read module is plain", async () => {
    const entry = program({
      ...requeuePackage('export function b() {\n  return "b";\n}\n'),
    });
    const result = await build(entry);
    expect(result.messages).toEqual([]);
    expect(result.ok).toBe(true);
  });
});
