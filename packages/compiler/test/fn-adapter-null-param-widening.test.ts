import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const sanitize = process.env["SCRIPTC_SAN"] === "1";

// Codec<T> declares `write(value: T)` as a method, so TypeScript admits a
// Codec<null> value into a Codec<string | null> slot by method bivariance.
// The stored write's parameter holds `null` (and the implicit undefined a
// parameter without an initializer completes with), so the slot's null arm
// converts and a string — the one argument the parameter's type cannot
// represent — throws the checked conversion's TypeError when the call passes
// it. Node prints `hi` instead, because its method call never checks the
// argument against the parameter the function was compiled for. That
// divergence is the documented checked-conversion policy (SEMANTICS.md), so
// these cases are a native package test rather than a differential corpus
// program.
//
// The lowered shape: the record width copy of Codec<null> into
// Codec<string | null> gives the write method field a checked adapter, whose
// argument conversion is a checked union retag (null converts, string traps).
// The adapter used to probe that conversion through widthLiftPlan and then
// build it through coerceToExpected, which has no checked-retag route of its
// own, and reported SC9001 instead of compiling.
const program = `interface Codec<T> { write(value: T): void }

function attempt(label: string, run: () => void): void {
  try {
    run();
    console.log(label, "passed through");
  } catch (error) {
    console.log(label, error instanceof TypeError, (error as Error).message);
  }
}

const unannotated: Codec<null> = { write: (v) => { console.log("unannotated", v); } };
const widened: Codec<string | null> = unannotated;
widened.write(null);
attempt("unannotated-string", () => widened.write("hi"));

const annotated: Codec<null> = { write: (v: null) => { console.log("annotated", v); } };
const annotatedWidened: Codec<string | null> = annotated;
annotatedWidened.write(null);
attempt("annotated-string", () => annotatedWidened.write("hi"));

const records: Codec<{ x: number }> = { write: (v) => { console.log("record", v.x); } };
const recordWidened: Codec<{ x: number } | null> = records;
recordWidened.write({ x: 1 });
attempt("record-null", () => recordWidened.write(null));

// One T keeps the factory's result at Codec<null>: a separate A and B let
// the contextual slot type the return directly, so the initializer resolved
// to Codec<string | null> and no widening happened at all.
function codec<T>(read: () => T, write: (v: T) => void): Codec<T> {
  console.log("codec", typeof read);
  return { write };
}
const factorySource: Codec<null> = codec(() => null, () => null);
const factory: Codec<string | null> = factorySource;
factory.write(null);
attempt("factory-string", () => factory.write("hi"));

const bothUnits: Codec<null | undefined> = { write: (v) => { console.log("units", v); } };
const unitsWidened: Codec<string | null | undefined> = bothUnits;
unitsWidened.write(null);
unitsWidened.write(undefined);
attempt("units-string", () => unitsWidened.write("hi"));
`;

test.each(["llvm"] as const)(
  "a method parameter widened to T | null converts the arms it holds and traps the rest (%s)",
  async (backend) => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-fn-adapter-null-param-"));
    try {
      const entry = join(dir, "main.ts");
      writeFileSync(entry, program);
      const result = await compile(entry, {
        backend,
        sanitize,
        outDir: dir,
        outPath: join(dir, "program"),
      });
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      if (!result.ok) return;
      const child = spawnSync(result.binaryPath, { encoding: "utf8" });
      const stderr =
        sanitize && process.platform === "linux"
          ? child.stderr.replace(
              /^==\d+==WARNING: ASan doesn't fully support makecontext\/swapcontext functions and may produce false positives in some cases!\n/gm,
              "",
            )
          : child.stderr;
      expect(stderr).toBe("");
      expect(child.status).toBe(0);
      expect(child.stdout).toBe(
        [
          "unannotated null",
          "unannotated-string true a 'string' value is not representable in the target union (a value narrowed or asserted past it still held it)",
          "annotated null",
          "annotated-string true a 'string' value is not representable in the target union (a value narrowed or asserted past it still held it)",
          "record 1",
          "record-null true null is not representable in the target union (a value narrowed or asserted past it still held it)",
          "codec function",
          "factory-string true a 'string' value is not representable in the target union (a value narrowed or asserted past it still held it)",
          "units null",
          "units undefined",
          "units-string true a 'string' value is not representable in the target union (a value narrowed or asserted past it still held it)",
          "",
        ].join("\n"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

// A record with an optional member widens (method bivariance again) into a
// Codec over a union that also names an indexed record of the same fields.
// Inside the checked adapter the wide union retags down to the narrow one,
// so the indexed record arm would need the narrow record's `label` read from
// its overflow map — the one conversion a retag does not take (reading the
// overflow across a retag would link the dynamic tier into a program that
// never reads one). The checked-retag probe validated that arm with the raw
// width plan, which answers the overflow read, while the builder routed with
// the retag policy, which refuses it: the plan the probe accepted failed to
// intern and reported SC9001. Both questions now route through the same
// policy, so the arm has no home and traps in the checked conversion, and
// the program lowers. This test stops at the lowered program: the trap it
// plans is the checked-conversion behavior the native cases above pin.
const indexedRecordProgram = `interface Codec<T> { write(value: T): void }

const narrow: Codec<{ anchor: number; label?: number } | null> = { write: () => {} };
const wide: Codec<{ anchor: number; [name: string]: number | undefined } | string | null> = narrow;
wide.write(null);
wide.write({ anchor: 1, label: 2 });
`;

test("a checked retag plans the arm it cannot route as a trap instead of failing to intern", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-fn-adapter-indexed-arm-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(entry, indexedRecordProgram);
    const result = await compile(entry, {
      outputKind: "ir",
      outDir: dir,
      outPath: join(dir, "program.ir"),
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
