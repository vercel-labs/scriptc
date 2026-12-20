/* A carrier probe costs work in proportion to the module's types.
 *
 * Whether boxing a value can box a native RegExp, a Buffer, a dgram socket, a
 * ChildProcess or a text codec record asks which records, unions and class
 * fields carry one, directly or through other members. That set was solved by
 * sweeping every shape until none changed, so a chain of records that
 * alternate through union fields and ends in the leaf advanced one member per
 * sweep. The set is now propagated from the shapes that hold the leaf to the
 * shapes that hold them, so each member and each dependency is reached once,
 * and a codec record's class is read from its fields once rather than at
 * every reference to the shape.
 *
 * The tests count work, not seconds: a type visited, a shape classified, a
 * member taken off the worklist, and a reverse edge walked. Four times the
 * members may cost no more than a quarter more work per member, and four
 * times the fields may cost no more than a quarter more work per field. A
 * linear cost holds both; a sweep fails the first, and a field scan at every
 * reference fails the second. The deepest record's probe also resolves, so a
 * cheap but wrong answer does not pass. */
import { expect, test } from "vitest";
import { IR_VERSION } from "../src/ir/serialize.js";
import {
  DYN,
  F64,
  STRING,
  VOID,
  type IrModule,
  type IrRecordShape,
  type IrStmt,
  type IrType,
  type IrUnionDef,
} from "../src/ir/ir.js";
import { moduleRuntimeFeatures, takeCarrierProbeWork } from "../src/ir/runtime-features.js";

const loc = { file: "carriers.ts", start: 0, end: 0 };
const record = (shapeId: string): IrType => ({ kind: "record", shapeId });
const union = (unionId: string): IrType => ({ kind: "union", unionId });
const REGEX: IrType = { kind: "regex" };

/** A module of `records` and `unions` that boxes a value of type `boxed` into
 * the untyped tier and reads its `test` member, which is what the carrier
 * probes run for. */
function probeModule(records: IrRecordShape[], unions: IrUnionDef[], boxed: IrType): IrModule {
  const box: IrStmt = {
    kind: "exprStmt",
    loc,
    expr: {
      kind: "dynFrom",
      value: { kind: "varRef", localId: "value.0", type: boxed, loc },
      type: DYN,
      loc,
    },
  };
  const read: IrStmt = {
    kind: "exprStmt",
    loc,
    expr: {
      kind: "dynKeyGet",
      value: { kind: "varRef", localId: "value.0", type: DYN, loc },
      key: { kind: "strLit", value: "test", type: STRING, loc },
      type: DYN,
      loc,
    },
  };
  return {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    functions: [{ name: "main", params: [], locals: [], returnType: VOID, body: [box, read], loc }],
    records,
    unions,
  };
}

/** The work the carrier probes did for a chain of `records` that ends in
 * `end`, and whether the module boxes a RegExp. */
function chain(records: number, end: IrType = REGEX): IrModule {
  const shapes: IrRecordShape[] = [];
  const unions: IrUnionDef[] = [];
  for (let i = 0; i < records; i++)
    shapes.push({
      id: `r${i}`,
      fields: [{ name: "next", type: i + 1 < records ? union(`u${i}`) : end }],
    });
  for (let i = 0; i + 1 < records; i++)
    unions.push({ id: `u${i}`, arms: [record(`r${i + 1}`), STRING] });
  return probeModule(shapes, unions, record("r0"));
}

/** One holder of `fields` fields that all name the same record shape, which
 * has `wide` fields of its own, and names a `%TextDecoder` field when `codec`
 * asks it to: the probe meets the shape `fields` times while the shape is
 * classified once. */
function fanIn(fields: number, wide: number, codec = false): IrModule {
  const target: IrRecordShape = {
    id: "target",
    fields: Array.from({ length: wide }, (_, i) => ({ name: `g${i}`, type: F64 })),
  };
  if (codec) target.fields.push({ name: "%TextDecoder", type: F64 });
  return probeModule(
    [
      {
        id: "holder",
        fields: Array.from({ length: fields }, (_, i) => ({
          name: `f${i}`,
          type: record("target"),
        })),
      },
      target,
    ],
    [],
    record("holder"),
  );
}

/** The work the carrier probes did for `mod`, and the features it asks for. */
function measure(mod: IrModule) {
  takeCarrierProbeWork();
  const features = moduleRuntimeFeatures(mod);
  return { work: takeCarrierProbeWork(), features };
}

test("a chain of records and unions that ends in a RegExp reaches the probe", () => {
  expect(measure(chain(200)).features.builtinMethodValue).toBe(true);
  // The same chain ending in a string boxes no RegExp, and says so.
  expect(measure(chain(200, STRING)).features.builtinMethodValue).toBe(false);
});

test("the carrier probe costs the same per member at any chain length", () => {
  const short = measure(chain(64));
  const long = measure(chain(256));
  expect(short.work).toBeGreaterThan(0);
  expect(long.work).toBeGreaterThan(short.work);
  // A quarter more per member is the allowance; the sweep cost 3.5 times as
  // much per member at four times the length.
  expect(long.work / 256).toBeLessThanOrEqual((short.work / 64) * 1.25);
});

test("a record shape met from many members is classified once", () => {
  // A codec record reached through a holder still selects both its units, so
  // a cached classification is not mistaken for "no codec".
  const codec = measure(fanIn(4, 4, true)).features;
  expect(codec.textCodecDyn).toBe(true);
  expect(codec.legacyTextDecoder).toBe(true);
  // Two records of `fields` and `wide` fields: the same total field count at
  // both sizes. Reading the codec class of the wide shape at every one of the
  // holder's references costs fields times wide; reading it once, fields.
  const short = measure(fanIn(400, 400));
  const long = measure(fanIn(1_600, 1_600));
  expect(long.features.textCodecDyn).toBe(false);
  expect(long.work / (2 * 1_600)).toBeLessThanOrEqual((short.work / (2 * 400)) * 1.25);
});
