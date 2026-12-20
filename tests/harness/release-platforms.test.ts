import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";

const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

type Job = {
  name?: string;
  needs?: string | string[];
  strategy?: { matrix?: Record<string, unknown> };
};

const platforms = JSON.parse(read(".github/release-platforms.json")) as Record<string, unknown>[];

test("the release build's platform matrix is written out in the workflow", () => {
  const build = load(read(".github/workflows/release-build.yml")) as {
    jobs: Record<string, Job>;
  };
  // GitHub expands `${{ matrix.platform }}` in a job name from the combinations the workflow file lists.
  // A matrix that another job's output builds leaves the expression unexpanded in the name of a run that is
  // cancelled before that job finishes, so every check of the run is reported as the raw template.
  for (const id of ["packs", "cli"]) {
    const matrix = build.jobs[id]!.strategy!.matrix!;
    expect(typeof matrix.include, `${id} include`).not.toBe("string");
    expect(matrix.include, id).toEqual(platforms);
  }
});

test("no release-build job takes its matrix from another job's output", () => {
  const text = read(".github/workflows/release-build.yml");
  expect(text).not.toContain("fromJSON");
  // Nothing in the workflow reads .github/release-platforms.json any more, so no job may depend on the job that
  // used to.
  const build = load(text) as { jobs: Record<string, Job> };
  expect(Object.keys(build.jobs)).not.toContain("plan");
  for (const [id, job] of Object.entries(build.jobs)) {
    const needs = job.needs === undefined ? [] : [job.needs].flat();
    expect(needs, id).not.toContain("plan");
  }
});
