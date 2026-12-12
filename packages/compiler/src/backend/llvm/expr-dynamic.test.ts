import { expect, test } from "vitest";
import { BOOL, DYN, STRING, type IrExpr, type IrModule, type IrType } from "../../ir/ir.js";
import { validateModule } from "../../ir/validate.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "dyn-eq.ts", start: 0, end: 1 };
const ref = (id: string, type: IrType): IrExpr => ({ kind: "varRef", localId: id, type, loc });
const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });

function compare(left: IrExpr, right: IrExpr, negated = false): string {
  const params = [
    { localId: "v", name: "v", type: DYN },
    { localId: "s", name: "s", type: STRING },
  ];
  const module: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      { name: "main", loc, params: [], locals: [], returnType: { kind: "void" }, body: [] },
      {
        name: "compare",
        tier: "dynamic",
        loc,
        params,
        locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
        returnType: BOOL,
        body: [
          {
            kind: "return",
            value: {
              kind: "dynScalarEq",
              left,
              right,
              ...(negated ? { negated: true as const } : {}),
              type: BOOL,
              loc,
            },
            loc,
          },
        ],
      },
    ],
  };
  expect(validateModule(module)).toEqual([]);
  const ir = emitLlvmModule(module, { pointerBits: 64 });
  // The comparison lives in the borrowed-parameter body.
  const match = /^define internal [^\n]*@sc_bf_compare\([^]*?^}/m.exec(ir);
  expect(match).not.toBeNull();
  return match![0];
}

test("an untyped value compared to a string literal tests the literal inline", () => {
  for (const [left, right] of [
    [ref("v", DYN), str("<")],
    [str("<"), ref("v", DYN)],
  ] as const) {
    for (const negated of [false, true]) {
      const body = compare(left, right, negated);
      expect(body).toMatch(/call zeroext i1 @sc_streq_\w+\(ptr /);
      expect(body).not.toContain("@sc_str_eq");
      expect(body).not.toContain("@scr_str_eq");
    }
  }
});

test("an untyped value compared to a string variable keeps the shared string compare", () => {
  const body = compare(ref("v", DYN), ref("s", STRING));
  expect(body).toContain("@sc_str_eq");
  expect(body).not.toContain("@sc_streq_");
});
