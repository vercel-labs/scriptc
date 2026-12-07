/* Build the toy language's programs through the external IR entry.
 *
 * Each program is lowered to an IrModule (producer.ts), wrapped in the
 * envelope the format requires, and handed to buildFromIr, which validates
 * the module and links a native binary. No TypeScript frontend runs: the
 * producer is the only frontend this build has.
 *
 *   node --import tsx examples/external-ir/build.ts [--out-dir <dir>]
 *
 * A refusal prints every diagnostic with its JSON path and the rule that
 * failed, and the process exits 1 without an artifact. */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  buildFromIr,
  moduleCapabilities,
  type IrCapability,
  type IrInputEnvelope,
} from "@scriptc/experimental/ir";
import { emitProgram, PROGRAMS } from "./producer.js";

const { values } = parseArgs({
  options: { "out-dir": { type: "string", default: join(import.meta.dirname, "out") } },
});
const outDir = resolve(values["out-dir"]!);
mkdirSync(outDir, { recursive: true });

function envelopeFor(name: string, module: ReturnType<typeof emitProgram>): IrInputEnvelope {
  const capabilities: readonly IrCapability[] = moduleCapabilities(module);
  return {
    format: "scriptc-ir",
    formatVersion: 1,
    irVersion: module.irVersion,
    runtimeAbi: { min: 54, max: 54 },
    capabilities,
    producer: { name: "toy-language", version: "1.0.0" },
    sources: [{ file: "toy.toy", text: `program ${name}` }],
    module,
  };
}

let failed = false;
for (const program of PROGRAMS) {
  const module = emitProgram(program);
  const envelope = envelopeFor(program.name, module);
  const outPath = join(outDir, program.name);
  const result = await buildFromIr(JSON.stringify(envelope), { outPath, optimization: "release" });
  if (!result.ok) {
    failed = true;
    process.stderr.write(`toy: ${program.name} was refused:\n`);
    for (const diagnostic of result.diagnostics) {
      const where = diagnostic.irPath === undefined ? "" : ` (at ${diagnostic.irPath})`;
      process.stderr.write(`  ${diagnostic.code}: ${diagnostic.message}${where}\n`);
    }
    continue;
  }
  process.stdout.write(`${program.name}\t${result.path}\n`);
}
process.exitCode = failed ? 1 : 0;
