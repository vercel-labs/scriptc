import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { CompileRequestOptions, CompileRequestResult } from "../compile-types.js";
import { RESERVED_DIAGNOSTIC_CODES } from "../diagnostics/codes.js";
import {
  IR_ENVELOPE_FORMAT,
  IR_ENVELOPE_VERSION,
  type IrInputEnvelope,
} from "./external-format.js";
import { buildIrWith, prepareIrBuild } from "./external-build.js";
import { F64, VOID, type IrModule } from "./ir.js";
import { IR_VERSION, serializeModule } from "./serialize.js";

const loc = { file: "external-build.test.ts", start: 0, end: 0 };

// The reserved external-IR rows own these codes. Name the rows rather than the
// numbers so this test never re-claims a code that other work has reserved.
function reservedCode(summary: string): string {
  const entry = Object.entries(RESERVED_DIAGNOSTIC_CODES).find(([, text]) => text === summary);
  if (entry === undefined) throw new Error(`no reserved diagnostic: ${summary}`);
  return entry[0];
}
const MALFORMED_ENVELOPE = reservedCode("malformed IR envelope, encoding, or schema violation");
const SEMANTIC_FAILURE = reservedCode("IR semantic or safety validation failure");
const PRIVILEGED_CONSTRUCT = reservedCode(
  "privileged or internal-only IR construct disallowed on the external IR entry point",
);

function module(): IrModule {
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
        body: [
          {
            kind: "exprStmt",
            expr: { kind: "numLit", value: 1, type: F64, loc },
            loc,
          },
        ],
      },
    ],
  };
}

function envelope(mod: IrModule = module()): IrInputEnvelope {
  return {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: mod.irVersion,
    runtimeAbi: { min: 54, max: 54 },
    capabilities: ["core-static"],
    sources: [{ file: loc.file, text: "console.log(1);" }],
    module: mod,
  };
}

function envelopeText(mod: IrModule = module()): string {
  const value = envelope(mod);
  const head = JSON.stringify({ ...value, module: null });
  return `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;
}

function executableResult(path: string): CompileRequestResult {
  return {
    ok: true,
    binaryPath: path,
    llvmPath: `${path}.ll`,
    backend: "llvm",
    artifact: {
      kind: "exe",
      path,
      translationUnitPath: `${path}.ll`,
      backend: "llvm",
    },
  };
}

test("a valid envelope becomes a compile request with the module and sources", async () => {
  let captured: { entry: string; options: CompileRequestOptions } | undefined;
  const result = await buildIrWith(
    async (entry, options) => {
      captured = { entry, options };
      return executableResult("/tmp/program");
    },
    envelopeText(),
    { outPath: "/tmp/out/program", entryPath: "/tmp/envelope.json" },
  );
  expect(result).toEqual({
    ok: true,
    path: "/tmp/program",
    kind: "exe",
    llvmPath: "/tmp/program.ll",
  });
  expect(captured?.entry).toBe("/tmp/envelope.json");
  expect(captured?.options.outPath).toBe("/tmp/out/program");
  expect(captured?.options.outDir).toBe("/tmp/out");
  expect(captured?.options.outputKind).toBe("exe");
  const supplied = captured?.options.fromModule;
  expect(supplied?.module.functions[0]?.name).toBe("main");
  expect(supplied?.sourceTexts?.get(loc.file)).toBe("console.log(1);");
  expect(supplied?.digest).toMatch(/^[0-9a-f]{64}$/);
});

test("an object build passes outputKind obj and reports the object path", async () => {
  let kind: string | undefined;
  const result = await buildIrWith(
    async (_entry, options) => {
      kind = options.outputKind;
      return { ok: true, artifact: { kind: "obj", path: "/tmp/program.o" } };
    },
    envelopeText(),
    { outPath: "/tmp/program.o", outputKind: "obj" },
  );
  expect(kind).toBe("obj");
  expect(result).toEqual({ ok: true, path: "/tmp/program.o", kind: "obj" });
});

test("a malformed envelope is refused before the pipeline runs", async () => {
  let called = false;
  const result = await buildIrWith(
    async () => {
      called = true;
      return executableResult("/tmp/x");
    },
    "not an envelope",
    { outPath: "/tmp/x" },
  );
  expect(called).toBe(false);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.diagnostics[0]?.code).toBe(MALFORMED_ENVELOPE);
});

test("a schema violation keeps its JSON path and never reaches the pipeline", async () => {
  const mod = module();
  (mod.functions[0]!.body[0] as unknown as Record<string, unknown>)["opaque"] = 1;
  let called = false;
  const result = await buildIrWith(
    async () => {
      called = true;
      return executableResult("/tmp/x");
    },
    envelopeText(mod),
    { outPath: "/tmp/x" },
  );
  expect(called).toBe(false);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics[0]?.code).toBe(MALFORMED_ENVELOPE);
    expect(result.diagnostics[0]?.irPath).toBe("$.module.functions[0].body[0].opaque");
  }
});

test(`the ffi capability without a manifest is refused with ${PRIVILEGED_CONSTRUCT}`, async () => {
  const base = envelope();
  const value: IrInputEnvelope = {
    ...base,
    capabilities: [...base.capabilities, "ffi"],
    module: {
      ...base.module,
      ffiImports: [{ name: "puts", symbol: "puts", params: [], returns: "void" } as never],
    },
  };
  let called = false;
  const result = await buildIrWith(
    async () => {
      called = true;
      return executableResult("/tmp/x");
    },
    JSON.stringify(value),
    { outPath: "/tmp/x" },
  );
  expect(called).toBe(false);
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics.some((failure) => failure.code === PRIVILEGED_CONSTRUCT)).toBe(true);
});

test("a pipeline refusal is returned as a diagnostic, not thrown", async () => {
  const result = await buildIrWith(
    async () => ({
      ok: false,
      diagnostics: [
        {
          code: "SC3002",
          message: "the native helper is missing",
          loc: { file: "/tmp/envelope.json", start: 0, end: 0 },
        },
      ],
      sourceTexts: new Map(),
    }),
    envelopeText(),
    { outPath: "/tmp/x", entryPath: "/tmp/envelope.json" },
  );
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics).toEqual([
      {
        code: "SC3002",
        message: "the native helper is missing",
        file: "/tmp/envelope.json",
        start: 0,
        end: 0,
      },
    ]);
});

test("FFI imports must match the supplied manifest", async () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-external-ffi-"));
  try {
    const manifest = join(directory, "ffi.json");
    writeFileSync(
      manifest,
      JSON.stringify({
        ffi_format: 7,
        functions: [{ name: "puts", symbol: "puts", params: ["string"], returns: "i32" }],
      }),
    );
    const base = envelope();
    const withFfi: IrInputEnvelope = {
      ...base,
      capabilities: [...base.capabilities, "ffi"],
      module: {
        ...base.module,
        ffiImports: [{ name: "puts", symbol: "puts", params: ["string"], returns: "i32" } as never],
      },
    };
    let called = 0;
    const compile = async () => {
      called++;
      return executableResult("/tmp/x");
    };
    const accepted = await buildIrWith(compile, JSON.stringify(withFfi), {
      outPath: "/tmp/x",
      ffiProfilePath: manifest,
    });
    expect(accepted.ok, accepted.ok ? "" : JSON.stringify(accepted.diagnostics)).toBe(true);
    expect(called).toBe(1);

    const mismatched: IrInputEnvelope = {
      ...withFfi,
      module: {
        ...withFfi.module,
        ffiImports: [{ name: "puts", symbol: "puts", params: ["string"], returns: "u64" } as never],
      },
    };
    const refused = await buildIrWith(compile, JSON.stringify(mismatched), {
      outPath: "/tmp/x",
      ffiProfilePath: manifest,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.diagnostics[0]?.code).toBe(SEMANTIC_FAILURE);
      expect(refused.diagnostics[0]?.irPath).toBe("$.module.ffiImports[0].returns");
    }
    expect(called).toBe(1);

    const unknown: IrInputEnvelope = {
      ...withFfi,
      module: {
        ...withFfi.module,
        ffiImports: [{ name: "missing", symbol: "missing", params: [], returns: "void" } as never],
      },
    };
    const unknownResult = await buildIrWith(compile, JSON.stringify(unknown), {
      outPath: "/tmp/x",
      ffiProfilePath: manifest,
    });
    expect(unknownResult.ok).toBe(false);
    if (!unknownResult.ok)
      expect(unknownResult.diagnostics[0]?.message).toContain(
        "not declared in the supplied manifest",
      );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a pipeline throw becomes an internal-error diagnostic", async () => {
  const result = await buildIrWith(
    async () => {
      throw new Error("boom");
    },
    envelopeText(),
    { outPath: "/tmp/x" },
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.internal).toBe(true);
    expect(result.diagnostics[0]?.message).toContain("boom");
  }
});

test("two envelopes get different cache digests", async () => {
  const digests: string[] = [];
  const run = async (text: string) => {
    await buildIrWith(
      async (_entry, options) => {
        digests.push(options.fromModule!.digest);
        return executableResult("/tmp/x");
      },
      text,
      { outPath: "/tmp/x" },
    );
  };
  await run(envelopeText());
  const other = module();
  other.functions[0]!.body.push({
    kind: "exprStmt",
    expr: { kind: "numLit", value: 2, type: F64, loc },
    loc,
  });
  await run(envelopeText(other));
  expect(digests[0]).not.toBe(digests[1]);
});

test("prepareIrBuild exposes the same validation without a compile step", () => {
  const prepared = prepareIrBuild(envelopeText(), { outPath: "/tmp/x" });
  expect(prepared.ok).toBe(true);
  if (prepared.ok) {
    expect(prepared.prepared.module.functions).toHaveLength(1);
    expect(prepared.prepared.compileOptions).toEqual({});
  }
});
