/* Regex behavior that is scriptc-only by nature — deliberately NOT in the
 * differential corpus (tests/corpus/1200.. holds everything Node-comparable):
 *
 * - The two size/stability pins: a regex-free program must not reference
 *   the regex runtime at all (byte-identical link line — its C names no
 *   ScrRegex symbol), and a regex-USING static binary pays libregexp
 *   (~110KB), never the ~620KB engine class: well under 300KB.
 *
 * SCRIPTC_SAN=1 builds the programs with ASan + the RC audit.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const platformTest = process.env["SCRIPTC_PORTABLE_ONLY"] === "1" ? test.skip : test;

interface BuildResult {
  binaryPath: string;
  llvmPath: string;
}

/** Compiles an inline program (static by default — regex needs no flag). */
async function build(
  name: string,
  source: string,
  opts: { sanitize?: boolean } = {},
): Promise<BuildResult> {
  const san = opts.sanitize ?? sanitize;
  const key = createHash("sha256")
    .update(source)
    .update(san ? "san" : "plain")
    .digest("hex")
    .slice(0, 16);
  const outDir = join(cacheDir, `regex-${key}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${name}.ts`);
  writeFileSync(file, source);
  const result = await compile(file, {
    outPath: join(outDir, name),
    outDir,
    sanitize: san,
    backend: "llvm",
  });
  if (!result.ok) {
    throw new Error(
      "regex program failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  return { binaryPath: result.binaryPath, llvmPath: result.llvmPath };
}

/** The diagnostic codes of compiling `source` as `name` to IR (empty when
 * it compiles). */
async function diagnosticCodes(name: string, source: string): Promise<string[]> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-regex-codes-"));
  const entry = join(outDir, name);
  writeFileSync(entry, source);
  const result = await compile(entry, {
    outDir,
    outPath: join(outDir, "program.ir.json"),
    outputKind: "ir",
  });
  return result.ok ? [] : result.diagnostics.map((d) => d.code);
}

/** Compiles and runs `source` as `name` (a `.js` entry goes through checkJs
 * inference) and answers its stdio and exit code. */
async function runProgram(
  name: string,
  source: string,
): Promise<{ stdout: string; stderr: string; code: number }> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-regex-run-"));
  const entry = join(outDir, name);
  writeFileSync(entry, source);
  const result = await compile(entry, {
    outPath: join(outDir, "program"),
    outDir,
    sanitize,
    backend: "llvm",
  });
  if (!result.ok) {
    throw new Error(
      "regex program failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  return execFileAsync(result.binaryPath, [], { encoding: "utf8" }).then(
    ({ stdout, stderr }) => ({ stdout, stderr, code: 0 }),
    (error: Error & { stdout?: string; stderr?: string; code?: number }) => ({
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
      code: error.code ?? -1,
    }),
  );
}

describe("regex (scriptc-only behavior)", () => {
  test("a pattern the engine rejects aborts at first use with a SyntaxError message", async () => {
    // tsc's parser (and V8) accept 300 capture groups; libregexp caps
    // captures at 255, so the engine rejects the pattern at its LAZY
    // compile on first use — Node would run it fine (the abort is the
    // documented divergence surface: engine-level rejections happen at
    // first use, not at program parse time).
    const r = await build(
      "lazy-compile-error",
      `console.log("before");
console.log(/${"(a)".repeat(300)}/.test("a"));
`,
    );
    const err = await execFileAsync(r.binaryPath, []).then(
      () => {
        throw new Error("expected the invalid pattern to abort");
      },
      (e: Error & { signal?: string; stdout?: string; stderr?: string }) => e,
    );
    expect(err.signal).toBe("SIGABRT");
    expect(err.stdout).toContain("before");
    expect(err.stderr).toContain("SyntaxError: Invalid regular expression:");
  });

  platformTest(
    "regex-free programs never reference the regex runtime; regex use stays in its size class",
    async () => {
      // Measured on plain (non-ASan) builds. A regex-free program's C names
      // no ScrRegex symbol, so its link line is the historical one (the

      // binary links libregexp + libunicode, but must stay far below the

      const [plainBuild, regexBuild] = await Promise.all([
        build("size-plain", `console.log("hello", "world");\n`, { sanitize: false }),
        build(
          "size-regex",
          `console.log("a-b c".replace(/[-\\s]/g, "_"), /\\p{L}+/u.test("héllo"));\n`,
          { sanitize: false },
        ),
      ]);
      const plainC = readFileSync(plainBuild.llvmPath, "utf8");
      expect(plainC).not.toContain("@scr_regex");
      // The class bounds are page-granular (macOS rounds segments to 16KB,
      // so a few hundred bytes of new runtime can tip a whole page): the net
      // loop hooks, the console/process/child surface (the piped-stream
      // slice included — scr_child.c is always linked), the
      // fs-scandir/Math-static slice, the path.win32 port, and the Buffer
      // numeric/encoding/search families (~11KB of always-linked bytes
      // runtime) each cost pages — regex linkage would be a ~110KB jump
      // above the static class, the engine a ~620KB one. The regex class
      // carries scr_assert.c (the regex link switch has always pulled it),
      // so the assert.throws shape machinery — the Comparison diff renderer
      // and the throws/rejects helpers — re-based it by a page, and the
      // dyn-assert machinery (the compact:false dyn renderer plus the real
      // myers line-diff printer) re-based it by another; the primitive-
      // prototype formatters (toExponential/toFixed0, Date.UTC, String.raw)
      // re-based the static class by one more; the ambient-receiver stack,
      // the %j dyn stringify walk, and the runtime-encoding readFileSync
      // form (all in always-linked TUs) tipped the regex class one more
      // page; positioned readSync's cross-platform pread seam tipped the
      // Mach-O regex class by one further page. Native Response construction
      // and mutable constructed Headers added another page to both Darwin
      // classes; the Linux bounds were rebased by the same 16KB while
      // preserving their existing cushion.
      // The sparse UTF-16 string index adds its cache/allocator path to the
      // always-linked string unit: the Ubuntu 24.04/clang Sandbox measures
      // 423,488 bytes for the plain binary and 580,264 with regex linked.
      // The bounds retain roughly one native page of growth; neither cushion
      // can hide an engine-sized jump.
      expect(statSync(plainBuild.binaryPath).size).toBeLessThan(
        process.platform === "linux" ? 440_000 : 450_000,
      );
      expect(statSync(regexBuild.binaryPath).size).toBeLessThan(
        process.platform === "linux" ? 601_000 : 590_000,
      );
    },
  );

  test("a reassigned JavaScript helper's match is not traced through its old body", async () => {
    // The call runs the replacement, so the original declaration's regex
    // says nothing about the returned match. Without the trace the groups
    // read either answers the runtime match's own groups (Node's "ABC") or
    // is refused; it never projects the old body's `first` key, which would
    // print `undefined`.
    const run = await runProgram(
      "reassigned-helper.js",
      [
        "function pick(text) {",
        "  return /(?<first>[a-z]+)/.exec(text);",
        "}",
        "pick = (text) => /(?<second>[A-Z]+)/.exec(text);",
        "const m = pick('ABC');",
        "if (m !== null && m.groups !== undefined) console.log(m.groups.second);",
        "",
      ].join("\n"),
    );
    expect(run.stdout).not.toBe("undefined\n");
    if (run.code === 0) {
      expect(run.stdout).toBe("ABC\n");
    } else {
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain(
        "'RegExpExecArray.groups' is part of the standard library types but has no scriptc lowering yet",
      );
    }
  });

  test("a locally shadowed String.raw tag is not folded as the built-in tag", async () => {
    // Folding the shadowed tag would build the built-in raw text into the
    // group table at compile time, but the shadowed function returns a
    // different pattern at run time. With the tag unread the groups read has
    // no lowering, so the program is refused instead of projecting keys the
    // built regex does not have.
    const codes = await diagnosticCodes(
      "shadowed-raw.ts",
      [
        "const String: any = { raw: (..._args: any[]): string => '(?<local>[0-9]+)' };",
        "const RE = new RegExp(String.raw`(?<builtin>[a-z]+)`);",
        "const m = RE.exec('42');",
        "if (m !== null && m.groups !== undefined) console.log(m.groups['local']);",
        "",
      ].join("\n"),
    );
    expect(codes).toContain("SC2020");
  });

  test("a conditional helper's match is not traced through one of its returns", async () => {
    // The early return sits inside an `if`; tracing only the body's top-level
    // return would trust the other regex's group names on a match the early
    // return produced. Without a trace the read answers the runtime match's
    // own groups (Node's "undefined 123") or is refused — it never projects
    // the top-level return's `a` key onto the `b` match.
    const run = await runProgram(
      "conditional-helper.js",
      [
        "const A = new RegExp('(?<a>[a-z]+)');",
        "const B = new RegExp('(?<b>[0-9]+)');",
        "function pick(text, useB) {",
        "  if (useB) return B.exec(text);",
        "  return A.exec(text);",
        "}",
        "const m = pick('123', true);",
        "if (m !== null && m.groups !== undefined) console.log(m.groups['a'], m.groups['b']);",
        "",
      ].join("\n"),
    );
    expect(run.stdout).not.toBe("123 undefined\n");
    if (run.code === 0) {
      expect(run.stdout).toBe("undefined 123\n");
    } else {
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain(
        "'RegExpExecArray.groups' is part of the standard library types but has no scriptc lowering yet",
      );
    }
  });

  test("repeated const references do not make the pattern fold exponential", async () => {
    // Every level references the previous one 1000 times, annotated `string`
    // so the checker does no literal-type work: without a memo each
    // reference re-expands the whole prefix, and without a length cap the
    // fold would build a 10^9-character pattern. Past the cap the pattern is
    // left to run time (the honest refusal), and the memo keeps the work
    // linear.
    const spans = (name: string): string =>
      Array.from({ length: 1000 }, () => `\${${name}}`).join("");
    const source = [
      "const a: string = 'x';",
      `const b: string = \`${spans("a")}\`;`,
      `const c: string = \`${spans("b")}\`;`,
      `const d: string = \`${spans("c")}\`;`,
      "const re = new RegExp(`(?<w>${d})`);",
      "const m = re.exec('x');",
      "if (m !== null && m.groups !== undefined) console.log(m.groups['w'].length);",
      "",
    ].join("\n");
    const started = performance.now();
    const codes = await diagnosticCodes("repeated-const-pattern.ts", source);
    const elapsed = performance.now() - started;
    expect(codes).toContain("SC2020");
    expect(elapsed).toBeLessThan(10_000);
  });
});
