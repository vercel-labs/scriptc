import { expect, test } from "vitest";
import { arrayOf, STRING, VOID, type IrExpr, type IrModule } from "../../ir/ir.js";
import { validateModule } from "../../ir/validate.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "traceback.ir.json", start: 0, end: 0 };

test("traceback.capture validates and reads the frame array", () => {
  const call: IrExpr = {
    kind: "libCall",
    fn: "traceback.capture",
    args: [],
    type: arrayOf(STRING),
    loc,
  };
  const module: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name: "frames",
        params: [],
        returnType: arrayOf(STRING),
        locals: [],
        body: [{ kind: "return", value: call, loc }],
        loc,
      },
    ],
  };
  expect(validateModule(module)).toEqual([]);
  const llvm = emitLlvmModule(module);
  expect(llvm).toContain("declare ptr @scr_traceback_capture()");
  expect(llvm).toContain("call ptr @scr_traceback_capture()");
});
