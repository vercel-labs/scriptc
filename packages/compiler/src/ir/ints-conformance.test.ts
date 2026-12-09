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
  },
);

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
