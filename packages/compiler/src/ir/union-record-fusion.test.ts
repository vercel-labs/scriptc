import { expect, test } from "vitest";
import { STRING, type IrExpr, type IrModule, type IrRecordShape } from "./ir.js";
import { IR_VERSION } from "./serialize.js";
import { fuseRecordUnionCalls } from "./union-record-fusion.js";

const loc = { file: "union-record-fusion.ts", start: 0, end: 1 };
const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });

/** A module whose producer returns a wrap of a record literal with `width`
 * fields, against a record shape of the same width. */
function wideWrap(width: number): { mod: IrModule; shape: IrRecordShape } {
  const shape: IrRecordShape = {
    id: "r_wide",
    fields: Array.from({ length: width }, (_, index) => ({
      name: `field${String(index)}`,
      type: STRING,
    })),
  };
  const recordT = { kind: "record", shapeId: shape.id } as const;
  const unionT = { kind: "union", unionId: "u" } as const;
  return {
    shape,
    mod: {
      irVersion: IR_VERSION,
      sourceFile: loc.file,
      entry: "make",
      records: [shape, { id: "r_small", fields: [{ name: "label", type: STRING }] }],
      unions: [
        {
          id: "u",
          arms: [recordT, { kind: "record", shapeId: "r_small" }],
        },
      ],
      functions: [
        {
          name: "make",
          params: [{ localId: "x", name: "x", type: STRING }],
          returnType: unionT,
          locals: [{ id: "x", name: "x", type: STRING, mutable: false }],
          body: [
            {
              kind: "return",
              value: {
                kind: "unionWrap",
                unionId: "u",
                tag: 0,
                value: {
                  kind: "recordLit",
                  fields: shape.fields.map((field) => ({
                    name: field.name,
                    value: str(field.name),
                  })),
                  type: recordT,
                  loc,
                },
                type: unionT,
                loc,
              },
              loc,
            },
          ],
          loc,
        },
      ],
    },
  };
}

/** The shape with every read of one of its fields counted. */
function counted(shape: IrRecordShape): { shape: IrRecordShape; reads: () => number } {
  let reads = 0;
  const fields = new Proxy(shape.fields, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  return { shape: { ...shape, fields }, reads: () => reads };
}

test("a wide wrap literal matches its shape in linear reads", () => {
  const width = 512;
  const { mod, shape } = wideWrap(width);
  const { shape: indexed, reads } = counted(shape);
  const fused = fuseRecordUnionCalls({
    ...mod,
    records: mod.records!.map((record) => (record.id === shape.id ? indexed : record)),
  });
  // The producer's literal is far past the node budget, so nothing fuses: the
  // matcher still compared every field against the shape first.
  expect(fused.functions.map((fn) => fn.name)).toEqual(["make"]);
  // A search per literal field would read the shape's fields `width` times
  // each; one index of them reads each field once.
  expect(reads()).toBeLessThanOrEqual(2 * width);
});
