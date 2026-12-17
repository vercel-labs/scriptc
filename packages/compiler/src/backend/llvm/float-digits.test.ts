import { expect, test } from "vitest";
import { F64, STRING, VOID, type IrExpr, type IrModule } from "../../ir/ir.js";
import { validateModule } from "../../ir/validate.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "float-digits.ir.json", start: 0, end: 0 };
const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });

function call(fn: string, args: IrExpr[]): IrExpr {
  return { kind: "libCall", fn: fn as "num.f64ShortestDigits", args, type: STRING, loc };
}

function moduleWith(expr: IrExpr): IrModule {
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name: "format",
        params: [],
        returnType: STRING,
        locals: [],
        body: [{ kind: "return", value: expr, loc }],
        loc,
      },
    ],
  };
}

test("the shortest-digit calls lower to their runtime symbols", () => {
  const mod = moduleWith(call("num.f64ShortestDigits", [num(0.1)]));
  expect(validateModule(mod)).toEqual([]);
  const llvm = emitLlvmModule(mod);
  expect(llvm).toContain("declare ptr @scr_f64_shortest_digits(double)");
  expect(llvm).toContain("call ptr @scr_f64_shortest_digits(double");

  const f32 = emitLlvmModule(moduleWith(call("num.f32ShortestDigits", [num(0.1)])));
  expect(f32).toContain("declare ptr @scr_f32_shortest_digits(double)");
});

test("the fixed and scientific forms pass the digit count through", () => {
  const fixed = emitLlvmModule(moduleWith(call("num.f64FixedEven", [num(2.5), num(0)])));
  expect(fixed).toContain("declare ptr @scr_f64_fixed_even(double, double)");
  expect(fixed).toMatch(/call ptr @scr_f64_fixed_even\(double .*?, double .*?\)/);

  const exp = emitLlvmModule(moduleWith(call("num.f64ExpEven", [num(1.005), num(2)])));
  expect(exp).toContain("declare ptr @scr_f64_exp_even(double, double)");
});
