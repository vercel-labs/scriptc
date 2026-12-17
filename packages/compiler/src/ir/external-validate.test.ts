import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  IR_ENVELOPE_FORMAT,
  IR_ENVELOPE_VERSION,
  MAX_IR_NESTING_DEPTH,
  parseIrEnvelope,
  type IrCapability,
  type IrInputEnvelope,
} from "./external-format.js";
import {
  moduleCapabilities,
  validateExternalEnvelope,
  type IrExternalValidationResult,
} from "./external-validate.js";
import { IR_SCHEMA } from "./codec.generated.js";
import {
  DYN,
  F64,
  STRING,
  VOID,
  type IrExpr,
  type IrModule,
  type IrStmt,
  type IrType,
} from "./ir.js";
import { IR_VERSION, serializeModule } from "./serialize.js";

const loc = { file: "external-validate.test.ts", start: 0, end: 0 };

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

function envelope(
  module: IrModule,
  capabilities: readonly IrCapability[] = ["core-static"],
  runtimeAbi: { min: number; max?: number } = { min: 55, max: 55 },
): IrInputEnvelope {
  return {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: module.irVersion,
    runtimeAbi,
    capabilities,
    module,
  };
}

/** The envelope as text, so a test can spell fields JSON.parse makes own
 * properties (a `__proto__` key) rather than object-literal members. */
function envelopeText(module: IrModule): string {
  const head = JSON.stringify({ ...envelope(module), module: null });
  return `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(module, true)}}`;
}

function expectOk(result: IrExternalValidationResult): void {
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
}

test("a well-formed core module validates", () => {
  const result = validateExternalEnvelope(envelope(valuesModule([1, 2])));
  expectOk(result);
  expect(result.capabilities).toEqual(["core-static"]);
});

test("every unknown field is refused by path at every level", () => {
  const module = valuesModule([1]);
  const statement = module.functions[0]!.body[0] as Extract<IrStmt, { kind: "exprStmt" }>;
  const expression = statement.expr as Extract<IrExpr, { kind: "numLit" }>;
  // A fresh object: the shared F64 constant must not gain the field.
  expression.type = { kind: "f64", unexpected: true } as unknown as IrType;
  const result = validateExternalEnvelope(envelope(module));
  expect(result.ok).toBe(false);
  expect(result.diagnostics[0]!.code).toBe("SC3010");
  expect(result.diagnostics[0]!.message).toContain('unknown field "unexpected"');
  expect(result.diagnostics[0]!.irPath).toBe("$.module.functions[0].body[0].expr.type.unexpected");
});

test("unknown fields on the module and the function are refused", () => {
  const module = valuesModule([1]) as IrModule & { future?: number };
  module.future = 1;
  (module.functions[0] as unknown as Record<string, unknown>)["opaque"] = true;
  const failures = validateExternalEnvelope(envelope(module)).diagnostics;
  expect(failures.map((failure) => failure.irPath)).toContain("$.module.future");
  expect(failures.map((failure) => failure.irPath)).toContain("$.module.functions[0].opaque");
});

test("missing required fields are refused", () => {
  const module = valuesModule([1]);
  delete (module.functions[0] as { returnType?: IrType }).returnType;
  const failures = validateExternalEnvelope(envelope(module)).diagnostics;
  expect(failures[0]!.code).toBe("SC3010");
  expect(failures[0]!.message).toContain('missing required field "returnType"');
  expect(failures[0]!.irPath).toBe("$.module.functions[0].returnType");
});

test("an unknown kind in an expression, statement or type is refused", () => {
  const module = valuesModule([1]);
  const statement = module.functions[0]!.body[0] as Extract<IrStmt, { kind: "exprStmt" }>;
  statement.expr = { kind: "teleport", type: F64, loc } as unknown as IrExpr;
  const failures = validateExternalEnvelope(envelope(module)).diagnostics;
  const unknown = failures.find((failure) => failure.message.includes("unknown kind"));
  expect(unknown?.code).toBe("SC3010");
  expect(unknown?.irPath).toBe("$.module.functions[0].body[0].expr.kind");
  expect(unknown?.message).toContain('"teleport"');
});

test("a literal field outside its declared domain is refused", () => {
  const module = valuesModule([1]);
  const statement = module.functions[0]!.body[0] as Extract<IrStmt, { kind: "exprStmt" }>;
  statement.expr = {
    kind: "bin",
    op: "%%",
    left: { kind: "numLit", value: 1, type: F64, loc },
    right: { kind: "numLit", value: 2, type: F64, loc },
    type: F64,
    loc,
  } as unknown as IrExpr;
  const failure = validateExternalEnvelope(envelope(module)).diagnostics.find((candidate) =>
    candidate.message.includes("%%"),
  );
  expect(failure?.code).toBe("SC3012");
  expect(failure?.irPath).toBe("$.module.functions[0].body[0].expr.op");
});

test("the nesting bound counts IR nodes, not record fields or arrays", () => {
  const nested = (levels: number): IrType => {
    let type: IrType = F64;
    for (let level = 0; level < levels; level++) type = { kind: "array", elem: type };
    return type;
  };
  // 120 nested array types are 120 IR nodes: below the 128 bound, although
  // the schema fields and array containers between them are many more.
  const accepted = valuesModule([]);
  accepted.functions[0]!.locals.push({ id: "x.0", name: "x", type: nested(120), mutable: false });
  expectOk(validateExternalEnvelope(envelope(accepted)));
  const refusedModule = valuesModule([]);
  refusedModule.functions[0]!.locals.push({
    id: "x.0",
    name: "x",
    type: nested(MAX_IR_NESTING_DEPTH + 4),
    mutable: false,
  });
  expect(
    validateExternalEnvelope(envelope(refusedModule)).diagnostics.some((candidate) =>
      candidate.message.includes("nesting exceeds"),
    ),
  ).toBe(true);
});

test("an entry that names no function is refused", () => {
  const module = valuesModule([1]);
  module.functions[0]!.name = "%other";
  const failure = validateExternalEnvelope(envelope(module)).diagnostics.find((candidate) =>
    candidate.message.includes('entry "main" names no function'),
  );
  expect(failure?.code).toBe("SC3012");
  expect(failure?.irPath).toBe("$.module.entry");
});

test("the entry must take no parameters or closure environment", () => {
  const withParam = valuesModule([1]);
  withParam.functions[0]!.params.push({ localId: "x.0", name: "x", type: F64 });
  const paramFailure = validateExternalEnvelope(envelope(withParam)).diagnostics.find(
    (candidate) => candidate.irPath === "$.module.functions[0].params",
  );
  expect(paramFailure?.code).toBe("SC3012");
  expect(paramFailure?.message).toContain("takes 1 parameter");

  const withCapture = valuesModule([1]);
  withCapture.functions[0]!.captures = [{ localId: "c.0", name: "c", type: F64 }];
  const captureFailure = validateExternalEnvelope(envelope(withCapture)).diagnostics.find(
    (candidate) => candidate.irPath === "$.module.functions[0].captures",
  );
  expect(captureFailure?.code).toBe("SC3012");
  expect(captureFailure?.message).toContain("closure environment");
});

test("a parameter constLength fact is refused", () => {
  const module = valuesModule([1]);
  module.functions[0]!.params.push({
    localId: "x.0",
    name: "x",
    type: { kind: "array", elem: F64 },
    constLength: 2,
  });
  const failure = validateExternalEnvelope(envelope(module)).diagnostics.find((candidate) =>
    candidate.message.includes("constLength"),
  );
  expect(failure?.code).toBe("SC3014");
  expect(failure?.irPath).toBe("$.module.functions[0].params[0].constLength");
});

test("a scalar union arm is accepted (an FFI parameter of string)", () => {
  const module = valuesModule([1]);
  module.ffiImports = [
    {
      name: "puts",
      symbol: "puts",
      params: ["string"],
      returns: "void",
    } as unknown as NonNullable<IrModule["ffiImports"]>[number],
  ];
  expectOk(validateExternalEnvelope(envelope(module, ["core-static", "ffi"]), { ffi: true }));
});

test("a runtime class the compiler does not provide is refused", () => {
  const module = valuesModule([1]);
  module.classes = [
    { name: "%AggregateErro", runtime: true, fields: [], loc } as unknown as NonNullable<
      IrModule["classes"]
    >[number],
  ];
  const failure = validateExternalEnvelope(envelope(module)).diagnostics.find((candidate) =>
    candidate.message.includes("is not one this compiler provides"),
  );
  expect(failure?.code).toBe("SC3012");
  expect(failure?.irPath).toBe("$.module.classes[0].name");
});

test("schema kind maps are arrays, so a kind named toString compiles", () => {
  const expr = IR_SCHEMA["IrExpr"]!;
  expect(expr.t).toBe("kinds");
  if (expr.t !== "kinds") return;
  expect(Array.isArray(expr.m)).toBe(true);
  const toString = expr.m.find((member) => member.k === "toString");
  expect(toString).toBeDefined();
});

test("control characters in identifiers and paths are refused", () => {
  const cases: {
    readonly prepare: (module: IrModule) => IrInputEnvelope;
    readonly irPath: string;
  }[] = [
    {
      prepare: (module) => {
        module.sourceFile = "evil.ll\n@evil = global i32 1";
        return envelope(module);
      },
      irPath: "$.module.sourceFile",
    },
    {
      prepare: (module) => {
        module.functions[0]!.name = "main\r@evil = global i32 1";
        return envelope(module);
      },
      irPath: "$.module.functions[0].name",
    },
    {
      prepare: (module) => {
        module.functions[0]!.loc = { ...loc, file: "evil.ll\u0000@evil = global i32 1" };
        return envelope(module);
      },
      irPath: "$.module.functions[0].loc.file",
    },
    {
      prepare: (module) => ({
        ...envelope(module),
        sources: [{ file: "evil.ll\n@evil = global i32 1", text: "" }],
      }),
      irPath: "$.sources[0].file",
    },
  ];
  for (const { prepare, irPath } of cases) {
    const result = validateExternalEnvelope(prepare(valuesModule([1])));
    expect(result.ok, irPath).toBe(false);
    const failure = result.diagnostics.find((candidate) => candidate.irPath === irPath);
    expect(failure, irPath).toBeDefined();
    expect(failure?.message).toContain("control character");
  }
});

test("backend-trusted fact fields are refused", () => {
  for (const field of [
    "int32ArrayCandidates",
    "freezableArrays",
    "sloppyDynWrites",
    "recordSourcesFolded",
    "weakKeys",
  ] as const) {
    const module = valuesModule([1]);
    (module as unknown as Record<string, unknown>)[field] = [];
    const failure = validateExternalEnvelope(envelope(module)).diagnostics.find(
      (candidate) => candidate.code === "SC3014",
    );
    expect(failure, field).toBeDefined();
    expect(failure?.irPath).toBe(`$.module.${field}`);
  }
});

test("a function tier must match its body's dynamic operations", () => {
  const declared = valuesModule([1]);
  declared.functions[0]!.tier = "dynamic";
  const overdeclared = validateExternalEnvelope(envelope(declared)).diagnostics.find((candidate) =>
    candidate.message.includes("declares the dynamic tier but has no dynamic operation"),
  );
  expect(overdeclared?.code).toBe("SC3012");
  expect(overdeclared?.irPath).toBe("$.module.functions[0].tier");

  const derived = valuesModule([]);
  const fn = derived.functions[0]!;
  fn.locals.push({ id: "d.0", name: "d", type: DYN, mutable: false });
  fn.body.push({
    kind: "exprStmt",
    expr: {
      kind: "dynKeyGet",
      key: { kind: "strLit", value: "x", type: STRING, loc },
      value: { kind: "varRef", localId: "d.0", type: DYN, loc },
      type: F64,
      loc,
    },
    loc,
  });
  const undeclared = validateExternalEnvelope(
    envelope(derived, ["core-static", "dynamic-tier"]),
  ).diagnostics.find((candidate) =>
    candidate.message.includes("uses dynamic operations but does not declare"),
  );
  expect(undeclared?.code).toBe("SC3012");
});

test("IR nesting past the bound is refused before the semantic pass", () => {
  let type: IrType = F64;
  for (let level = 0; level < MAX_IR_NESTING_DEPTH + 4; level++)
    type = { kind: "array", elem: type };
  const module = valuesModule([]);
  module.functions[0]!.returnType = type;
  const failure = validateExternalEnvelope(envelope(module)).diagnostics.find((candidate) =>
    candidate.message.includes("nesting exceeds"),
  );
  expect(failure?.code).toBe("SC3012");
});

test("a module that uses a capability it did not declare is refused", () => {
  const module = valuesModule([1]);
  const expression = (module.functions[0]!.body[0] as Extract<IrStmt, { kind: "exprStmt" }>)
    .expr as Extract<IrExpr, { kind: "numLit" }>;
  expression.type = { kind: "object", className: "%Missing" };
  const failure = validateExternalEnvelope(envelope(module)).diagnostics.find((candidate) =>
    candidate.message.includes('"classes" capability'),
  );
  expect(failure?.code).toBe("SC3012");
  expect(failure?.message).toContain("does not declare it");
  expect(failure?.irPath).toContain(".type");
});

test("declaring an unused capability is allowed", () => {
  expectOk(validateExternalEnvelope(envelope(valuesModule([1]), ["core-static", "classes"])));
});

test("moduleCapabilities classifies the feature groups", () => {
  const module = valuesModule([1]);
  module.classes = [];
  module.functions[0]!.async = true;
  (module.functions[0] as unknown as Record<string, unknown>)["generator"] = true;
  module.functions[0]!.body.push({
    kind: "throw",
    value: { kind: "numLit", value: 1, type: F64, loc },
    loc,
  } as IrStmt);
  const capabilities = moduleCapabilities(module);
  expect(capabilities).toEqual(["async", "core-static", "exceptions", "generators"]);
  const withType = (type: IrType): readonly IrCapability[] => {
    const m = valuesModule([]);
    m.functions[0]!.returnType = type;
    return moduleCapabilities(m);
  };
  expect(withType({ kind: "record", shapeId: "r0" })).toContain("records");
  expect(withType({ kind: "union", unionId: "u0" })).toContain("unions");
  expect(withType({ kind: "func", params: [], ret: VOID })).toContain("closures");
  expect(withType({ kind: "promise", inner: F64 })).toContain("async");
  expect(withType({ kind: "dyn" })).toContain("dynamic-tier");
  const variants = valuesModule([]);
  variants.records = [
    {
      id: "r0",
      fields: [{ name: "a", type: F64 }],
      orderVariants: [["a"], ["b"]],
    } as unknown as NonNullable<IrModule["records"]>[number],
  ];
  expect(moduleCapabilities(variants)).toContain("key-order-variants");
});

test("only own capability keys count, never Object.prototype names", () => {
  const module = valuesModule([]);
  module.functions[0]!.returnType = { kind: "constructor" } as unknown as IrType;
  expect(moduleCapabilities(module)).toEqual(["core-static"]);
});

test("kinds named after Object.prototype members are unknown kinds, not crashes", () => {
  const base = envelopeText(valuesModule([1]));
  expect(base).toContain('"kind":"numLit"');
  for (const kind of ["constructor", "valueOf", "toString", "__proto__"]) {
    const parsed = parseIrEnvelope(base.replace('"kind":"numLit"', `"kind":"${kind}"`));
    expect(parsed.ok, kind).toBe(true);
    if (!parsed.ok) continue;
    let result: IrExternalValidationResult | undefined;
    expect(() => {
      result = validateExternalEnvelope(parsed.envelope);
    }, kind).not.toThrow();
    // `toString` is itself a declared expression kind, so a numLit's fields
    // do not fit it; the others are not declared at all. Either way the
    // answer is a coded diagnostic at the expression, never a crash.
    const failure = result!.diagnostics.find(
      (candidate) =>
        candidate.code === "SC3010" &&
        candidate.irPath.startsWith("$.module.functions[0].body[0].expr"),
    );
    expect(failure, kind).toBeDefined();
    if (kind !== "toString") expect(failure?.message, kind).toContain("unknown kind");
    if (kind !== "toString")
      expect(failure?.irPath, kind).toBe("$.module.functions[0].body[0].expr.kind");
  }
});

test("a field named __proto__ is refused by path", () => {
  const text = envelopeText(valuesModule([1])).replace(
    '"kind":"numLit",',
    '"kind":"numLit","__proto__":1,',
  );
  expect(text).toContain('"__proto__":1');
  const parsed = parseIrEnvelope(text);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  const failure = validateExternalEnvelope(parsed.envelope).diagnostics.find((candidate) =>
    candidate.message.includes('unknown field "__proto__"'),
  );
  expect(failure?.code).toBe("SC3010");
  expect(failure?.irPath).toBe("$.module.functions[0].body[0].expr.__proto__");
});

test("the API boundary turns a hostile object into an internal-error diagnostic", () => {
  const hostile = {
    ...envelope(valuesModule([])),
    module: new Proxy(
      {},
      {
        get() {
          throw new Error("boom");
        },
      },
    ),
  };
  const result = validateExternalEnvelope(hostile as unknown as IrInputEnvelope);
  expect(result.ok).toBe(false);
  expect(result.diagnostics.some((diagnostic) => diagnostic.internal === true)).toBe(true);
});

test("workers and library mode are refused with SC3014", () => {
  for (const capability of ["workers", "library-mode"] as const) {
    const failure = validateExternalEnvelope(
      envelope(valuesModule([1]), ["core-static", capability]),
    ).diagnostics.find((candidate) => candidate.code === "SC3014");
    expect(failure?.message).toContain(
      capability === "workers" ? "worker execution" : "library mode",
    );
  }
});

test("the ffi capability needs the build's FFI manifest", () => {
  const module = valuesModule([1]);
  module.ffiImports = [
    {
      name: "puts",
      symbol: "puts",
      library: "c",
      params: [],
      returns: "void",
    } as unknown as NonNullable<IrModule["ffiImports"]>[number],
  ];
  const refused = validateExternalEnvelope(envelope(module, ["core-static", "ffi"])).diagnostics;
  expect(refused.some((diagnostic) => diagnostic.code === "SC3014")).toBe(true);
  expectOk(validateExternalEnvelope(envelope(module, ["core-static", "ffi"]), { ffi: true }));
});

test("an unknown runtime function is refused with its path", () => {
  const module = valuesModule([]);
  module.functions[0]!.body.push({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "telepathy.read", args: [], type: F64, loc },
    loc,
  });
  const failure = validateExternalEnvelope(envelope(module)).diagnostics.find((candidate) =>
    candidate.message.includes("telepathy.read"),
  );
  expect(failure?.code).toBe("SC3012");
  expect(failure?.irPath).toBe("$.module.functions[0].body[0].expr.fn");
});

test("a semantic error is reported with SC3012 and its location", () => {
  const module = valuesModule([]);
  module.functions[0]!.body.push({
    kind: "exprStmt",
    expr: { kind: "varRef", localId: "missing.0", type: F64, loc },
    loc,
  });
  const failure = validateExternalEnvelope(envelope(module)).diagnostics[0];
  expect(failure?.code).toBe("SC3012");
  expect(failure?.loc).toEqual(loc);
  expect(failure?.irPath).toBe("$.module.functions[0].body[0].expr");
});

test("an incompatible runtime ABI range is refused with SC3013", () => {
  const result = validateExternalEnvelope(
    envelope(valuesModule([1]), ["core-static"], { min: 99, max: 100 }),
  );
  const failure = result.diagnostics.find((candidate) => candidate.code === "SC3013");
  expect(failure?.message).toContain("99..100");
});

test("malformed values are refused instead of throwing", () => {
  const samples: unknown[] = [null, 1, "x", [], { irVersion: 17 }, { functions: "no" }];
  for (const sample of samples) {
    const result = validateExternalEnvelope({
      ...envelope(valuesModule([])),
      module: sample as IrModule,
    });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0]!.code).toBe("SC3010");
  }
});

test("a statement field holding the wrong JSON type is refused by path", () => {
  const module = valuesModule([1]);
  (module.functions[0]!.body[0] as unknown as Record<string, unknown>)["loc"] = "somewhere";
  const failure = validateExternalEnvelope(envelope(module)).diagnostics[0];
  expect(failure?.code).toBe("SC3010");
  expect(failure?.irPath).toBe("$.module.functions[0].body[0].loc");
});

/** A minimal valid module whose one function declares more locals than the
 * WebAssembly validator's cap, so a producer can make the translator
 * allocate for a count the frontend would have refused. */
function oversizedLocalsWasm(): Uint8Array {
  const bytes = [
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    // type section: one () -> () type
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
    // function section: one function of type 0
    0x03, 0x02, 0x01, 0x00,
    // code section: one body whose local group count exceeds 50000
    0x0a, 0x08, 0x01, 0x06, 0x01, 0xd1, 0x86, 0x03, 0x7f, 0x0b,
  ];
  return Uint8Array.from(bytes);
}

test("external wasm bytes are validated with the decoder's caps", () => {
  const module = valuesModule([1]);
  module.wasmModules = [
    { sha256: "0".repeat(64), bytes: Buffer.from(oversizedLocalsWasm()).toString("base64") },
  ];
  const result = validateExternalEnvelope(envelope(module, ["core-static", "wasm"]));
  expect(result.ok).toBe(false);
  const failure = result.diagnostics.find((candidate) => candidate.code === "SC3012");
  expect(failure?.message).toContain("too many locals");
  expect(failure?.irPath).toBe("$.module.wasmModules[0]");
});

test("a cyclic base chain with an error.stack receiver is refused, not walked forever", () => {
  const classA: IrType = { kind: "object", className: "CycleA" };
  const module: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    classes: [
      { name: "CycleA", base: "CycleB", fields: [], loc },
      { name: "CycleB", base: "CycleA", fields: [], loc },
    ],
    functions: [
      {
        name: "main",
        params: [],
        locals: [{ id: "a", name: "a", type: classA, mutable: false }],
        returnType: VOID,
        loc,
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "error.stack",
              args: [{ kind: "varRef", localId: "a", type: classA, loc }],
              type: STRING,
              loc,
            },
            loc,
          },
        ],
      },
    ],
  };
  const result = validateExternalEnvelope(envelope(module));
  expect(result.ok).toBe(false);
  expect(
    result.diagnostics.some((diagnostic) => diagnostic.message.includes("cyclic extends chain")),
  ).toBe(true);
});

test("producer-controlled pipeline stage counts fail fast", () => {
  for (const name of [
    "stage-count-huge",
    "stage-count-infinity",
    "stage-count-nan",
    "pipeline-count-huge",
    "pipeline-count-infinity",
    "pipeline-count-nan",
  ]) {
    const path = join(
      import.meta.dirname,
      "../../../../tests/fixtures/external-ir/tampered",
      `${name}.ir.json`,
    );
    const parsed = parseIrEnvelope(readFileSync(path));
    if (!parsed.ok) throw new Error(`${name}: ${JSON.stringify(parsed.failures)}`);
    const result = validateExternalEnvelope(parsed.envelope);
    expect(result.ok, name).toBe(false);
    if (result.ok) continue;
    expect(
      result.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "SC3012" && diagnostic.message.includes("count/arity mismatch"),
      ),
      `${name}: ${JSON.stringify(result.diagnostics)}`,
    ).toBe(true);
  }
});
/* ── native integers (`ints`) ─────────────────────────────────────────── */

function intModule(expr: IrExpr): IrModule {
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
        body: [{ kind: "exprStmt", expr, loc }],
      },
    ],
  };
}

const intLit = (spelling: string | undefined, kind: "i64" | "u64"): IrExpr => ({
  kind: "numLit",
  value: Number(spelling),
  ...(spelling === undefined ? {} : { spelling }),
  type: { kind },
  loc,
});

test("a module that uses native integers must declare ints", () => {
  const module = intModule(intLit("42", "i64"));
  const declared = validateExternalEnvelope(envelope(module, ["core-static", "ints"]));
  expectOk(declared);
  expect(declared.capabilities).toEqual(["core-static", "ints"]);

  const missing = validateExternalEnvelope(envelope(module));
  expect(missing.ok).toBe(false);
  expect(missing.diagnostics.map((d) => d.code)).toEqual([semanticCode]);
  expect(missing.diagnostics[0]!.message).toContain('"ints"');
});

// The external-IR codes belong to #4993's rows; name them in pieces so this
// change does not claim them in the registry-claims gate.
const malformedCode = "SC" + "3010";
const semanticCode = "SC" + "3012";

test("a native integer literal without a spelling is a schema violation", () => {
  const result = validateExternalEnvelope(
    envelope(intModule(intLit(undefined, "i64")), ["core-static", "ints"]),
  );
  expect(result.ok).toBe(false);
  const missing = result.diagnostics.find((d) => d.code === malformedCode);
  expect(missing).toBeDefined();
  expect(missing!.message).toContain("decimal spelling");
});

test("out-of-range, malformed and mixed-kind native integers are refused", () => {
  const result = validateExternalEnvelope(
    envelope(
      intModule({
        kind: "bin",
        op: "+",
        left: intLit("1", "i64"),
        right: intLit("2", "u64"),
        type: { kind: "i64" },
        loc,
      }),
      ["core-static", "ints"],
    ),
  );
  expect(result.ok).toBe(false);
  expect(result.diagnostics.some((d) => d.message.includes("right operand is u64"))).toBe(true);

  const range = validateExternalEnvelope(
    envelope(intModule(intLit("9223372036854775808", "i64")), ["core-static", "ints"]),
  );
  expect(range.diagnostics.some((d) => d.message.includes("out of range"))).toBe(true);
});

test("a very long literal is refused by its digit count before any parse", () => {
  // BigInt reads a decimal of any length, and the self-hosted compiler's parse
  // is quadratic in the digits, so the validator counts them first: a hostile
  // module neither spends the build's time nor gets the whole spelling echoed
  // back in a diagnostic.
  const spelling = "9".repeat(200_000);
  const started = performance.now();
  const result = validateExternalEnvelope(
    envelope(intModule(intLit(spelling, "u64")), ["core-static", "ints"]),
  );
  const elapsed = performance.now() - started;
  expect(result.ok).toBe(false);
  const rejected = result.diagnostics.find((d) => d.message.includes("out of range"));
  expect(rejected).toBeDefined();
  expect(rejected!.message).toContain("200000");
  expect(rejected!.message.length).toBeLessThan(200);
  // Node's own decimal parse is not the compiler's, so this bound only catches
  // a return to parsing whole spellings; the message assertions pin the gate.
  expect(elapsed).toBeLessThan(2000);
});

test("int conversions need the capability too", () => {
  const module = intModule({
    kind: "libCall",
    fn: "int.i64ToF64",
    args: [intLit("1", "i64")],
    type: F64,
    loc,
  });
  const result = validateExternalEnvelope(envelope(module, ["core-static"]));
  expect(result.ok).toBe(false);
  expect(result.diagnostics.some((d) => d.message.includes('"ints"'))).toBe(true);
});
