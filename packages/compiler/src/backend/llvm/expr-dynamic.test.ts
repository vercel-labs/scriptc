import { expect, test } from "vitest";
import {
  BOOL,
  DYN,
  NULL_T,
  STRING,
  UNDEFINED_T,
  type IrExpr,
  type IrModule,
  type IrType,
} from "../../ir/ir.js";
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

test("an untyped binding starts as the immortal undefined or null without a retain", () => {
  const unit = (u: "undefined" | "null"): IrExpr => ({
    kind: "dynFrom",
    value: { kind: "unitLit", unit: u, type: u === "undefined" ? UNDEFINED_T : NULL_T, loc },
    type: DYN,
    loc,
  });
  const ids = ["a", "b", "c"];
  const module: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      { name: "main", loc, params: [], locals: [], returnType: { kind: "void" }, body: [] },
      {
        name: "hoisted",
        tier: "dynamic",
        loc,
        params: [],
        locals: ids.map((id) => ({ id, name: id, type: DYN, mutable: true })),
        returnType: DYN,
        body: [
          { kind: "varDecl", localId: "a", init: unit("undefined"), loc },
          { kind: "varDecl", localId: "b", init: unit("undefined"), loc },
          { kind: "varDecl", localId: "c", init: unit("null"), loc },
          { kind: "return", value: ref("a", DYN), loc },
        ],
      },
    ],
  };
  expect(validateModule(module)).toEqual([]);
  const ir = emitLlvmModule(module, { pointerBits: 64 });
  const match = /^define [^\n]*@sc_b?f_hoisted\([^]*?^}/m.exec(ir);
  expect(match).not.toBeNull();
  const body = match![0];
  // Both unit nodes are immortal: no retain, and the undefined call is
  // memory(none) so LLVM can merge one function's calls.
  expect(body).not.toContain("@scr_dyn_retain_v");
  expect(body).toContain("call ptr @scr_dyn_undefined() nounwind willreturn memory(none)");
  expect(body).toContain("call ptr @scr_dyn_new_null()");
});
