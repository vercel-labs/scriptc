import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { emitProgram, PROGRAMS } from "../../examples/external-ir/producer.js";
import {
  moduleCapabilities,
  type IrCapability,
  type IrInputEnvelope,
} from "../../packages/compiler/src/ir/external-validate.js";

/** The native compiler binary, when the lane that built it supplies one. */
const cli = process.env["SCRIPTC_NATIVE_CLI"];

/** One toy program as an external envelope. */
function envelopeFor(name: string, module: ReturnType<typeof emitProgram>): string {
  const capabilities: readonly IrCapability[] = moduleCapabilities(module);
  const envelope: IrInputEnvelope = {
    format: "scriptc-ir",
    formatVersion: 1,
    irVersion: module.irVersion,
    runtimeAbi: { min: 54, max: 54 },
    capabilities,
    producer: { name: "toy-language", version: "1.0.0" },
    sources: [{ file: "toy.toy", text: `program ${name}` }],
    module,
  };
  return JSON.stringify(envelope);
}

/** What each toy program prints. */
const OUTPUT: Readonly<Record<string, string>> = {
  arithmetic: "7\n",
  loop: "45\n",
  strings: "hello, toy language\n",
  struct: "7\n",
};

test.skipIf(cli === undefined)(
  "the native compiler binary builds and runs every toy IR envelope",
  () => {
    const directory = mkdtempSync(join(tmpdir(), "scriptc-native-build-ir-"));
    try {
      for (const program of PROGRAMS) {
        const input = join(directory, `${program.name}.ir.json`);
        const output = join(directory, program.name);
        writeFileSync(input, envelopeFor(program.name, emitProgram(program)));
        const built = spawnSync(cli!, ["build-ir", input, "-o", output], {
          encoding: "utf8",
          env: { ...process.env, SCRIPTC_NATIVE_CLI: cli! },
        });
        expect(built.status, `${program.name}: ${built.stdout}${built.stderr}`).toBe(0);
        expect(existsSync(output), program.name).toBe(true);
        const run = spawnSync(output, [], { encoding: "utf8" });
        expect(run.status, `${program.name}: ${run.stderr}`).toBe(0);
        expect(run.stdout, program.name).toBe(OUTPUT[program.name]);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  600_000,
);
