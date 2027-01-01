import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildFromIr } from "../../experimental/ir.js";
import {
  IR_ENVELOPE_FORMAT,
  IR_ENVELOPE_VERSION,
  type IrCapability,
  type IrInputEnvelope,
} from "../src/ir/external-format.js";
import {
  BOOL,
  F64,
  NULL_T,
  STRING,
  VOID,
  type IrExpr,
  type IrModule,
  type IrStmt,
  type IrType,
} from "../src/ir/ir.js";
import { IR_VERSION, serializeModule } from "../src/ir/serialize.js";

const loc = { file: "checked-facts.ir.json", start: 0, end: 1 };
const arrF64: IrType = { kind: "array", elem: F64 };
const boxT: IrType = { kind: "object", className: "Box" };
const optBoxT: IrType = { kind: "union", unionId: "OptBox" };

const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
const f64 = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
const wrapBox = (v: IrExpr): IrExpr => ({
  kind: "unionWrap",
  unionId: "OptBox",
  tag: 0,
  value: v,
  type: optBoxT,
  loc,
});
const nullBox = (): IrExpr => ({
  kind: "unionWrap",
  unionId: "OptBox",
  tag: 1,
  value: { kind: "unitLit", unit: "null", type: NULL_T, loc },
  type: optBoxT,
  loc,
});

function makeModule(opts: {
  checked: boolean;
  badOob?: boolean;
  badHole?: boolean;
  badUnion?: boolean;
}): IrModule {
  const { checked, badOob = false, badHole = false, badUnion = false } = opts;

  const readAtBody: IrStmt[] = [
    {
      kind: "return",
      value: {
        kind: "arrayGet",
        arr: ref("xs", arrF64),
        index: ref("i", F64),
        type: F64,
        ...(checked ? { inBounds: true as const } : {}),
        loc,
      },
      loc,
    },
  ];

  const writeAtBody: IrStmt[] = [
    {
      kind: "arraySet",
      arr: ref("xs", arrF64),
      index: ref("i", F64),
      value: ref("v", F64),
      ...(checked ? { inBounds: true as const } : {}),
      loc,
    },
  ];

  const unwrapValueBody: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "b",
      init: {
        kind: "unionNarrow",
        unionId: "OptBox",
        tag: 0,
        value: ref("opt", optBoxT),
        type: boxT,
        ...(checked ? { uncheckedTag: true as const } : {}),
        loc,
      },
      loc,
    },
    {
      kind: "return",
      value: {
        kind: "fieldGet",
        obj: ref("b", boxT),
        className: "Box",
        field: "v",
        type: F64,
        loc,
      },
      loc,
    },
  ];

  const mainBody: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "xs",
      init: { kind: "arrayLit", elems: [f64(10), f64(20), f64(30), f64(40)], type: arrF64, loc },
      loc,
    },
    {
      kind: "exprStmt",
      expr: {
        kind: "call",
        callee: "writeAt",
        args: [ref("xs", arrF64), f64(2), f64(35)],
        type: VOID,
        loc,
      },
      loc,
    },
  ];

  if (badHole) {
    // Write beyond length to create a hole at index 5, then assert inBounds at index 5.
    mainBody.push(
      {
        kind: "arraySet",
        arr: ref("xs", arrF64),
        index: f64(6),
        value: f64(99),
        loc,
      },
      {
        kind: "varDecl",
        localId: "r1",
        init: {
          kind: "call",
          callee: "readAt",
          args: [ref("xs", arrF64), f64(5)],
          type: F64,
          loc,
        },
        loc,
      },
    );
  } else {
    mainBody.push({
      kind: "varDecl",
      localId: "r1",
      init: {
        kind: "call",
        callee: "readAt",
        args: [ref("xs", arrF64), f64(badOob ? 10 : 2)],
        type: F64,
        loc,
      },
      loc,
    });
  }

  mainBody.push(
    {
      kind: "varDecl",
      localId: "opt",
      init: badUnion
        ? nullBox()
        : wrapBox({ kind: "new", className: "Box", args: [f64(7)], type: boxT, loc }),
      loc,
    },
    {
      kind: "varDecl",
      localId: "r2",
      init: {
        kind: "call",
        callee: "unwrapValue",
        args: [ref("opt", optBoxT)],
        type: F64,
        loc,
      },
      loc,
    },
    {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "process.stdoutWrite",
        args: [
          {
            kind: "strConcat",
            left: {
              kind: "toString",
              operand: ref("r1", F64),
              type: STRING,
              loc,
            },
            right: {
              kind: "strConcat",
              left: { kind: "strLit", value: ",", type: STRING, loc },
              right: {
                kind: "strConcat",
                left: {
                  kind: "toString",
                  operand: ref("r2", F64),
                  type: STRING,
                  loc,
                },
                right: { kind: "strLit", value: "\n", type: STRING, loc },
                type: STRING,
                loc,
              },
              type: STRING,
              loc,
            },
            type: STRING,
            loc,
          },
        ],
        type: BOOL,
        loc,
      },
      loc,
    },
  );

  return {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    classes: [
      {
        name: "Box",
        fields: [{ name: "v", type: F64 }],
        loc,
      },
    ],
    unions: [{ id: "OptBox", arms: [boxT, NULL_T] }],
    functions: [
      {
        name: "%Box.constructor",
        params: [
          { localId: "this", name: "this", type: boxT },
          { localId: "v", name: "v", type: F64 },
        ],
        returnType: VOID,
        locals: [
          { id: "this", name: "this", type: boxT, mutable: false },
          { id: "v", name: "v", type: F64, mutable: false },
        ],
        body: [
          {
            kind: "fieldSet",
            obj: ref("this", boxT),
            className: "Box",
            field: "v",
            value: ref("v", F64),
            loc,
          },
        ],
        loc,
      },
      {
        name: "readAt",
        params: [
          { localId: "xs", name: "xs", type: arrF64 },
          { localId: "i", name: "i", type: F64 },
        ],
        returnType: F64,
        locals: [
          { id: "xs", name: "xs", type: arrF64, mutable: false },
          { id: "i", name: "i", type: F64, mutable: false },
        ],
        body: readAtBody,
        loc,
      },
      {
        name: "writeAt",
        params: [
          { localId: "xs", name: "xs", type: arrF64 },
          { localId: "i", name: "i", type: F64 },
          { localId: "v", name: "v", type: F64 },
        ],
        returnType: VOID,
        locals: [
          { id: "xs", name: "xs", type: arrF64, mutable: false },
          { id: "i", name: "i", type: F64, mutable: false },
          { id: "v", name: "v", type: F64, mutable: false },
        ],
        body: writeAtBody,
        loc,
      },
      {
        name: "unwrapValue",
        params: [{ localId: "opt", name: "opt", type: optBoxT }],
        returnType: F64,
        locals: [
          { id: "opt", name: "opt", type: optBoxT, mutable: false },
          { id: "b", name: "b", type: boxT, mutable: false },
        ],
        body: unwrapValueBody,
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [
          { id: "xs", name: "xs", type: arrF64, mutable: false },
          { id: "r1", name: "r1", type: F64, mutable: false },
          { id: "opt", name: "opt", type: optBoxT, mutable: false },
          { id: "r2", name: "r2", type: F64, mutable: false },
        ],
        body: mainBody,
        loc,
      },
    ],
  };
}

function envelopeOf(mod: IrModule, capabilities: readonly IrCapability[]): string {
  const env: IrInputEnvelope = {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: mod.irVersion,
    runtimeAbi: { min: 55, max: 55 },
    capabilities: [...capabilities],
    sources: [{ file: loc.file }],
    module: mod,
  };
  const head = JSON.stringify({ ...env, module: null });
  return `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;
}

test("checked-facts elides runtime checks in release builds and verifies them under verifyCheckedFacts / sanitize", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-checked-facts-"));
  try {
    const valid = makeModule({ checked: true });
    const env = envelopeOf(valid, ["core-static", "classes", "unions", "checked-facts"]);

    // 1. Release build: runtime checks are dropped.
    const relPath = join(dir, "valid-rel");
    const rel = await buildFromIr(env, {
      outPath: relPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe("35,7\n");

    const relLlvm = readFileSync(rel.llvmPath!, "utf8");
    const readFn = /^define .*@sc_bf_readAt(?:\.i32)?\([^]*?^}/gm;
    const relReadBodies = [...relLlvm.matchAll(readFn)].map((m) => m[0]).join("\n");
    expect(relReadBodies).not.toBe("");
    expect(relReadBodies).toContain("br i1 true, label %arr.get.value");
    expect(relReadBodies).not.toContain("@scr_trap");

    const unwrapRe = /^define .*@sc_bf_unwrapValue(?:\.i32)?\([^]*?^}/gm;
    const relUnwrapBodies = [...relLlvm.matchAll(unwrapRe)].map((m) => m[0]).join("\n");
    expect(relUnwrapBodies).not.toBe("");
    expect(relUnwrapBodies).not.toContain("@scr_trap");

    // 2. Debug verify mode on valid facts: checks are emitted and pass cleanly.
    const verPath = join(dir, "valid-verify");
    const ver = await buildFromIr(env, {
      outPath: verPath,
      outDir: dir,
      optimization: "release",
      verifyCheckedFacts: true,
      keepLlvm: true,
    });
    if (!ver.ok) throw new Error(JSON.stringify(ver.diagnostics, null, 2));
    expect(execFileSync(verPath, { encoding: "utf8" })).toBe("35,7\n");

    const verLlvm = readFileSync(ver.llvmPath!, "utf8");
    const verReadBodies = [...verLlvm.matchAll(/^define .*@sc_bf_readAt(?:\.i32)?\([^]*?^}/gm)]
      .map((m) => m[0])
      .join("\n");
    const verUnwrapBodies = [
      ...verLlvm.matchAll(/^define .*@sc_bf_unwrapValue(?:\.i32)?\([^]*?^}/gm),
    ]
      .map((m) => m[0])
      .join("\n");
    expect(verReadBodies).toContain("@scr_trap");
    expect(verUnwrapBodies).toContain("@scr_trap");

    // 3. Sanitized build automatically enables fact verification and passes on valid facts.
    const sanPath = join(dir, "valid-san");
    const san = await buildFromIr(env, {
      outPath: sanPath,
      outDir: dir,
      sanitize: true,
    });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe("35,7\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("debug verify mode and sanitize trap immediately on false inBounds and uncheckedTag facts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-checked-facts-bad-"));
  try {
    const cases = [
      {
        name: "oob",
        mod: makeModule({ checked: true, badOob: true }),
        want: "checked-fact violation: array index is outside the dense hole-free prefix",
      },
      {
        name: "hole",
        mod: makeModule({ checked: true, badHole: true }),
        want: "checked-fact violation: array index is outside the dense hole-free prefix",
      },
      {
        name: "union",
        mod: makeModule({ checked: true, badUnion: true }),
        want: "checked-fact violation: narrowed union does not match the asserted tag",
      },
    ];

    for (const c of cases) {
      const env = envelopeOf(c.mod, ["core-static", "classes", "unions", "checked-facts"]);

      // Both explicit verifyCheckedFacts AND sanitize trap cleanly before any UB.
      for (const mode of ["verify", "sanitize"] as const) {
        const bin = join(dir, `bad-${c.name}-${mode}`);
        const built = await buildFromIr(env, {
          outPath: bin,
          outDir: dir,
          ...(mode === "sanitize" ? { sanitize: true } : { verifyCheckedFacts: true }),
        });
        if (!built.ok) throw new Error(JSON.stringify(built.diagnostics, null, 2));
        const run = spawnSync(bin, { encoding: "utf8" });
        expect(run.status).not.toBe(0);
        expect(run.stderr).toContain(c.want);
        expect(run.stderr).not.toContain("AddressSanitizer");
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verifyCheckedFacts does not reuse a cached unverified release executable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-checked-facts-cache-"));
  try {
    const env = envelopeOf(makeModule({ checked: true, badUnion: true }), [
      "core-static",
      "classes",
      "unions",
      "checked-facts",
    ]);
    const sameOut = join(dir, "same-bin");
    // 1. Build without verifyCheckedFacts first (populates the executable cache).
    const unverified = await buildFromIr(env, {
      outPath: sameOut,
      outDir: dir,
      optimization: "release",
    });
    if (!unverified.ok) throw new Error(JSON.stringify(unverified.diagnostics, null, 2));

    // 2. Build the exact same envelope to the exact same output path WITH verifyCheckedFacts: true.
    const verified = await buildFromIr(env, {
      outPath: sameOut,
      outDir: dir,
      optimization: "release",
      verifyCheckedFacts: true,
    });
    if (!verified.ok) throw new Error(JSON.stringify(verified.diagnostics, null, 2));
    const run = spawnSync(sameOut, { encoding: "utf8" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain(
      "checked-fact violation: narrowed union does not match the asserted tag",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checked-facts annotations require the checked-facts capability", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-checked-facts-cap-"));
  try {
    const mod = makeModule({ checked: true });
    const res = await buildFromIr(envelopeOf(mod, ["core-static", "classes", "unions"]), {
      outPath: join(dir, "no-cap"),
      outDir: dir,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.diagnostics.some((d) => d.message.includes("checked-facts"))).toBe(true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
