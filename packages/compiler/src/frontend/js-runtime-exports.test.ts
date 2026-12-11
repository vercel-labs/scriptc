/* A star-re-export graph can reconverge: several paths reach the same
 * module, so the paths to a leaf double per level while the module count
 * grows by two. The walk's path-local cycle set keeps each path from closing
 * on itself but re-walks a shared subgraph once per path, which is
 * exponential on that shape. These tests pin the work the walk does — the
 * star edges it resolves — so a regression fails with a count instead of a
 * wall-clock threshold. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vitest";
import { jsRuntimeExportOf } from "./js-runtime-exports.js";
import type { RuntimeExport } from "./js-runtime-exports.js";
import { loadProgram } from "./program-node.js";
import * as ts from "./ts7/adapter.js";

interface LoadedProject {
  readonly directory: string;
  readonly program: ReturnType<typeof loadProgram>["program"];
  dispose(): void;
}

/** A project of JavaScript modules beside the declarations that stand in for
 * them, loaded from its `main.ts` entry. */
function load(files: Record<string, string>): LoadedProject {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "scriptc-runtime-exports-")));
  writeFileSync(join(directory, "package.json"), '{"type":"module"}');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  const loaded = loadProgram(join(directory, "main.ts"));
  return {
    directory,
    program: loaded.program,
    dispose: () => {
      loaded.dispose();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

/** The runtime export `name` of one of the project's modules, with the number
 * of star edges the walk resolved to answer it. */
function walk(
  loaded: LoadedProject,
  module: string,
  name: string,
): { result: RuntimeExport | null; edges: number } {
  const sources = new Map(loaded.program.getSourceFiles().map((sf) => [sf.fileName, sf] as const));
  const source = sources.get(join(loaded.directory, module));
  if (source === undefined) throw new Error(`the program has no source for ${module}`);
  const checker = loaded.program.getTypeChecker();
  let edges = 0;
  const result = jsRuntimeExportOf(
    {
      checker,
      resolveImport: (from, specifier) => {
        edges += 1;
        return sources.get(resolve(dirname(from.fileName), specifier)) ?? null;
      },
      isCjsModule: () => false,
    },
    source,
    name,
  );
  return { result, edges };
}

/** A diamond `levels` deep: both hubs at each level star the next level's two
 * hubs, so every path from `h0a.js` ends at `leaf.js` — 2**levels paths over
 * 2*levels hubs. */
function diamond(levels: number): Record<string, string> {
  const files: Record<string, string> = {
    "main.ts": 'import { value } from "./h0a.js";\nconsole.log(value);\n',
    "h0a.d.ts": "export declare const value: number;\n",
    "leaf.js": "export const value = 1;\n",
  };
  for (let level = 0; level < levels; level++) {
    for (const side of ["a", "b"]) {
      files[`h${level}${side}.js`] =
        level === levels - 1
          ? 'export * from "./leaf.js";\n'
          : `export * from "./h${level + 1}a.js";\nexport * from "./h${level + 1}b.js";\n`;
    }
  }
  return files;
}

test("a reconverging star ladder resolves one name in one visit per module", () => {
  // The deep case first, so a walk that follows every path fails with the
  // count that says so (2**16 paths) rather than a small one.
  for (const levels of [16, 4]) {
    const loaded = load(diamond(levels));
    try {
      const { result, edges } = walk(loaded, "h0a.js", "value");
      expect(result?.conflict).toBeUndefined();
      expect(result?.symbol ?? null).not.toBeNull();
      // Each hub resolves its own star edges once however many paths reach
      // it; walking per path resolves 2**levels of them.
      expect(edges).toBeLessThanOrEqual(4 * levels);
    } finally {
      loaded.dispose();
    }
  }
});

test("a reconverging star ladder still reports a name no module provides", () => {
  const loaded = load(diamond(16));
  try {
    expect(walk(loaded, "h0a.js", "absent").result).toBeNull();
  } finally {
    loaded.dispose();
  }
});

test("two star paths that end at different declarations stay a conflict", () => {
  const loaded = load({
    "main.ts": 'import { value } from "./h0a.js";\nconsole.log(value);\n',
    "h0a.d.ts": "export declare const value: number;\n",
    "h0a.js": 'export * from "./left.js";\nexport * from "./right.js";\n',
    "left.js": 'export * from "./left-leaf.js";\n',
    "right.js": 'export * from "./right-leaf.js";\n',
    "left-leaf.js": "export const value = 1;\n",
    "right-leaf.js": "export const value = 2;\n",
  });
  try {
    const { result } = walk(loaded, "h0a.js", "value");
    expect(result?.conflict).toBe(true);
    expect(result?.symbol ?? null).toBeNull();
  } finally {
    loaded.dispose();
  }
});

test("a cycle-truncated answer does not poison a later explicit re-export", () => {
  // `a` reaches `b` first, and `b` closes the cycle a -> b -> c -> a, so that
  // visit answers nothing: a frame the path truncated may not be memoized.
  // `wrapper` names `b.value` explicitly, which must resolve the real leaf
  // through `a` rather than read a poisoned answer and fall through to its
  // star of `other.js` — a different declaration, which the linker would
  // report as a conflict.
  const loaded = load({
    "main.ts": 'import { value } from "./root.js";\nconsole.log(value);\n',
    "root.d.ts": "export declare const value: number;\n",
    "root.js": 'export * from "./a.js";\nexport * from "./wrapper.js";\n',
    "a.js": 'export * from "./b.js";\nexport * from "./leaf.js";\n',
    "b.js": 'export * from "./c.js";\n',
    "c.js": 'export * from "./a.js";\n',
    "wrapper.js": 'export { value } from "./b.js";\nexport * from "./other.js";\n',
    "leaf.js": "export const value = 1;\n",
    "other.js": "export const value = 2;\n",
  });
  try {
    const sources = new Map(
      loaded.program.getSourceFiles().map((sf) => [sf.fileName, sf] as const),
    );
    const leaf = sources.get(join(loaded.directory, "leaf.js"));
    if (leaf === undefined) throw new Error("the program has no source for leaf.js");
    const statement = leaf.statements.nodes.find(ts.isVariableStatement);
    const declaration = statement?.declarationList.declarations.nodes[0];
    if (declaration === undefined) throw new Error("leaf.js has no export declaration");
    const leafSymbol = loaded.program.getTypeChecker().getSymbolAtLocation(declaration.name);
    for (const [module, name] of [
      ["wrapper.js", "value"],
      ["root.js", "value"],
    ] as const) {
      const { result } = walk(loaded, module, name);
      expect(result?.conflict).toBeUndefined();
      expect(result?.symbol ?? null).toBe(leafSymbol);
    }
  } finally {
    loaded.dispose();
  }
});

test("a star cycle beside a reconverging path still resolves the name", () => {
  const loaded = load({
    "main.ts": 'import { value } from "./h0a.js";\nconsole.log(value);\n',
    "h0a.d.ts": "export declare const value: number;\n",
    "h0a.js": 'export * from "./h1a.js";\nexport * from "./h0b.js";\n',
    "h0b.js": 'export * from "./h0a.js";\nexport * from "./h1a.js";\n',
    "h1a.js": 'export * from "./leaf.js";\n',
    "leaf.js": "export const value = 1;\n",
  });
  try {
    const { result } = walk(loaded, "h0a.js", "value");
    expect(result?.conflict).toBeUndefined();
    expect(result?.symbol ?? null).not.toBeNull();
  } finally {
    loaded.dispose();
  }
});
