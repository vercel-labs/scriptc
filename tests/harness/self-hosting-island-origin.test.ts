import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { ts7Executable } from "../../packages/compiler/src/frontend/ts7/rpc-api.js";

/* Coverage names the package declaration behind an island value. When that
 * declaration's type is an inline call signature, the naming walk visits the
 * declarations that hold it — a type literal, then a variable — so it reads
 * fields on nodes of kinds no assertion describes (frontend/lowering/
 * decl-origin.ts). A native build of the compiler checked those assertions at
 * run time and aborted (#4171); this fixture runs the analysis in a natively
 * built compiler and prints the origin it found. */

const root = join(import.meta.dirname, "../..");
const entry = join(root, "tests/fixtures/self-hosting/coverage-island-origin.ts");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

test("an island value typed by a call signature keeps its origin natively", async () => {
  const directory = mkdtempSync(
    join(process.platform === "win32" ? tmpdir() : "/tmp", "scriptc-island-origin-"),
  );
  try {
    // The fixture reaches the native TS7 client, whose process attachment is
    // an FFI function: link the compiler's own native host into it, as the
    // native frontend checks do.
    const nativeSources = join(root, "packages/compiler/native");
    const object = join(directory, "ts7-process.o");
    execFileSync("clang", [
      "-std=c11",
      "-Wall",
      "-Wextra",
      "-Werror",
      ...(sanitize ? ["-fsanitize=address"] : []),
      "-c",
      join(nativeSources, "ts7-process.c"),
      "-o",
      object,
    ]);
    const profile = join(directory, "ffi.json");
    writeFileSync(
      profile,
      JSON.stringify({
        ...JSON.parse(readFileSync(join(nativeSources, "ts7-process.ffi.json"), "utf8")),
        libraries: [object],
      }),
    );
    // The lowering of the complete frontend monopolizes a process; build the
    // executable in a child so Vitest's worker keeps answering.
    const api = pathToFileURL(join(root, "packages/compiler/src/index.ts")).href;
    const output = join(directory, process.platform === "win32" ? "origin.exe" : "origin");
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [
        "--max-old-space-size=8192",
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        `import { compile } from ${JSON.stringify(api)};
           const result = await compile(process.argv[1], {
             outDir: process.argv[2], outPath: process.argv[3], backend: "llvm",
             optimization: "dev", sanitize: process.argv[4] === "1",
             ffiProfilePath: process.argv[5],
           });
           console.log(JSON.stringify({ ok: result.ok, diagnostics: result.ok ? [] : result.diagnostics }));`,
        entry,
        directory,
        output,
        sanitize ? "1" : "0",
        profile,
      ],
      { cwd: root, timeout: 2_700_000, maxBuffer: 16 * 1024 * 1024 },
    );
    expect(stderr).toBe("");
    const built = JSON.parse(stdout) as {
      ok: boolean;
      diagnostics: { code: string; message: string }[];
    };
    if (!built.ok)
      throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const actual = execFileSync(output, [ts7Executable()], {
      encoding: "utf8",
      timeout: 300_000,
    });
    const [summary, claim] = actual.trimEnd().split("\n");
    expect(JSON.parse(summary!)).toEqual({
      preflightFailed: false,
      diagnostics: 0,
      stats: { statementsTotal: 2, statementsFailed: 0, functionsSkipped: 0, statementsDynamic: 0 },
    });
    // Named by what holds the inline call signature, not by its `kind`.
    expect(claim).toBe("island number islandkit|1.0.0||parse()|index.d.ts:1|number");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 3_000_000);
