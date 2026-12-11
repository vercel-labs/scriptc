import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runFrontend } from "../src/frontend/pipeline.js";
import { loadProgram } from "../src/frontend/program.js";
import { createNodeFrontendServices } from "../src/frontend/services-node.js";

const dir = join(
  import.meta.dirname,
  "../../../node_modules/.cache/scriptc-tests/symbol-table-immutability",
);

function lowerSnippet(name: string, source: string) {
  const root = join(dir, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const entry = join(root, "main.ts");
  writeFileSync(entry, source);
  const services = createNodeFrontendServices();
  try {
    const fe = runFrontend(entry, (p, o) => loadProgram(p, services, o));
    try {
      return fe.lower();
    } finally {
      fe.dispose();
    }
  } finally {
    services.close();
  }
}

describe("static symbol-table immutability and receiver purity", () => {
  test("folds pure immutable static symbol tables including subclass reads", () => {
    const res = lowerSnippet(
      "pure",
      `
      class Table {
        static readonly Symbol = { Name: Symbol.for("test:pure:Name") };
      }
      class Sub extends Table {
        [Table.Symbol.Name] = "ok";
      }
      const s = new Sub();
      console.log((s as any)[Sub.Symbol.Name]);
      `,
    );
    expect(res.diagnostics).toEqual([]);
    expect(res.module).not.toBeNull();
    const cls = res.module!.classes?.find((c) => c.name === "Sub");
    expect(cls?.fields.some((f) => f.name === "%symbol:Symbol(test:pure:Name)")).toBe(true);
  });

  test("refuses folding when key receiver has side effects", () => {
    const res = lowerSnippet(
      "effectful",
      `
      class Table {
        static readonly Symbol = { Name: Symbol.for("test:eff:Name") };
      }
      class Row extends Table {
        [Table.Symbol.Name] = "rows";
      }
      let calls = 0;
      function getSym(): typeof Table.Symbol {
        calls++;
        return { Name: Symbol.for("test:eff:Other") } as typeof Table.Symbol;
      }
      const r: any = new Row();
      console.log(r[getSym().Name], calls);
      `,
    );
    expect(res.diagnostics).toEqual([]);
    const init = res.module!.functions.find((f) => f.name === "%init.0");
    expect(JSON.stringify(init?.body)).toContain('"callee":"getSym"');
  });

  test("disables folding when the table is observed through a bracket read on the table", () => {
    const res = lowerSnippet(
      "bracket-table-read",
      `
      class Table {
        static readonly Symbol = { Name: Symbol.for("test:bt:Name") };
      }
      class Row extends Table {
        [Table.Symbol.Name] = "rows";
      }
      const observed = Table.Symbol["Name"];
      console.log(observed, new Row());
      `,
    );
    expect(res.diagnostics.some((d) => d.code === "SC1090")).toBe(true);
  });

  test("disables folding when Object.assign targets a bracket-accessed symbol table", () => {
    for (const [label, mutation] of [
      ["direct-bracket", `Object.assign(Table["Symbol"], { Name: Symbol.for("test:mut:1") });`],
      ["subclass-bracket", `Object.assign(Sub["Symbol"], { Name: Symbol.for("test:mut:2") });`],
      [
        "dynamic-key-bracket",
        `const k = "Symbol"; Object.assign((Table as any)[k], { Name: Symbol.for("test:mut:3") });`,
      ],
      [
        "bracket-assign-callee",
        `Object["assign"](Table["Symbol"], { Name: Symbol.for("test:mut:4") });`,
      ],
    ] as const) {
      const res = lowerSnippet(
        `assign-${label}`,
        `
        class Table {
          static readonly Symbol = { Name: Symbol.for("test:mut:Orig") };
        }
        class Sub extends Table {
          [Table.Symbol.Name] = "rows";
        }
        ${mutation}
        console.log(new Sub());
        `,
      );
      expect(
        res.diagnostics.some((d) => d.code === "SC1090"),
        label,
      ).toBe(true);
    }
  });
});
