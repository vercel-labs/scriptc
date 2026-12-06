import { expect, test } from "vitest";
import { encodeModuleBinary } from "./codec.js";
import { IR_CODEC_LAYOUT } from "./codec.generated.js";
import { F64, STRING, VOID, type IrExpr, type IrModule } from "./ir.js";
import {
  IR_ENVELOPE_FORMAT,
  IR_ENVELOPE_VERSION,
  MAX_JSON_DEPTH,
  parseIrEnvelope,
  type IrEnvelopeParseResult,
  type IrEnvelopeParseFailure,
} from "./external-format.js";
import { IR_VERSION, serializeModule } from "./serialize.js";

const loc = { file: "external-format.test.ts", start: 0, end: 0 };

function valuesModule(values: number[]): IrModule {
  return {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "main",
        params: [],
        locals: [],
        returnType: VOID,
        loc,
        body: values.map((value) => ({
          kind: "exprStmt",
          expr: { kind: "numLit", value, type: F64, loc },
          loc,
        })),
      },
    ],
  };
}

/** An envelope whose `module` value is the module's compact encoding, so
 * sentinels and function chunks are the ones production writes. */
function envelopeText(
  module: IrModule,
  fields: { readonly beforeModule?: string; readonly irVersion?: number } = {},
): string {
  return (
    `{"format":"scriptc-ir","formatVersion":1,` +
    `"irVersion":${fields.irVersion ?? module.irVersion},` +
    `"runtimeAbi":{"min":54,"max":54},"capabilities":["core-static"],` +
    `${fields.beforeModule ?? ""}"module":${serializeModule(module, true)}}`
  );
}

function expectOk(result: IrEnvelopeParseResult) {
  if (!result.ok) throw new Error(JSON.stringify(result.failures));
  return result.envelope;
}

function expectFailures(result: IrEnvelopeParseResult): readonly IrEnvelopeParseFailure[] {
  if (result.ok) throw new Error("expected the envelope to be rejected");
  return result.failures;
}

function varint(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = value;
  do {
    const byte = remaining % 128;
    remaining = Math.floor(remaining / 128);
    bytes.push(remaining > 0 ? byte + 128 : byte);
  } while (remaining > 0);
  return Buffer.from(bytes);
}

function framed(
  module: IrModule,
  header: Record<string, unknown> = {},
  layout: string = IR_CODEC_LAYOUT,
  formatVersion = 1,
): Buffer {
  const headerText = JSON.stringify({
    format: "scriptc-ir",
    formatVersion: 1,
    irVersion: module.irVersion,
    runtimeAbi: { min: 54, max: 54 },
    capabilities: ["core-static"],
    ...header,
  });
  const headerBytes = Buffer.from(headerText, "utf8");
  const layoutBytes = Buffer.from(layout, "utf8");
  return Buffer.concat([
    Buffer.from("SCEI", "utf8"),
    varint(formatVersion),
    varint(layoutBytes.length),
    layoutBytes,
    varint(headerBytes.length),
    headerBytes,
    encodeModuleBinary(module),
  ]);
}

test("a JSON envelope parses and keeps the module's special numbers", () => {
  const module = valuesModule([NaN, Infinity, -Infinity, -0, 1.5]);
  const envelope = expectOk(parseIrEnvelope(envelopeText(module)));
  expect(envelope.format).toBe(IR_ENVELOPE_FORMAT);
  expect(envelope.formatVersion).toBe(IR_ENVELOPE_VERSION);
  expect(envelope.irVersion).toBe(IR_VERSION);
  expect(envelope.capabilities).toEqual(["core-static"]);
  expect(envelope.runtimeAbi).toEqual({ min: 54, max: 54 });
  const body = envelope.module.functions[0]!.body;
  expect(body.length).toBe(5);
  for (let index = 0; index < body.length; index++) {
    const statement = body[index]!;
    if (statement.kind !== "exprStmt" || statement.expr.kind !== "numLit")
      throw new Error("lost a numeric literal");
    expect(Object.is(statement.expr.value, [NaN, Infinity, -Infinity, -0, 1.5][index])).toBe(true);
  }
});

test("optional producer, sources, and extensions survive parsing", () => {
  const module = valuesModule([0]);
  const text =
    `{"format":"scriptc-ir","formatVersion":1,"irVersion":17,` +
    `"runtimeAbi":{"min":54},"capabilities":["core-static","classes"],` +
    `"producer":{"name":"example","version":"2.0.0"},` +
    `"sources":[{"file":"a.src","text":"hello","sourceMap":"{}"}],` +
    `"extensions":{"future":true},` +
    `"module":${serializeModule(module, true)}}`;
  const envelope = expectOk(parseIrEnvelope(text));
  expect(envelope.runtimeAbi).toEqual({ min: 54 });
  expect(envelope.capabilities).toEqual(["core-static", "classes"]);
  expect(envelope.producer).toEqual({ name: "example", version: "2.0.0" });
  expect(envelope.sources).toEqual([{ file: "a.src", text: "hello", sourceMap: "{}" }]);
  expect(envelope.extensions).toEqual({ future: true });
});

test("a function larger than one parse range is decoded", () => {
  const module = valuesModule([0]);
  const large = "x".repeat(2 * 1024 * 1024 + 4096);
  const bigValue: IrExpr = { kind: "strLit", value: large, type: STRING, loc };
  module.functions[0]!.body.push({ kind: "exprStmt", expr: bigValue, loc });
  const envelope = expectOk(parseIrEnvelope(envelopeText(module)));
  const statement = envelope.module.functions[0]!.body[1];
  if (statement?.kind !== "exprStmt" || statement.expr.kind !== "strLit")
    throw new Error("lost the large string");
  expect(statement.expr.value.length).toBe(large.length);
});

test("the framed binary form parses and checks the codec layout", () => {
  const module = valuesModule([1, 2]);
  const envelope = expectOk(parseIrEnvelope(framed(module)));
  expect(envelope.module.functions[0]!.body.length).toBe(2);

  const wrongLayout = expectFailures(parseIrEnvelope(framed(module, {}, "0000000000000000")));
  expect(wrongLayout.map((failure) => failure.code)).toEqual(["SC3011"]);
  expect(wrongLayout[0]?.message).toContain("UTF-8 JSON");

  const newerFormat = expectFailures(parseIrEnvelope(framed(module, {}, IR_CODEC_LAYOUT, 2)));
  expect(newerFormat.map((failure) => failure.code)).toEqual(["SC3011"]);

  const withModuleField = expectFailures(parseIrEnvelope(framed(module, { module: null })));
  expect(withModuleField.map((failure) => failure.code)).toEqual(["SC3010"]);

  const payload = framed(module);
  const truncated = expectFailures(parseIrEnvelope(payload.subarray(0, payload.length - 3)));
  expect(truncated.map((failure) => failure.code)).toEqual(["SC3010"]);
});

test("the format, format version, and IR version fail closed", () => {
  const module = valuesModule([0]);
  const text = envelopeText(module);
  expect(expectFailures(parseIrEnvelope(text.replace('"scriptc-ir"', '"other"')))[0]?.code).toBe(
    "SC3010",
  );
  expect(
    expectFailures(parseIrEnvelope(text.replace('"formatVersion":1', '"formatVersion":2')))[0]
      ?.code,
  ).toBe("SC3011");
  expect(
    expectFailures(parseIrEnvelope(envelopeText(module, { irVersion: IR_VERSION + 1 })))[0]?.code,
  ).toBe("SC3011");
  expect(expectFailures(parseIrEnvelope(envelopeText(module, { irVersion: 16 })))[0]?.code).toBe(
    "SC3011",
  );
  const olderModule = { ...module, irVersion: 16 } as unknown as IrModule;
  expect(
    expectFailures(parseIrEnvelope(envelopeText(olderModule, { irVersion: IR_VERSION })))[0]?.code,
  ).toBe("SC3010");
});

test("unknown envelope fields, capabilities, and malformed fields are rejected", () => {
  const module = valuesModule([0]);
  const unknownField = expectFailures(
    parseIrEnvelope(envelopeText(module, { beforeModule: `"opaque":1,` })),
  );
  expect(unknownField[0]?.code).toBe("SC3010");
  expect(unknownField[0]?.irPath).toBe("$.opaque");

  const capability = expectFailures(
    parseIrEnvelope(envelopeText(module).replace('"core-static"', '"telepathy"')),
  );
  expect(capability[0]?.code).toBe("SC3011");
  expect(capability[0]?.message).toContain("telepathy");

  for (const runtimeAbi of ['{"min":0}', '{"min":54,"max":53}', '{"min":1.5}', "null"]) {
    const text = envelopeText(module).replace('{"min":54,"max":54}', runtimeAbi);
    expect(expectFailures(parseIrEnvelope(text))[0]?.code, runtimeAbi).toBe("SC3010");
  }

  const producer = expectFailures(
    parseIrEnvelope(envelopeText(module, { beforeModule: `"producer":{"name":1},` })),
  );
  expect(producer[0]?.code).toBe("SC3010");

  const sources = expectFailures(
    parseIrEnvelope(envelopeText(module, { beforeModule: `"sources":[{"text":"x"}],` })),
  );
  expect(sources[0]?.code).toBe("SC3010");
});

test("the parser rejects raw modules, missing or non-object modules, and trailing bytes", () => {
  const module = valuesModule([0]);
  expect(expectFailures(parseIrEnvelope(serializeModule(module, true)))[0]?.code).toBe("SC3010");
  expect(
    expectFailures(
      parseIrEnvelope(envelopeText(module).replace(/"module":\{.*\}$/, '"extensions":{}}')),
    )[0]?.code,
  ).toBe("SC3010");
  expect(
    expectFailures(parseIrEnvelope(envelopeText(module).replace(`"module":{`, `"module":[`)))[0]
      ?.code,
  ).toBe("SC3010");
  expect(expectFailures(parseIrEnvelope(`${envelopeText(module)}x`))[0]?.code).toBe("SC3010");
  expectOk(parseIrEnvelope(`${envelopeText(module)} `));
});

test("duplicate envelope fields and excessive nesting are rejected", () => {
  const module = valuesModule([0]);
  const duplicate = envelopeText(module).replace(
    '"formatVersion":1,',
    '"formatVersion":1,"formatVersion":1,',
  );
  expect(expectFailures(parseIrEnvelope(duplicate))[0]?.code).toBe("SC3010");

  let nested = "null";
  for (let level = 0; level < MAX_JSON_DEPTH + 4; level++) nested = `{"a":${nested}}`;
  const deep = envelopeText(module, { beforeModule: `"extensions":${nested},` });
  const deepFailure = expectFailures(parseIrEnvelope(deep))[0]!;
  expect(deepFailure.code).toBe("SC3010");
  expect(deepFailure.message).toContain(String(MAX_JSON_DEPTH));
});

test("the parser accepts a Uint8Array as well as a string", () => {
  const module = valuesModule([3]);
  const envelope = expectOk(parseIrEnvelope(Buffer.from(envelopeText(module), "utf8")));
  expect(envelope.irVersion).toBe(IR_VERSION);
});

test("escaped field names decode for the module span and duplicate detection", () => {
  const module = valuesModule([0]);
  // A JSON escape spelling of the `module` key is the same field name.
  const escapedModule = `"${String.fromCharCode(92)}u006dodule":`;
  const accepted = envelopeText(module).replace('"module":', escapedModule);
  const envelope = expectOk(parseIrEnvelope(accepted));
  expect(envelope.module.functions[0]!.body.length).toBe(1);

  const duplicate = envelopeText(module).replace('"module":', `${escapedModule}null,"module":`);
  const failures = expectFailures(parseIrEnvelope(duplicate));
  expect(failures[0]?.code).toBe("SC3010");
  expect(failures[0]?.message).toContain("duplicate envelope field");

  const escapedFormat = envelopeText(module).replace(
    '"format":',
    `"${String.fromCharCode(92)}u0066ormat":`,
  );
  expectOk(parseIrEnvelope(escapedFormat));
});

test("unknown fields inside runtimeAbi, producer, and sources entries fail closed", () => {
  const module = valuesModule([0]);
  const abi = expectFailures(
    parseIrEnvelope(
      envelopeText(module).replace('{"min":54,"max":54}', '{"min":54,"max":54,"x":1}'),
    ),
  );
  expect(abi[0]?.code).toBe("SC3010");
  expect(abi[0]?.irPath).toBe("$.runtimeAbi.x");

  const producer = expectFailures(
    parseIrEnvelope(
      envelopeText(module, { beforeModule: `"producer":{"name":"p","version":"1","x":1},` }),
    ),
  );
  expect(producer[0]?.code).toBe("SC3010");
  expect(producer[0]?.irPath).toBe("$.producer.x");

  const sources = expectFailures(
    parseIrEnvelope(envelopeText(module, { beforeModule: `"sources":[{"file":"a","x":1}],` })),
  );
  expect(sources[0]?.code).toBe("SC3010");
  expect(sources[0]?.irPath).toBe("$.sources[0].x");

  const secondSource = expectFailures(
    parseIrEnvelope(
      envelopeText(module, {
        beforeModule: `"sources":[{"file":"a"},{"file":"b","x":1}],`,
      }),
    ),
  );
  expect(secondSource[0]?.irPath).toBe("$.sources[1].x");
});
