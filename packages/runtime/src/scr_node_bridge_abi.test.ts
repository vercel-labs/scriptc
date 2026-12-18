import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

const repo = join(import.meta.dirname, "../../..");

test.skipIf(process.platform === "win32")(
  "a bridge from another ABI revision is refused in both directions",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-bridge-abi-"));
    try {
      const bin = join(dir, "bridge-abi");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        `-I${import.meta.dirname}`,
        join(import.meta.dirname, "scr_node_bridge_abi.test.c"),
        "-o",
        bin,
      ]);
      const result = await exec(bin, []);
      expect(result.stdout).toBe("bridge ABI 22: own revision accepted, neighbours refused\n");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("the compiler and the runtime name the same bridge ABI", async () => {
  const header = await readFile(join(repo, "packages/runtime/src/scr_node_bridge.h"), "utf8");
  const compiler = await readFile(
    join(repo, "packages/compiler/src/node-islands/libnode.ts"),
    "utf8",
  );
  const fromHeader = Number(/#define SCR_NODE_BRIDGE_ABI (\d+)u/.exec(header)?.[1]);
  const fromCompiler = Number(/export const NODE_BRIDGE_ABI = (\d+);/.exec(compiler)?.[1]);
  expect(fromHeader).toBeGreaterThan(0);
  expect(fromCompiler).toBe(fromHeader);
});
