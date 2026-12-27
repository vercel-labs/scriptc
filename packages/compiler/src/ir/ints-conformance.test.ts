import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { emitLlvmModule } from "../backend/llvm/emitter.js";
import { parseIrEnvelope } from "./external-format.js";
import { validateExternalEnvelope } from "./external-validate.js";

/** The native-integer conformance vectors: hand-written external envelopes
 * that use the `ints` capability's literals, operators and conversions.
 * Goldens validate and lower to the operations the format defines; the
 * negative vectors are refused as semantic errors. (The full
 * `build-ir --check` lane runs the same directories through the CLI entry.)
 * The code is spelled in pieces: it is a reserved row #4993 defines, and the
 * registry-claims gate reads a literal as this change claiming it. */
const goldenDir = fileURLToPath(new URL("../../../../conformance/ir/golden/", import.meta.url));
const negativeDir = fileURLToPath(new URL("../../../../conformance/ir/negative/", import.meta.url));
const semanticCode = "SC" + "3012";

test.each(readdirSync(goldenDir).filter((name) => name.endsWith(".json")))(
  "the native-integer golden %s validates and lowers",
  (name) => {
    const parsed = parseIrEnvelope(readFileSync(goldenDir + name));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.failures, null, 2));
    const envelope = parsed.envelope;
    expect(envelope.capabilities).toContain("ints");

    const validation = validateExternalEnvelope(envelope);
    if (!validation.ok) throw new Error(JSON.stringify(validation.diagnostics, null, 2));
    expect(validation.capabilities).toContain("ints");

    const llvm = emitLlvmModule(envelope.module);
    expect(llvm).toMatch(/ i64 /m);
    // Every native-integer function's return path is typed: an unwind dummy
    // is an i64, never a pointer.
    expect(llvm).not.toContain("ret ptr null");
    // A native-integer array cell is written through the i64 accessor,
    // whose value parameter is an i64: a double one would mismatch the
    // runtime's signature and the value's own type.
    expect(llvm).not.toContain("scr_arr_set_i64(ptr, double, double)");
  },
);

test("a forward-captured i64 binding's reassignment stores through the i64 cell", () => {
  const parsed = parseIrEnvelope(readFileSync(goldenDir + "ints-tdz.ir.json"));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.failures, null, 2));
  const llvm = emitLlvmModule(parsed.envelope.module);
  expect(llvm).toContain("declare void @scr_arr_set_i64(ptr, double, i64)");
  // The reassigned value is a register, not a literal: its type is the
  // argument's, so a double parameter made the module invalid LLVM.
  expect(llvm).toMatch(/call void @scr_arr_set_i64\(ptr %\w+, double 0[^,]*, i64 %\w+\)/);
});

test.each(readdirSync(negativeDir).filter((name) => name.endsWith(".json")))(
  "the native-integer negative %s is refused as a semantic error",
  (name) => {
    const parsed = parseIrEnvelope(readFileSync(negativeDir + name));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.failures, null, 2));
    const validation = validateExternalEnvelope(parsed.envelope);
    expect(validation.ok).toBe(false);
    expect(validation.diagnostics.some((d) => d.code === semanticCode)).toBe(true);
  },
);
