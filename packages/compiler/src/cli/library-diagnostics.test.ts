import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import type { CompileLibraryResult } from "../compile-types.js";
import type { ScrDiagnostic } from "../diagnostics/diagnostic.js";
import { runCli } from "./command.js";
import type { CliHost } from "./host.js";

const profilePath = "/work/library/profile.json";
const entryPath = "/work/library/lib.ts";
const source = "export function boot(): number {\n  return 1;\n}\n";

const refusal: ScrDiagnostic = {
  code: "SC4004",
  message:
    "library export 'boot' is an async function — a profile entry is a synchronous ABI symbol",
  loc: { file: entryPath, start: 0, end: 6 },
};

function host(result: CompileLibraryResult): CliHost {
  const unexpected = (): never => {
    throw new Error("the library build must not reach another compiler operation");
  };
  return {
    version: () => "0.0.0-test",
    sourceTargetPlatform: () => "linux",
    analyze: unexpected,
    compile: unexpected,
    compileLibrary: async () => result,
    resolveProvenanceSources: unexpected,
    warmNativeCaches: unexpected,
    mergeProfiles: unexpected,
    typePatches: unexpected,
    run: unexpected,
    reinvoke: unexpected,
  };
}

function captureOutput(): { stdout: () => string; stderr: () => string; restore: () => void } {
  let stdout = "";
  let stderr = "";
  const out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  const err = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  return {
    stdout: () => stdout,
    stderr: () => stderr,
    restore: () => {
      out.mockRestore();
      err.mockRestore();
    },
  };
}

test("a library build's diagnostics envelope keeps original source spans", async () => {
  const output = captureOutput();
  try {
    const code = await runCli(
      ["build", "--lib", "--profile", profilePath, "--print=diagnostics"],
      host({
        ok: false,
        diagnostics: [refusal],
        sourceTexts: new Map([[entryPath, source]]),
      }),
    );
    expect(code).toBe(1);
    expect(output.stderr()).toBe("");
    const envelope = JSON.parse(output.stdout()) as Record<string, unknown>;
    expect(envelope).toMatchObject({
      schema: "scriptc-diagnostics",
      schemaVersion: 1,
      command: "build",
      entry: resolve(profilePath),
      success: false,
      phase: "compile",
    });
    expect(envelope["diagnostics"]).toEqual([
      expect.objectContaining({
        code: "SC4004",
        file: entryPath,
        line: 1,
        column: 1,
        endLine: 1,
        endColumn: 7,
        start: 0,
        end: 6,
      }),
    ]);
    expect(envelope["groups"]).toEqual([
      expect.objectContaining({
        code: "SC4004",
        primary: { file: entryPath, line: 1, column: 1 },
      }),
    ]);
  } finally {
    output.restore();
  }
});

test("a successful library build reports the archive and its contract sidecar", async () => {
  const output = captureOutput();
  try {
    const code = await runCli(
      ["build", "--lib", "--profile", profilePath, "--print=diagnostics"],
      host({
        ok: true,
        archivePath: "/work/library/.scriptc/lib.lib.a",
        llvmPath: "/work/library/.scriptc/lib.lib.ll",
        backend: "llvm",
        warnings: [],
        warningTexts: new Map(),
        sidecarPath: "/work/library/.scriptc/contract.json",
      }),
    );
    expect(code).toBe(0);
    expect(output.stderr()).toBe("");
    const envelope = JSON.parse(output.stdout()) as Record<string, unknown>;
    expect(envelope).toMatchObject({
      schema: "scriptc-diagnostics",
      schemaVersion: 1,
      command: "build",
      entry: resolve(profilePath),
      success: true,
      phase: "complete",
      artifact: "/work/library/.scriptc/lib.lib.a",
      sidecar: "/work/library/.scriptc/contract.json",
      groups: [],
      diagnostics: [],
    });
  } finally {
    output.restore();
  }
});

test("a profile without a sidecar leaves the sidecar field out", async () => {
  const output = captureOutput();
  try {
    const code = await runCli(
      ["build", "--lib", "--profile", profilePath, "--print=diagnostics"],
      host({
        ok: true,
        archivePath: "/work/library/.scriptc/lib.wasm",
        llvmPath: "/work/library/.scriptc/lib.lib.ll",
        backend: "llvm",
        warnings: [],
        warningTexts: new Map(),
      }),
    );
    expect(code).toBe(0);
    const envelope = JSON.parse(output.stdout()) as Record<string, unknown>;
    expect(envelope).toMatchObject({ artifact: "/work/library/.scriptc/lib.wasm" });
    expect(envelope).not.toHaveProperty("sidecar");
  } finally {
    output.restore();
  }
});

test("a library build keeps the human-readable diagnostics without the flag", async () => {
  const output = captureOutput();
  try {
    const code = await runCli(
      ["build", "--lib", "--profile", profilePath],
      host({
        ok: false,
        diagnostics: [refusal],
        sourceTexts: new Map([[entryPath, source]]),
      }),
    );
    expect(code).toBe(1);
    expect(output.stdout()).toBe("");
    expect(output.stderr()).toContain("SC4004");
  } finally {
    output.restore();
  }
});

test("--print=native-link-info stays refused for a library build", async () => {
  const output = captureOutput();
  try {
    const code = await runCli(
      ["build", "--lib", "--profile", profilePath, "--print=native-link-info"],
      host({
        ok: true,
        archivePath: "/work/library/.scriptc/lib.lib.a",
        llvmPath: "/work/library/.scriptc/lib.lib.ll",
        backend: "llvm",
        warnings: [],
        warningTexts: new Map(),
      }),
    );
    expect(code).toBe(1);
    expect(output.stdout()).toBe("");
    expect(output.stderr()).toContain(
      'unknown print kind "native-link-info" for a library build (supported: diagnostics)',
    );
  } finally {
    output.restore();
  }
});
