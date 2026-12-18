/* The Windows LLVM helper links LLVM's Windows archive, a static-CRT build, so
 * the helper links libucrt. A libxml2 compiled with CMake's MultiThreadedDLL
 * default leaves its objects importing __imp_fopen and the rest of the dynamic
 * CRT, which that link cannot resolve. The pack build must also report a helper
 * that fails to link: PowerShell returns only its last command's exit code, so
 * a failed helper build once left the step green and shipped a pack without a
 * helper in it. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), "utf8");

type Step = { name?: string; run?: string; shell?: string };

function actionSteps(path: string): Step[] {
  const action = load(read(path)) as { runs: { steps: Step[] } };
  return action.runs.steps;
}

function workflowSteps(path: string): Step[] {
  const workflow = load(read(path)) as { jobs: Record<string, { steps?: Step[] }> };
  return Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
}

test("the Windows libxml2 archive is built for the static CRT", () => {
  const script = actionSteps(".github/actions/libxml2/action.yml")
    .map((step) => step.run ?? "")
    .join("\n");
  expect(script).toContain("-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded");
});

test("a Windows helper that fails to link fails the pack build", () => {
  const step = workflowSteps(".github/workflows/release-build.yml").find(
    (candidate) => candidate.name === "Build native packages (Windows)",
  );
  expect(step).toBeDefined();
  const lines = (step?.run ?? "").split("\n");
  const commands = lines.filter((line) => /^\s*pnpm\b/.test(line));
  expect(commands.length).toBeGreaterThan(1);
  for (const line of lines) {
    if (!/^\s*pnpm\b/.test(line)) continue;
    const following = lines.slice(lines.indexOf(line) + 1).find((next) => next.trim() !== "");
    // PowerShell keeps running after a native command fails, so each command's
    // exit code is checked before the next one starts.
    expect(following, `no exit-code check after: ${line.trim()}`).toContain("$LASTEXITCODE");
  }
});
