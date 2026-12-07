import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

/** The native compiler binary, when the lane that built it supplies one. */
const cli = process.env["SCRIPTC_NATIVE_CLI"];

/** An envelope whose module is a complete program: `main` returns. */
function envelope(): string {
  const loc = { file: "toy.toy", start: 0, end: 0 };
  return JSON.stringify({
    format: "scriptc-ir",
    formatVersion: 1,
    irVersion: 17,
    runtimeAbi: { min: 54, max: 54 },
    capabilities: ["core-static"],
    module: {
      irVersion: 17,
      sourceFile: "toy.toy",
      entry: "main",
      functions: [
        {
          name: "main",
          params: [],
          locals: [],
          returnType: { kind: "void" },
          body: [],
          loc,
        },
      ],
    },
  });
}

test.skipIf(cli === undefined)(
  "the native compiler binary builds an IR envelope",
  () => {
    const directory = mkdtempSync(join(tmpdir(), "scriptc-native-build-ir-"));
    try {
      const input = join(directory, "program.ir.json");
      const output = join(directory, "program");
      writeFileSync(input, envelope());
      const built = spawnSync(cli!, ["build-ir", input, "-o", output], {
        encoding: "utf8",
        env: { ...process.env, SCRIPTC_NATIVE_CLI: cli! },
      });
      expect(built.status, `${built.stdout}${built.stderr}`).toBe(0);
      expect(existsSync(output)).toBe(true);
      const run = spawnSync(output, [], { encoding: "utf8" });
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  120_000,
);
