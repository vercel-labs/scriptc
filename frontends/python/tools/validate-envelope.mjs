/* Validate one scriptc-ir envelope with the compiler's own external validator.
 *
 * Usage (from the repository root):
 *   pnpm exec tsx frontends/python/tools/validate-envelope.mjs envelope.json
 *
 * This is the tests' bridge to the real contract: it parses the envelope and
 * runs the same schema, capability, ABI and semantic checks `build-ir` runs. */
import { readFileSync } from "node:fs";
import {
  parseIrEnvelope,
  validateExternalEnvelope,
} from "../../../packages/compiler/src/index.ts";

const path = process.argv[2];
if (path === undefined) {
  console.error("usage: validate-envelope.mjs <envelope.json>");
  process.exit(2);
}
const parsed = parseIrEnvelope(readFileSync(path, "utf8"));
if (!parsed.ok) {
  console.error(`parse failed: ${JSON.stringify(parsed.diagnostics ?? parsed)}`);
  process.exit(1);
}
const result = validateExternalEnvelope(parsed.envelope);
if (!result.ok) {
  for (const diagnostic of result.diagnostics) {
    console.error(
      `${diagnostic.code}: ${diagnostic.message}` +
        (diagnostic.irPath === undefined ? "" : ` (at ${diagnostic.irPath})`),
    );
  }
  process.exit(1);
}
console.log("ok");
