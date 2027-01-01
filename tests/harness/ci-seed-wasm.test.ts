import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";

test("the bootstrap seeds do not build a wasm32-wasi pack they never use", () => {
  const { jobs } = load(
    readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  ) as { jobs: Record<string, { steps: { uses?: string; with?: { target?: string } }[] }> };
  const targets = (name: string) =>
    jobs[name]!.steps.filter((step) => step.uses === "./.github/actions/native-packages").map(
      (step) => step.with?.target,
    );
  // build-native-cli.mts and native-cli-assets.mts never read packages/runtime-wasm32-wasi.
  for (const seed of ["bootstrap_seed_plain", "bootstrap_seed_san"])
    expect(targets(seed), seed).not.toContain("wasm32-wasi");
  // The bootstrap contracts and the WASI artifact smoke still need it.
  for (const name of ["bootstrap_plain", "bootstrap_san", "llvm_artifacts_linux_x64_wasi"])
    expect(targets(name), name).toContain("wasm32-wasi");
});
