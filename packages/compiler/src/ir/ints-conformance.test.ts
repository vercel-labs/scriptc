import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { emitLlvmModule } from "../backend/llvm/emitter.js";
import { parseIrEnvelope } from "./external-format.js";
import { validateExternalEnvelope } from "./external-validate.js";

/** The native-integer conformance golden: a hand-written external envelope
 * that uses the `ints` capability's literals, operators and conversion.
 * It validates and lowers; the emitted LLVM carries the operations the
 * format defines. (The full `build-ir --check` lane runs the same file
 * through the CLI entry.) */
test("the native-integer conformance envelope validates and lowers", () => {
  const path = fileURLToPath(new URL("../../../../conformance/ir/golden/ints.ir.json", import.meta.url));
  const parsed = parseIrEnvelope(readFileSync(path));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.failures, null, 2));
  const envelope = parsed.envelope;
  expect(envelope.capabilities).toContain("ints");

  const validation = validateExternalEnvelope(envelope);
  if (!validation.ok) throw new Error(JSON.stringify(validation.diagnostics, null, 2));
  expect(validation.capabilities).toContain("ints");

  const llvm = emitLlvmModule(envelope.module);
  expect(llvm).toMatch(/ = add i64 /m);
  expect(llvm).toMatch(/ = sdiv i64 /m);
  expect(llvm).toMatch(/ = lshr i64 /m);
  expect(llvm).toMatch(/ = sitofp i64 .* to double$/m);
  expect(llvm).toContain("i64 18446744073709551615");
});
