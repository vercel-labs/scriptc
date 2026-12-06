import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";

type Step = { uses?: string; with?: Record<string, string>; id?: string; if?: string };

test("the LLVM action serves a tools subset and a full development distribution", () => {
  const action = load(
    readFileSync(new URL("../../.github/actions/llvm-linux/action.yml", import.meta.url), "utf8"),
  ) as { inputs: Record<string, { default: string }>; runs: { steps: Step[] } };
  expect(action.inputs["parts"]!.default).toBe("dev");
  const restores = action.runs.steps.filter((step) => step.uses?.startsWith("actions/cache/restore"));
  expect(restores.map((step) => step.with!.key)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("llvm-22.1.8-linux-x64-tools-"),
      expect.stringContaining("llvm-22.1.8-linux-x64-"),
    ]),
  );
  const saves = action.runs.steps.filter((step) => step.uses?.startsWith("actions/cache/save"));
  expect(saves.some((step) => step.with!.key?.includes("-tools-"))).toBe(true);
});

test("test lanes take the tools subset; native builds keep the development distribution", () => {
  const { jobs } = load(
    readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  ) as { jobs: Record<string, { steps: Step[] }> };
  const parts = (name: string) =>
    jobs[name]!.steps.find((step) => step.uses === "./.github/actions/llvm-linux")?.with?.["parts"] ??
    "dev";
  for (const name of [
    "fast_tests",
    "tests",
    "native_frontend_san",
    "llvm_artifacts_linux_x64_musl",
    "llvm_artifacts_linux_x64_wasi",
  ])
    expect(parts(name), name).toBe("tools");
  for (const name of [
    "native_linux",
    "native_compiler",
    "shape_overlay_native",
    "bootstrap_seed_plain",
    "bootstrap_seed_san",
    "bootstrap_plain",
    "bootstrap_san",
  ])
    expect(parts(name), name).toBe("dev");
});
