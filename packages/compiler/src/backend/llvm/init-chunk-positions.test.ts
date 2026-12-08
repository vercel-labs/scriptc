import { expect, test } from "vitest";
import {
  STRING,
  VOID,
  type IrFunction,
  type IrModule,
  type IrStmt,
  type SrcLoc,
} from "../../ir/ir.js";
import { emitLlvmModule } from "./emitter.js";

const file = "/work/chunked.ts";
const source = "// module scope\nthrow new Error();\n";
const at = (text: string): SrcLoc => {
  const start = source.indexOf(text);
  return { file, start, end: start + text.length };
};
const moduleLoc = at("// module scope");
const throwLoc = at("throw new Error();");

const fn = (name: string, body: IrStmt[], loc: SrcLoc): IrFunction => ({
  name,
  params: [],
  returnType: VOID,
  locals: [],
  body,
  loc,
});
const call = (callee: string, loc: SrcLoc): IrStmt => ({
  kind: "exprStmt",
  expr: { kind: "call", callee, args: [], type: VOID, loc },
  loc,
});

function module(): IrModule {
  return {
    irVersion: 17,
    sourceFile: file,
    entry: "%main",
    functions: [
      fn("%main", [call("%init.0", moduleLoc)], moduleLoc),
      fn("%init.0", [call("%init.0%chunk0", moduleLoc)], moduleLoc),
      fn(
        "%init.0%chunk0",
        [
          {
            kind: "throw",
            value: { kind: "strLit", value: "boom", type: STRING, loc: throwLoc },
            loc: throwLoc,
          },
        ],
        moduleLoc,
      ),
    ],
  };
}

test("an initializer chunk updates its caller's frame positions without pushing a frame", () => {
  const llvm = emitLlvmModule(module(), {
    debugSources: new Map([[file, source]]),
    positionSources: new Map([[file, source]]),
    sanitizeAttributes: false,
  });
  const chunk = new RegExp(
    "define internal void @sc_f__x25_init_0_x25_chunk0\\(ptr %caller_source_frame\\)[\\s\\S]*?\\n}",
  ).exec(llvm)?.[0];
  expect(chunk).toBeDefined();
  expect(chunk).not.toContain("%source_frame = alloca");
  expect(chunk).not.toContain("scr_stack_enter");
  expect(chunk).toContain("ptr %caller_source_frame");
  expect(chunk).toContain("store i32 2");
  expect(chunk).toContain("store i32 1");
  expect(llvm).toContain("call void @sc_f__x25_init_0_x25_chunk0(ptr %source_frame)");
});

test("a capture-free initializer keeps the frame its pure chunks write", () => {
  const pure = module();
  pure.functions[2]!.body = [
    {
      kind: "exprStmt",
      expr: { kind: "strLit", value: "pure", type: STRING, loc: throwLoc },
      loc: throwLoc,
    },
  ];
  const llvm = emitLlvmModule(pure, {
    debugSources: new Map([[file, source]]),
    sanitizeAttributes: false,
  });
  const init = /define internal void @sc_f__x25_init_0\(\)[\s\S]*?\n}/.exec(llvm)?.[0];
  expect(init).toBeDefined();
  expect(init).toContain("%source_frame = alloca");
  expect(llvm).toContain("call void @sc_f__x25_init_0_x25_chunk0(ptr %source_frame)");
});

test("a WASI initializer chunk does not write a null caller frame", () => {
  const llvm = emitLlvmModule(module(), {
    wasi: true,
    debugSources: new Map([[file, source]]),
    positionSources: new Map([[file, source]]),
    sanitizeAttributes: false,
  });
  const chunk =
    /define internal void @sc_f__x25_init_0_x25_chunk0\(ptr %caller_source_frame\)[\s\S]*?\n}/.exec(
      llvm,
    )?.[0];
  expect(chunk).toBeDefined();
  expect(chunk).not.toContain("ptr %caller_source_frame, i32");
  expect(llvm).toContain("call void @sc_f__x25_init_0_x25_chunk0(ptr null)");
});
