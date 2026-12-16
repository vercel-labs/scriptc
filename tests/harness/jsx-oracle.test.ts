/* The JSX oracle emits the runtime the compiler lowers a file to. A setting
 * that leaves JSX in the output has no call of its own, so the file's own
 * `@jsxRuntime` and `@jsxImportSource` pragmas choose first: a script file
 * that names an import source must import the runtime it calls. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { jsxEmitPlan, jsxPragmas } from "../../packages/compiler/src/frontend/jsx-source.js";
import { tscOracleEntry } from "./jsx-oracle.ts";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const RUNTIME = [
  'export const Fragment = "#fragment";',
  "export function jsx(type: string, props: { children?: unknown }): string {",
  "  return `${type}(${JSON.stringify(props.children ?? null)})`;",
  "}",
  "export function jsxs(type: string, props: { children?: unknown[] }): string {",
  '  return `${type}<${(props.children ?? []).map((child) => JSON.stringify(child)).join(",")}>`;',
  "}",
  "export namespace JSX {",
  "  export type Element = string;",
  "  export interface IntrinsicElements {",
  "    [name: string]: object;",
  "  }",
  "}",
  "",
].join("\n");

const IMPORTS =
  '{ "type": "module", "imports": { "#auto/jsx-runtime": "./runtime/jsx-runtime.ts" } }\n';

/** A program directory whose `main.ts` loads a script-mode `script.tsx`, run
 * through the oracle with `compilerOptions` in its tsconfig. */
function oracle(
  compilerOptions: Record<string, string>,
  script: string,
): { entry: string; emitted: string } {
  const root = mkdtempSync(join(tmpdir(), "scriptc-jsx-oracle-"));
  roots.push(root);
  const write = (name: string, text: string): void => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  write("tsconfig.json", `{ "compilerOptions": ${JSON.stringify(compilerOptions)} }\n`);
  write("package.json", IMPORTS);
  write("runtime/jsx-runtime.ts", RUNTIME);
  write("script.tsx", script);
  write("main.ts", 'import "./script.js";\n');
  const entry = tscOracleEntry(join(root, "main.ts"), join(root, "oracle-cache"));
  return { entry, emitted: readFileSync(join(dirname(entry), "script.js"), "utf8") };
}

const run = (entry: string): string =>
  execFileSync(process.execPath, [entry], { encoding: "utf8" });

const PRAGMA = "/** @jsxImportSource #auto */\nconsole.log(<b>one</b>);\n";

/** Two pragmas on one line: only the first is read, as the compiler reads them. */
const SHARED_LINE = "/** @jsxImportSource #auto @jsxRuntime classic */\nconsole.log(<b>one</b>);\n";

test("a preserve program's script file imports the runtime its @jsxImportSource pragma names", () => {
  const { entry, emitted } = oracle({ jsx: "preserve" }, PRAGMA);
  expect(emitted).toContain('from "#auto/jsx-runtime"');
  expect(run(entry)).toBe('b("one")\n');
});

test("a react-native program's script file imports the runtime its @jsxImportSource pragma names", () => {
  const { entry, emitted } = oracle({ jsx: "react-native" }, PRAGMA);
  expect(emitted).toContain('from "#auto/jsx-runtime"');
  expect(run(entry)).toBe('b("one")\n');
});

test("two pragmas on one line read only the first, under preserve", () => {
  const { entry, emitted } = oracle({ jsx: "preserve" }, SHARED_LINE);
  expect(emitted).toContain('from "#auto/jsx-runtime"');
  expect(run(entry)).toBe('b("one")\n');
});

test("two pragmas on one line read only the first, under react-native", () => {
  const { entry, emitted } = oracle({ jsx: "react-native" }, SHARED_LINE);
  expect(emitted).toContain('from "#auto/jsx-runtime"');
  expect(run(entry)).toBe('b("one")\n');
});

test("a preserve program without a pragma or import source emits the classic factory", () => {
  const script = [
    "function h(tag: string, props: object | null, ...children: unknown[]): string {",
    "  return tag + children.length;",
    "}",
    "",
    "console.log(<p />);",
    "",
  ].join("\n");
  const { entry, emitted } = oracle({ jsx: "preserve", jsxFactory: "h" }, script);
  expect(emitted).toContain('h("p"');
  expect(run(entry)).toBe("p0\n");
});

test("a react-native program's tsconfig import source emits the automatic runtime", () => {
  const script = "console.log(<b>one</b>);\n";
  const { entry, emitted } = oracle({ jsx: "react-native", jsxImportSource: "#auto" }, script);
  expect(emitted).toContain('from "#auto/jsx-runtime"');
  expect(run(entry)).toBe('b("one")\n');
});

test("the oracle emits the runtime the compiler's plan reads for a pragma shape", () => {
  const shapes: [string, string][] = [
    ["preserve", "/**\n * @jsxImportSource\n * text\n */\nconsole.log(<b>one</b>);\n"],
    [
      "preserve",
      "/** @jsxRuntime classic*/\nconst React = { createElement: (type: string) => type };\nconsole.log(<b>one</b>);\n",
    ],
    [
      "react-native",
      "/** @jsxRuntime classic*/\nconst React = { createElement: (type: string) => type };\nconsole.log(<b>one</b>);\n",
    ],
  ];
  for (const [jsx, script] of shapes) {
    const options = { jsx, jsxImportSource: "#auto" };
    const plan = jsxEmitPlan(options, jsxPragmas(script));
    expect(oracle(options, script).emitted).toContain(
      plan.runtime === "automatic"
        ? `from "${plan.importSource}/jsx-runtime"`
        : "React.createElement",
    );
  }
});
