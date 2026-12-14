import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts5 from "typescript5";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  jsxEmitPlan,
  decodeEntities,
  jsxPragmas,
  jsxSlotNeedsContext,
  jsxTextValue,
  lowerJsx,
} from "./jsx-source.js";
import { compile } from "../index.js";
import * as ts from "./ts7/adapter.js";
import { closeSourceParser, parseSourceFile } from "./ts7/source-parser-node.js";

afterAll(() => closeSourceParser());

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** Evaluates a program whose last statement is `result = ...`, with `h` and
 * `Fragment` recording the calls the JSX makes. */
function evaluate(code: string): unknown {
  const run = new Function(
    "h",
    "Fragment",
    "React",
    `"use strict"; let result; ${code}; return result;`,
  ) as (...args: unknown[]) => unknown;
  const h = (tag: unknown, props: unknown, ...children: unknown[]): unknown => ({
    tag: typeof tag === "function" ? `fn:${tag.name}` : tag === Fragment ? "#fragment" : tag,
    props,
    children,
  });
  const Fragment = { fragment: true };
  return run(h, Fragment, { createElement: h, Fragment });
}

/** TypeScript's own classic-runtime emit of the snippet. */
function typescriptEmit(source: string, factory?: string): string {
  return ts5.transpileModule(source, {
    fileName: "case.tsx",
    compilerOptions: {
      target: ts5.ScriptTarget.ES2022,
      module: ts5.ModuleKind.ESNext,
      jsx: ts5.JsxEmit.React,
      ...(factory === undefined ? {} : { jsxFactory: factory, jsxFragmentFactory: "Fragment" }),
    },
  }).outputText;
}

function rewrite(source: string, factory?: string): string {
  const sf = parseSourceFile("/case.tsx", source, "tsx");
  const plan = jsxEmitPlan(
    {
      jsx: "react",
      ...(factory === undefined ? {} : { jsxFactory: factory, jsxFragmentFactory: "Fragment" }),
    },
    jsxPragmas(source),
  );
  return lowerJsx(sf, plan).text;
}

const cases: Record<string, string> = {
  "attributes and text": `const name = "w"; const p = { id: 1 };
result = <div class="hello" data-x='1' disabled {...p} title={name}>Hello {name}  &amp; &#x41; &copy;
   second   line
  {/* comment */}
  {name}{" "}<b>bold</b>
</div>;`,
  fragments: `function Foo() {} Foo.Bar = function Bar() {};
result = <><i /><Foo.Bar x={1} /></>;`,
  namespaced: `result = <ns:tag a:b="c" />;`,
  "keys and nested maps": `const p = { id: 1 };
result = <div key="k" {...p}>{[1, 2].map((n) => <span key={n}>{n}</span>)}</div>;`,
  "white space only": `result = [<div>   </div>, <div>
</div>, <div>   a   {"b"}   c   </div>];`,
  "spreads": `const p = { id: 1 }; const kids = [1, 2];
result = [<div {...p} />, <div {...p} {...p} />, <div>{...kids}</div>, <div {...{ a: 1, b: 2 }} c={3} />, <div {...{ __proto__: null, a: 1 }} />];`,
  "attribute strings": `result = <div title="a &amp; b &unknown; &#65; &#x1F600;" alt="line
two" empty="" />;`,
  "attribute values": `result = <div a={} b=<i /> c={<b>{1}</b>} d={[<p />]} />;`,
  "member and this tags": `class X { Tag = function Tag() {}; render() { return <this.Tag x="1" />; } }
result = new X().render();`,
  "dashed and capitalized names": `function Comp() {}
result = [<a-b />, <Comp $x="1" _y="2" z-w="3" />];`,
  "nested JSX in expressions": `const items = ["a", "b"];
result = <ul>
  {items.length > 1 ? <li>{items[0]}</li> : null}
  {items.map((item) =>
    <li
      key={item}
      title={item}
    >
      {item}
    </li>)}
</ul>;`,
};

describe("lowerJsx", () => {
  for (const [name, source] of Object.entries(cases)) {
    it(`matches TypeScript's emit: ${name}`, () => {
      const lowered = rewrite(source);
      expect(evaluate(lowered)).toEqual(evaluate(typescriptEmit(source)));
      expect(lowered.split("\n").length).toBe(source.split("\n").length);
    });
  }

  it("uses jsxFactory and the pragmas", () => {
    const source = `result = <><x a="1" /></>;`;
    expect(evaluate(rewrite(source, "h"))).toEqual(evaluate(typescriptEmit(source, "h")));
    const pragma = `/** @jsx h */\n/** @jsxFrag Fragment */\nresult = <><x /></>;`;
    expect(rewrite(pragma)).toContain(`h(Fragment, null`);
    expect(evaluate(rewrite(pragma))).toEqual(evaluate(typescriptEmit(pragma)));
  });

  it("keeps every byte outside JSX", () => {
    const source = `const a = 1; // <not jsx>\nconst b = "<div>";\nresult = [a, b, <i />];\n`;
    const lowered = rewrite(source);
    expect(
      lowered.startsWith(`const a = 1; // <not jsx>\nconst b = "<div>";\nresult = [a, b, `),
    ).toBe(true);
  });

  it("maps rewritten positions back to the source", () => {
    const source = `const x = 1;\nresult = <div a={x}>{x}</div>;\nconst y = 2;\n`;
    const sf = parseSourceFile("/case.tsx", source, "tsx");
    const lowered = lowerJsx(sf, { runtime: "classic", factory: "h", fragment: "Fragment" });
    const after = lowered.text.indexOf("const y");
    expect(lowered.originalPosition(after)).toBe(source.indexOf("const y"));
    const copied = lowered.text.indexOf("{ a: x }") + "{ a: ".length;
    expect(lowered.originalPosition(copied)).toBe(source.indexOf("{x}>") + 1);
    expect(lowered.originalPosition(lowered.text.indexOf("h("))).toBe(source.indexOf("<div"));
  });
});

/** Evaluates automatic-runtime output: each runtime import becomes a
 * binding of a recording function (`jsx`, `jsxs`, `jsxDEV`, `createElement`)
 * or of the fragment marker, under the local name the output chose. */
function evaluateAutomatic(code: string): unknown {
  const body = code
    .replace(/import \{([^}]*)\} from "[^"]*";/g, (_match, list: string) =>
      list
        .split(",")
        .map((item) => {
          const [name, local] = item.trim().split(/\s+as\s+/);
          return `const ${local} = runtime.${name};`;
        })
        .join(" "),
    )
    .replace(/(^|\s)export /gm, "$1");
  const record =
    (kind: string) =>
    (...args: unknown[]): unknown => ({ kind, args: args.map(named) });
  const runtime = {
    jsx: record("jsx"),
    jsxs: record("jsxs"),
    jsxDEV: record("jsxDEV"),
    createElement: record("createElement"),
    Fragment: "#fragment",
  };
  const run = new Function("runtime", `"use strict"; let result; ${body}; return result;`) as (
    runtime: unknown,
  ) => unknown;
  return run(runtime);
}

/** Functions compare by name: each evaluation declares its own. */
function named(value: unknown): unknown {
  if (typeof value === "function") return `fn:${value.name}`;
  if (Array.isArray(value)) return value.map(named);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, named(item)]));
  return value;
}

function typescriptAutomatic(source: string, development: boolean): string {
  return ts5.transpileModule(source, {
    fileName: "/case.tsx",
    compilerOptions: {
      target: ts5.ScriptTarget.ES2022,
      module: ts5.ModuleKind.ESNext,
      jsx: development ? ts5.JsxEmit.ReactJSXDev : ts5.JsxEmit.ReactJSX,
    },
  }).outputText;
}

function rewriteAutomatic(source: string, development: boolean): string {
  const sf = parseSourceFile("/case.tsx", source, "tsx");
  const plan = jsxEmitPlan({ jsx: development ? "react-jsxdev" : "react-jsx" }, jsxPragmas(source));
  return lowerJsx(sf, plan).text;
}

const automaticCases: Record<string, string> = {
  ...cases,
  "keys": `const p = { id: 1 };
result = [<li key="a">x</li>, <li {...p} key="b" />, <li key="c" {...p} />, <li {...{ a: 1 }} key="d" />, <li {...{ ...p }} key="e" />];`,
  "children shapes": `const kids = [1, 2];
result = [<p />, <p>{}</p>, <p>
</p>, <p>one</p>, <p>{1}{2}</p>, <p>{...kids}</p>, <p>  </p>, <><b /></>, <></>];`,
  "names in use": `const _jsx = "taken"; const _jsxs = 1;
result = [<p>{_jsx}</p>, <p>{_jsxs}{_jsx}</p>];`,
};

describe("lowerJsx with the automatic runtime", () => {
  for (const [name, source] of Object.entries(automaticCases)) {
    for (const development of [false, true]) {
      it(`matches TypeScript's ${development ? "react-jsxdev" : "react-jsx"} emit: ${name}`, () => {
        const lowered = rewriteAutomatic(`export {};\n${source}`, development);
        const expected = typescriptAutomatic(`export {};\n${source}`, development);
        expect(evaluateAutomatic(lowered)).toEqual(evaluateAutomatic(expected));
        expect(lowered.split("\n").length).toBe(source.split("\n").length + 1);
      });
    }
  }

  it("imports the runtime functions on the first statement's line", () => {
    const lowered = rewriteAutomatic(
      `"use strict";\nexport const a = <><b key="k" /></>;\n`,
      false,
    );
    expect(lowered).toBe(
      `"use strict";import { jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime"; \nexport const a = _jsx(_Fragment, { children: _jsx("b", {}, "k") });\n`,
    );
  });

  it("passes the children of an empty spread with no stray separator", () => {
    const source = `export {};\nresult = <div {...{}}>hi</div>;`;
    const lowered = rewriteAutomatic(source, false);
    expect(lowered).toContain(`_jsx("div", { children: "hi" })`);
    expect(evaluateAutomatic(lowered)).toEqual({ kind: "jsx", args: ["div", { children: "hi" }] });
    expect(rewriteAutomatic(source, true)).toContain(`_jsxDEV("div", { children: "hi" },`);
  });

  it("keeps a semicolon-less directive a directive", () => {
    const lowered = rewriteAutomatic(`"use client"\nexport const a = <><b key="k" /></>;\n`, false);
    expect(lowered).toBe(
      `"use client";import { jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime"; \nexport const a = _jsx(_Fragment, { children: _jsx("b", {}, "k") });\n`,
    );
  });

  it("reads @jsxImportSource and @jsxRuntime", () => {
    const pragma = `/** @jsxImportSource preact */\nexport const a = <b />;\n`;
    expect(rewriteAutomatic(pragma, false)).toContain(`from "preact/jsx-runtime"`);
    const classic = `/** @jsxRuntime classic */\n/** @jsx h */\nexport const a = <b />;\n`;
    expect(rewriteAutomatic(classic, false)).toContain(`h("b", null)`);
  });
});

describe("lowerJsx after a semicolon-less directive prologue", () => {
  it("separates the import from a bare directive", () => {
    const lowered = rewriteAutomatic(`"use strict"\nexport const a = <b />;\n`, false);
    expect(lowered).toBe(
      `"use strict";import { jsx as _jsx } from "react/jsx-runtime"; \nexport const a = _jsx("b", {});\n`,
    );
  });

  it("separates the require from a bare directive in a CommonJS file", () => {
    const source = `"use strict"\nexports.a = <b />;\n`;
    const sf = parseSourceFile("/case.jsx", source, "jsx");
    const plan = jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas(source));
    expect(lowerJsx(sf, plan).text).toBe(
      `"use strict";const { jsx: _jsx } = require("react/jsx-runtime"); \nexports.a = _jsx("b", {});\n`,
    );
  });

  it("keeps every directive and every source line", () => {
    const source = `"use strict"\n"use client"\nexport const a = <><b key="k" /></>;\n`;
    const lowered = rewriteAutomatic(source, false);
    expect(lowered).toBe(
      `"use strict"\n"use client";import { jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime"; \nexport const a = _jsx(_Fragment, { children: _jsx("b", {}, "k") });\n`,
    );
    expect(lowered.split("\n").length).toBe(source.split("\n").length);
  });

  it("adds no separator to a directive that has its semicolon", () => {
    const lowered = rewriteAutomatic(`"use client";\nexport const a = <b />;\n`, false);
    expect(lowered).toBe(
      `"use client";import { jsx as _jsx } from "react/jsx-runtime"; \nexport const a = _jsx("b", {});\n`,
    );
  });

  it("makes both directives the file's first statements", () => {
    for (const directive of [`"use client"`, `"use strict"`]) {
      const lowered = rewriteAutomatic(`${directive}\nexport const a = <b />;\n`, false);
      const sf = parseSourceFile("/case.tsx", lowered, "tsx");
      const first = sf.statements.nodes[0];
      expect(first !== undefined && ts.isExpressionStatement(first)).toBe(true);
      expect(ts.isStringLiteral(first!.expression) && first!.expression.text).toBe(
        directive.slice(1, -1),
      );
      // The inserted import is the second statement, on the directive's line.
      const second = sf.statements.nodes[1];
      expect(second !== undefined && ts.isImportDeclaration(second)).toBe(true);
      expect(lowered.indexOf("import ")).toBeLessThan(lowered.indexOf("\n"));
    }
  });

  it("separates the type helpers from a bare directive", () => {
    const source = `"use client"\nexport const a = <button onClick={(e) => e} />;\n`;
    const sf = parseSourceFile("/case.tsx", source, "tsx");
    const plan = jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas(source));
    const text = lowerJsx(sf, plan, (expression, helpers) =>
      jsxSlotNeedsContext(expression) ? `${helpers.partial()}<Ctx>` : undefined,
    ).text;
    expect(text.startsWith(`"use client";type __jsx_partial<T> =`)).toBe(true);
    expect(text.split("\n").length).toBe(source.split("\n").length);
  });
});

/** A project whose automatic runtime is an ES module served under `#jsx`,
 * with the extension the test file uses for its entry. */
function runtimeProject(packageType: "module" | undefined, file: string, source: string): string {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-jsx-source-"));
  directories.push(directory);
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      ...(packageType === undefined ? {} : { type: packageType }),
      imports: { "#jsx": "./runtime/index.ts", "#jsx/jsx-runtime": "./runtime/jsx-runtime.ts" },
    }),
  );
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "nodenext",
        jsx: "react-jsx",
        jsxImportSource: "#jsx",
        noEmit: true,
      },
    }),
  );
  mkdirSync(join(directory, "runtime"), { recursive: true });
  writeFileSync(join(directory, "runtime", "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(directory, "runtime", "index.ts"), "export const name = '#jsx';\n");
  writeFileSync(
    join(directory, "runtime", "jsx-runtime.ts"),
    [
      "export interface Props { [name: string]: unknown }",
      "export interface Element { type: string | ((props: any) => Element); props: Props }",
      "export const Fragment = '#fragment';",
      "export function jsx(type: string | ((props: any) => Element), props: Props): Element {",
      "  return { type, props };",
      "}",
      "export const jsxs = jsx;",
      "export namespace JSX {",
      "  export type Element = import('./jsx-runtime.js').Element;",
      "  export interface ElementChildrenAttribute { children: {} }",
      "  export interface IntrinsicElements { div: { children?: unknown; key?: unknown } }",
      "}",
      "",
    ].join("\n"),
  );
  const entry = join(directory, file);
  writeFileSync(entry, source);
  return entry;
}

/** Compiles the entry to IR and returns the codes of the diagnostics that
 * failed it (none when it compiles). */
async function compileFailures(entry: string): Promise<string[]> {
  const outDir = join(entry, "..");
  const result = await compile(entry, {
    outDir,
    outPath: join(outDir, "app.ir.json"),
    outputKind: "ir",
  });
  return result.ok ? [] : result.diagnostics.map((d) => d.code);
}

describe("lowerJsx in the compiler", () => {
  it("compiles an empty spread followed by children", async () => {
    const entry = runtimeProject(
      "module",
      "app.tsx",
      "const a = <div {...{}}>hi</div>;\nconsole.log(a);\n",
    );
    expect(await compileFailures(entry)).toEqual([]);
  });

  it("compiles a script-mode .tsx in a package with no type field", async () => {
    const entry = runtimeProject(
      undefined,
      "app.tsx",
      "const a = <div>hi</div>;\nconsole.log(a);\n",
    );
    expect(await compileFailures(entry)).toEqual([]);
  });

  it("compiles a .tsx whose directive prologue has no semicolons", async () => {
    const entry = runtimeProject(
      "module",
      "app.tsx",
      `"use client"\nconst a = <div>hi</div>;\nconsole.log(a);\n`,
    );
    expect(await compileFailures(entry)).toEqual([]);
  });
});

describe("JSX text", () => {
  it("trims lines as TypeScript does", () => {
    expect(jsxTextValue("  a  \n   b  \n  ")).toBe("  a b");
    expect(jsxTextValue("\n   \n")).toBeUndefined();
    expect(jsxTextValue("   ")).toBe("   ");
  });

  it("decodes entities", () => {
    expect(decodeEntities("&lt;&gt;&amp;&nbsp;&#65;&#x42;&bogus;&#x110000;")).toBe(
      "<>& AB&bogus;&#x110000;",
    );
  });
});

describe("jsxPragmas", () => {
  it("reads leading multi-line comments, first @jsx and last @jsxImportSource", () => {
    expect(
      jsxPragmas(
        "#!/usr/bin/env node\n/** @jsx h\n * @jsx g */\n// @jsxFrag F\n/* @jsxImportSource a */ /* @jsxImportSource b */\nconst x = 1; /** @jsx late */",
      ),
    ).toEqual({ jsx: "h", jsxImportSource: "b" });
  });

  it("ends a pragma value at the comment, not at its closing delimiter", () => {
    expect(jsxPragmas("/** @jsxImportSource preact*/\nconst x = 1;")).toEqual({
      jsxImportSource: "preact",
    });
    expect(jsxPragmas("/** @jsxRuntime automatic*/\nconst x = 1;")).toEqual({
      jsxRuntime: "automatic",
    });
    expect(jsxPragmas("/* @jsx h*/\nconst x = 1;")).toEqual({ jsx: "h" });
  });

  it("treats an empty pragma value as absent", () => {
    expect(jsxPragmas("/* @jsx */\nconst x = 1;")).toEqual({});
    expect(jsxPragmas("/* @jsxImportSource */\nconst x = 1;")).toEqual({});
    expect(jsxPragmas("/* @jsx */ /* @jsxRuntime *//* @jsxFrag */")).toEqual({});
  });

  it("ends a pragma's value at its own line in a multi-line comment", () => {
    const source = "/**\n * @jsx\n * @jsxImportSource preact\n */\nconst x = 1;";
    expect(jsxPragmas(source)).toEqual({ jsxImportSource: "preact" });
    expect(jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas(source))).toEqual({
      runtime: "automatic",
      importSource: "preact",
      development: false,
    });
    expect(jsxPragmas("/**\n * @jsx h\n * @jsxFrag F\n */\nconst x = 1;")).toEqual({
      jsx: "h",
      jsxFrag: "F",
    });
    expect(jsxEmitPlan({ jsx: "react" }, jsxPragmas("/**\n * @jsx\n */"))).toEqual({
      runtime: "classic",
      factory: "React.createElement",
      fragment: "React.Fragment",
    });
    const lowered = rewriteAutomatic(
      "/**\n * @jsx\n * @jsxImportSource preact\n */\nexport const a = <p />;\n",
      false,
    );
    expect(lowered).toContain(`from "preact/jsx-runtime"`);
  });

  it("plans the automatic runtime's import source from a pragma that abuts the close", () => {
    expect(jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas("/* @jsxImportSource preact*/"))).toEqual({
      runtime: "automatic",
      importSource: "preact",
      development: false,
    });
    expect(jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas("/* @jsxRuntime automatic*/"))).toEqual({
      runtime: "automatic",
      importSource: "react",
      development: false,
    });
    const classic = jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas("/* @jsxRuntime classic*/"));
    expect(classic.runtime).toBe("classic");
  });

  it("keeps the default factory when a pragma value is empty", () => {
    expect(jsxEmitPlan({ jsx: "react" }, jsxPragmas("/* @jsx */"))).toEqual({
      runtime: "classic",
      factory: "React.createElement",
      fragment: "React.Fragment",
    });
  });

  it("imports the runtime module a pragma names when its value abuts the close", () => {
    const lowered = rewriteAutomatic(
      "/* @jsxImportSource preact*/\nexport const a = <p />;\n",
      false,
    );
    expect(lowered).toContain(`from "preact/jsx-runtime"`);
    expect(lowered).not.toContain(`"react/jsx-runtime"`);
  });
});

/** Rewrites with a contextual type for every slot whose functions need one:
 * the stub stands in for the program's checker (jsxContextTypes7). */
function rewriteWithContext(source: string, development = false): string {
  const sf = parseSourceFile("/case.tsx", source, "tsx");
  const plan = jsxEmitPlan({ jsx: development ? "react-jsxdev" : "react-jsx" }, jsxPragmas(source));
  return lowerJsx(sf, plan, (expression) => (jsxSlotNeedsContext(expression) ? "Ctx" : undefined))
    .text;
}

describe("lowerJsx keeps JSX slot contextual types", () => {
  it("constrains an attribute callback with the slot's type", () => {
    const lowered = rewriteWithContext(`export const a = <button onClick={(e) => e} />;\n`);
    expect(lowered).toContain(`onClick: (((e) => e) as Ctx)`);
  });

  it("constrains the slot with the classic runtime too", () => {
    const sf = parseSourceFile("/case.tsx", `const a = <button onClick={(e) => e} />;\n`, "tsx");
    const plan = jsxEmitPlan({ jsx: "react", jsxFactory: "h" }, jsxPragmas(""));
    const text = lowerJsx(sf, plan, (expression) =>
      jsxSlotNeedsContext(expression) ? "Ctx" : undefined,
    ).text;
    expect(text).toContain(`onClick: (((e) => e) as Ctx)`);
  });

  it("constrains a child callback with the children type", () => {
    const lowered = rewriteWithContext(`export const a = <Slot>{(index) => index}</Slot>;\n`);
    expect(lowered).toContain(`children: (((index) => index) as Ctx)`);
  });

  it("constrains an object literal's members, not the attribute as reported", () => {
    const lowered = rewriteWithContext(
      `export const a = <Row config={{ onOpen: (depth) => depth }} />;\n`,
    );
    expect(lowered).toContain(`config: (({ onOpen: (depth) => depth }) as Ctx)`);
  });

  it("constrains a spread attribute's object with the slot's constraint", () => {
    const lowered = rewriteWithContext(`export const a = <button {...{ onClick: (e) => e }} />;\n`);
    // The constraint itself accounts for a spread's partial props.
    expect(lowered).toContain(`...(({ onClick: (e) => e }) as Ctx)`);
    // A spread of a binding gets its type where it is declared: unchanged.
    const named = rewriteWithContext(
      `const p = { onClick: (e) => e }; export const a = <button {...p} />;\n`,
    );
    expect(named).not.toContain("Ctx");
  });

  it("leaves annotated functions and self-typed positions alone", () => {
    const annotated = rewriteWithContext(
      `export const a = <button onClick={(e: number) => e} />;\n`,
    );
    expect(annotated).not.toContain("Ctx");
    const mapped = rewriteWithContext(`export const a = <div>{[1].map((n) => n)}</div>;\n`);
    expect(mapped).not.toContain("Ctx");
  });

  it("keeps every source line", () => {
    const source = `export const a = (\n  <button\n    onClick={(e) => e}\n  />\n);\n`;
    const lowered = rewriteWithContext(source);
    expect(lowered.split("\n").length).toBe(source.split("\n").length);
  });

  it("finds the functions that need a contextual type", () => {
    const need = (source: string): boolean => {
      const sf = parseSourceFile("/case.tsx", source, "tsx");
      let found = false;
      const visit = (node: ts.Node): void => {
        if (ts.isJsxExpression(node) && node.expression !== undefined)
          found ||= jsxSlotNeedsContext(node.expression);
        ts.forEachChild(node, visit);
      };
      visit(sf);
      return found;
    };
    expect(need(`<a b={(x) => x} />;`)).toBe(true);
    expect(need(`<a b={({ x }) => x} />;`)).toBe(true);
    expect(need(`<a b={function (x) { return this; }} />;`)).toBe(true);
    expect(need(`<a b={((x) => x) as (x: number) => number} />;`)).toBe(false);
    expect(need(`<a b={(x: number) => x} />;`)).toBe(false);
    expect(need(`<a b={[1].map((x) => x)} />;`)).toBe(false);
    expect(need(`<a b={flag ? (x) => x : undefined} />;`)).toBe(true);
    expect(need(`<a b={{ c: { d: (x) => x } }} />;`)).toBe(true);
    expect(need(`<a b={(x = (y) => y) => x} />;`)).toBe(true);
    expect(need(`<a b={(x = 1) => x} />;`)).toBe(false);
  });
});

describe("lowerJsx type helpers", () => {
  it("declares the helpers it uses with names the file does not use", () => {
    const source = `const __jsx_known = 1; const __jsx_props = 2; export const a = <button onClick={(e) => e} />;\n`;
    const sf = parseSourceFile("/case.tsx", source, "tsx");
    const plan = jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas(""));
    const text = lowerJsx(sf, plan, (expression, helpers) =>
      jsxSlotNeedsContext(expression)
        ? `${helpers.known()}<${helpers.props()}<typeof X>>["a"]`
        : undefined,
    ).text;
    expect(text).toContain(`type __jsx_known_1<T> = T extends null | undefined ? never : T;`);
    expect(text).toContain(`type __jsx_props_1<T> =`);
    expect(text).toContain(`__jsx_known_1<__jsx_props_1<typeof X>>["a"]`);
    expect(text.split("\n").length).toBe(source.split("\n").length);
  });

  it("declares no helper a file's slots do not use", () => {
    const source = `export const a = <button onClick={(e) => e} />;\n`;
    const sf = parseSourceFile("/case.tsx", source, "tsx");
    const plan = jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas(""));
    const text = lowerJsx(sf, plan, (expression, helpers) =>
      jsxSlotNeedsContext(expression) ? `${helpers.partial()}<Ctx>` : undefined,
    ).text;
    expect(text).toContain(`type __jsx_partial<T> = { [K in keyof T]?: T[K] };`);
    expect(text).not.toContain("__jsx_props");
  });

  /** A file of `components` elements, each with a callback slot whose
   * context names a discriminants alias of its own component, as many
   * components with union props types do; with the identifiers in `taken`
   * declared first. */
  const discriminantsFile = (
    components: number,
    taken: readonly string[] = [],
  ): { text: string; probes: number } => {
    const lines = taken.map((name) => `const ${name} = 0;`);
    for (let i = 0; i < components; i++)
      lines.push(`export const use${i} = <button onClick={(e) => e} />;`);
    const source = `${lines.join("\n")}\n`;
    const sf = parseSourceFile("/case.tsx", source, "tsx");
    const plan = jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas(""));
    const arms = new Map<ts.Node, object>();
    const has = vi.spyOn(Set.prototype, "has");
    try {
      const text = lowerJsx(sf, plan, (expression, helpers) => {
        if (!jsxSlotNeedsContext(expression)) return undefined;
        let props = arms.get(expression);
        if (props === undefined) arms.set(expression, (props = {}));
        return `${helpers.arm()}<P, ${helpers.discriminants(props, props, "{ k: undefined }")}>`;
      }).text;
      return { text, probes: has.mock.calls.length };
    } finally {
      has.mockRestore();
    }
  };

  it("adds only a fixed-size alias reference per contextual slot", () => {
    // Exercise selector emission with a stub checker, without depending on
    // checker behavior or runtime measurements.
    const rewrite = (members: number, slots: number): string => {
      const selector = `{ ${Array.from({ length: members }, (_, i) => `d${i}: true`).join("; ")} }`;
      const sf = parseSourceFile(
        "/case.tsx",
        "<button onClick={(e) => e} />;\n".repeat(slots),
        "tsx",
      );
      const plan = jsxEmitPlan({ jsx: "react-jsx" }, jsxPragmas(""));
      const scope = {};
      const arm = {};
      const { text } = lowerJsx(sf, plan, (expression, helpers) =>
        jsxSlotNeedsContext(expression)
          ? `${helpers.arm()}<P, ${helpers.discriminants(scope, arm, selector)}>["onClick"]`
          : undefined,
      );
      expect(text.split(selector)).toHaveLength(2);
      expect(text.match(/__jsx_arm<P, __jsx_discriminants>\["onClick"\]/g)).toHaveLength(slots);
      return text;
    };
    const few = rewrite(20, 50);
    const many = rewrite(20, 400);
    expect(many.length / few.length).toBeLessThan(8);
    expect(many.length - few.length).toBe(rewrite(2, 400).length - rewrite(2, 50).length);
  });

  it("names each component's discriminants alias apart, past names the file uses", () => {
    const { text } = discriminantsFile(4, ["__jsx_discriminants", "__jsx_discriminants_2"]);
    expect(text.match(/type __jsx_discriminants\w* =/g)).toEqual([
      "type __jsx_discriminants_1 =",
      "type __jsx_discriminants_3 =",
      "type __jsx_discriminants_4 =",
      "type __jsx_discriminants_5 =",
    ]);
  });

  it("takes linear work to name the discriminants aliases of many components", () => {
    const few = discriminantsFile(50);
    const many = discriminantsFile(2000);
    expect(many.text.match(/type __jsx_discriminants\w* =/g)).toHaveLength(2000);
    expect(many.text).toContain("type __jsx_discriminants_1999 = { k: undefined };");
    // Each name is found in a bounded number of set lookups: a search that
    // restarted at the first suffix for every component would take about
    // 2000 * 2000 / 2 lookups, far past 40 times the work of 50 components.
    expect(many.probes / few.probes).toBeLessThan((2000 / 50) * 2);
  });
});
