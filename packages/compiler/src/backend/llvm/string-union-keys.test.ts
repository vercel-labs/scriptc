/* The key encoding of Maps and Sets keyed by a string-armed nullable union:
 * prepending the escape byte is a concatenation and can raise the catchable
 * RangeError. These cases pin that the emitted code tests the pending state
 * before the encoded key is used, so a failed escape never becomes a key. */
import { expect, test } from "vitest";
import { BOOL, F64, STRING, type IrExpr, type IrModule, type IrType } from "../../ir/ir.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "string-union-keys.ts", start: 0, end: 1 };
const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });

/** `map.has(key)` on a Map keyed by `keyType`, as the module's entry. */
function lookup(keyType: IrType): IrModule {
  const mapType: IrType = { kind: "map", key: keyType, value: F64 };
  const params = [
    { localId: "map", name: "map", type: mapType },
    { localId: "key", name: "key", type: keyType },
  ];
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    unions: [{ id: "su", arms: [{ kind: "undefinedT" }, STRING] }],
    functions: [
      {
        name: "main",
        loc,
        params,
        returnType: BOOL,
        locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
        body: [
          {
            kind: "return",
            loc,
            value: {
              kind: "mapIntrinsic",
              method: "has",
              receiver: ref("map", mapType),
              args: [ref("key", keyType)],
              type: BOOL,
              loc,
            },
          },
        ],
      },
    ],
  };
}

test("a string-union key's escape tests the pending error before the lookup", () => {
  const ir = emitLlvmModule(lookup({ kind: "union", unionId: "su" }));
  const escape = ir.indexOf("= call ptr @sc_ukey_escape(ptr");
  const test = ir.indexOf("= icmp ne i32 %", escape);
  const entryRead = ir.indexOf("= call ptr @sc_map_entry_str(ptr", escape);
  expect(escape).toBeGreaterThan(-1);
  // The pending test (exc.t/exc.u nodes) follows the escape and precedes the
  // entry read, so the empty result of a failed escape is never a key.
  expect(test).toBeGreaterThan(escape);
  expect(entryRead).toBeGreaterThan(test);
  expect(ir).toMatch(/exc\.u\d+:[^]*call void @scr_str_release\(ptr/);
});

test("a plain string key encodes nothing", () => {
  const ir = emitLlvmModule(lookup(STRING));
  expect(ir).not.toContain("@sc_ukey_escape(ptr");
});
