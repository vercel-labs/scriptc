import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";
import { buildIrWith } from "../src/ir/external-build.js";
import {
  IR_ENVELOPE_FORMAT,
  IR_ENVELOPE_VERSION,
  type IrInputEnvelope,
} from "../src/ir/external-format.js";
import { BOOL, CAUGHT, STRING, VOID, type IrModule } from "../src/ir/ir.js";
import { IR_VERSION, serializeModule } from "../src/ir/serialize.js";

const loc = { file: "standalone-error.ir.json", start: 0, end: 1 };

test("standalone runtime %Error without subclasses reads e.name and e.message at ScrError offsets", async () => {
  const errType = { kind: "object" as const, className: "%Error" };
  const mod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    classes: [
      {
        name: "%Error",
        runtime: true,
        fields: [
          { name: "name", type: STRING },
          { name: "message", type: STRING },
        ],
        loc,
      },
    ],
    functions: [
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [
          { id: "c", name: "c", type: CAUGHT, mutable: false },
          { id: "e", name: "e", type: errType, mutable: false },
        ],
        loc,
        body: [
          {
            kind: "tryCatch",
            tryBody: [
              {
                kind: "throw",
                value: {
                  kind: "libCall",
                  fn: "error.new",
                  args: [{ kind: "strLit", value: "standalone-error-message", type: STRING, loc }],
                  type: errType,
                  loc,
                },
                loc,
              },
            ],
            catchLocalId: "c",
            catchBody: [
              {
                kind: "varDecl",
                localId: "e",
                init: {
                  kind: "caughtNarrow",
                  value: { kind: "varRef", localId: "c", type: CAUGHT, loc },
                  type: errType,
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
                        kind: "strConcat",
                        left: {
                          kind: "fieldGet",
                          obj: { kind: "varRef", localId: "e", type: errType, loc },
                          className: "%Error",
                          field: "name",
                          type: STRING,
                          loc,
                        },
                        right: { kind: "strLit", value: ":", type: STRING, loc },
                        type: STRING,
                        loc,
                      },
                      right: {
                        kind: "strConcat",
                        left: {
                          kind: "fieldGet",
                          obj: { kind: "varRef", localId: "e", type: errType, loc },
                          className: "%Error",
                          field: "message",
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
                  ],
                  type: BOOL,
                  loc,
                },
                loc,
              },
            ],
            finallyBody: null,
            loc,
          },
        ],
      },
    ],
  };

  const env: IrInputEnvelope = {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: mod.irVersion,
    runtimeAbi: { min: 55, max: 55 },
    capabilities: ["core-static", "classes", "exceptions"],
    sources: [{ file: loc.file }],
    module: mod,
  };
  const head = JSON.stringify({ ...env, module: null });
  const text = `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;

  const dir = mkdtempSync(join(tmpdir(), "scriptc-err-vt-"));
  try {
    const outPath = join(dir, "standalone-err");
    const built = await buildIrWith(compile, text, { outPath, outDir: dir });
    expect(built.ok, built.ok ? "" : JSON.stringify(built.diagnostics)).toBe(true);
    if (!built.ok) return;
    const stdout = execFileSync(built.path, [], { encoding: "utf8" });
    expect(stdout).toBe("Error:standalone-error-message\n");

    // Plain TS parity check on the same throw/catch shape.
    const tsFile = join(dir, "plain.ts");
    writeFileSync(
      tsFile,
      [
        "try {",
        '  throw new Error("standalone-error-message");',
        "} catch (e) {",
        "  if (e instanceof Error) process.stdout.write(`${e.name}:${e.message}\\n`);",
        "}",
      ].join("\n"),
    );
    const tsOut = join(dir, "plain-bin");
    const tsBuilt = await compile(tsFile, { outPath: tsOut, outDir: dir });
    expect(tsBuilt.ok).toBe(true);
    if (!tsBuilt.ok) return;
    expect(execFileSync(tsBuilt.binaryPath, [], { encoding: "utf8" })).toBe(stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
