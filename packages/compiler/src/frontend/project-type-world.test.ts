import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkPreflight, loadProgram } from "./program-node.js";

/** A project directory holding `tsconfig.json` and `main.ts`. */
function project(
  tsconfig: Record<string, unknown>,
  source: string,
): { directory: string; file: string } {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-type-world-"));
  writeFileSync(join(directory, "package.json"), '{"type":"module"}');
  writeFileSync(join(directory, "tsconfig.json"), JSON.stringify({ compilerOptions: tsconfig }));
  const file = join(directory, "main.ts");
  writeFileSync(file, source);
  return { directory, file };
}

// `Document` is a DOM type. next's tsconfig names no `lib`, so tsc derives
// lib.<target>.full, which carries dom. The type world keeps scriptc's own
// libraries; the preflight gate knows what the project's tsc would load and
// admits a DOM name as "the value throws at run time" instead of SC0001.
test("a project without lib gets tsc's default libs for explanation", () => {
  const { directory, file } = project(
    { strict: true, target: "ES2018", noEmit: true },
    "export type Doc = Document\nexport const n: number = 1\n",
  );
  const load = loadProgram(file);
  try {
    expect(checkPreflight(load)).toEqual([]);
    const admitted = (load.admittedOpinions ?? []).filter((site) => site.code === 2304);
    expect(admitted).toHaveLength(1);
    expect(admitted[0]!.view).toBe("throw");
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

// The same program in a project that names its libs keeps that lib set: no
// DOM types appear, and the project sees the name error its own tsc sees.
test("a project with an explicit lib keeps it", () => {
  const { directory, file } = project(
    { strict: true, target: "ES2018", lib: ["ES2020"], noEmit: true },
    "export type Doc = Document\nexport const n: number = 1\n",
  );
  const load = loadProgram(file);
  try {
    const diagnostics = checkPreflight(load);
    expect(diagnostics.some((d) => /Document/.test(d.message))).toBe(true);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("customConditions select the same package imports target for checking and module order", () => {
  const { directory, file } = project(
    { strict: true, module: "nodenext", customConditions: ["source"] },
    'import { value } from "#lib.js";\nconsole.log(value);\n',
  );
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      type: "module",
      imports: { "#*.js": { source: "./*.ts", default: "./dist/*.js" } },
    }),
  );
  const lib = join(directory, "lib.ts");
  writeFileSync(lib, 'export const value = "hello";\n');
  const load = loadProgram(file);
  try {
    expect(checkPreflight(load)).toEqual([]);
    expect(load.moduleOrder.map((sf) => sf.fileName)).toEqual([lib, file]);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each([
  ["source", "demo"],
  ["require", "demo"],
  ["source", "alias"],
])(
  "project condition %s does not redirect npm-static imports or self-references in %s",
  (condition, installed) => {
    const { directory, file } = project(
      { strict: true, module: "nodenext", customConditions: [condition] },
      `import { value } from "${installed}";\nimport { local } from "#local";\nimport { fallback } from "#fallback";\nconsole.log(value, local, fallback);\n`,
    );
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({
        type: "module",
        imports: {
          "#local": { [condition]: "./local.ts", default: "./missing.ts" },
          "#fallback": { [condition]: { browser: "./missing.ts" }, default: "./local.ts" },
        },
      }),
    );
    const local = join(directory, "local.ts");
    writeFileSync(local, "export const local = 3, fallback = 4;\n");
    const pkg = join(directory, "node_modules", installed);
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({
        name: "demo",
        version: "1.0.0",
        type: "module",
        exports: {
          ".": { [condition]: "./source.js", default: "./index.js" },
          "./nested": { [condition]: "./wrong.js", import: "./nested.js" },
        },
      }),
    );
    writeFileSync(join(pkg, "source.js"), "export const other = 2;\n");
    writeFileSync(join(pkg, "source.d.ts"), "export declare const other: number;\n");
    const declaration = join(pkg, "index.d.ts");
    writeFileSync(declaration, "export declare const value: number;\n");
    const runtime = join(pkg, "index.js");
    writeFileSync(runtime, 'import { value } from "demo/nested";\nexport { value };\n');
    writeFileSync(join(pkg, "wrong.js"), "export const value = 2;\n");
    const nested = join(pkg, "nested.js");
    writeFileSync(nested, "export const value = 1;\n");
    const load = loadProgram(file, { npmStatic: ["demo"] });
    try {
      expect(checkPreflight(load)).toEqual([]);
      expect(load.moduleOrder.map((sf) => sf.fileName)).toEqual([
        realpathSync(nested),
        realpathSync(runtime),
        local,
        file,
      ]);
      expect(load.projectWorld().getSourceFile(realpathSync(declaration))).toBeDefined();
    } finally {
      load.dispose();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

// A type package the project names is resolved and joins the program, so
// its globals are visible to the checker.
test("a project's named types package is visible", () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-type-world-"));
  mkdirSync(join(directory, "node_modules", "@types", "demo"), { recursive: true });
  writeFileSync(join(directory, "package.json"), '{"type":"module"}');
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: ["demo"] } }),
  );
  writeFileSync(
    join(directory, "node_modules", "@types", "demo", "index.d.ts"),
    "interface DemoGlobal { x: number }\n",
  );
  const file = join(directory, "main.ts");
  writeFileSync(file, "export type T = DemoGlobal\nexport const n: number = 1\n");
  const load = loadProgram(file);
  try {
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

// A DOM value used in code compiles as a value that throws at run time,
// exactly as Node raises ReferenceError for it; the opinion records it.
test("a DOM global used as a value keeps the throws opinion", () => {
  const { directory, file } = project(
    { strict: true, target: "ES2018", noEmit: true },
    "export const title: string = window.document.title\n",
  );
  const load = loadProgram(file);
  try {
    expect(checkPreflight(load)).toEqual([]);
    const admitted = (load.admittedOpinions ?? []).filter((site) => site.code === 2304);
    expect(admitted.length).toBeGreaterThan(0);
    expect(admitted.every((site) => site.view === "throw")).toBe(true);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a local package's own #import compiles its JavaScript beside the declaration", () => {
  const { directory, file } = project({ strict: true }, 'import "./pkg/app.ts";\n');
  const pkg = join(directory, "pkg");
  const lib = join(pkg, "generated", "lib");
  mkdirSync(lib, { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    '{"type":"module","imports":{"#compiled/*":"./generated/*"}}',
  );
  const app = join(pkg, "app.ts");
  writeFileSync(
    app,
    'import { greet } from "#compiled/lib/index.js";\nimport type { Text } from "#compiled/lib/types.js";\nconst message: Text = greet();\nconsole.log(message);\n',
  );
  const runtime = join(lib, "index.js");
  writeFileSync(runtime, 'export function greet() { return "hello"; }\n');
  writeFileSync(
    join(lib, "index.d.ts"),
    'import type { Text } from "./types.js";\nexport declare function greet(): Text;\n',
  );
  writeFileSync(join(lib, "types.d.ts"), "export type Text = string;\n");
  writeFileSync(join(lib, "types.js"), "export {};\n");
  const load = loadProgram(file);
  try {
    expect(checkPreflight(load)).toEqual([]);
    expect(load.moduleOrder.map((sf) => sf.fileName)).toEqual([runtime, app, file]);
    expect(load.program.getSourceFile(join(lib, "types.js"))).toBeUndefined();
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});
