// The release build's packs and cli jobs write the platform matrix out instead
// of reading it from a job's output, because a matrix GitHub only learns at run
// time leaves the check runs named "Build native package (${{ matrix.platform }})"
// until that job finishes, and a run cancelled before then keeps those names.
// .github/release-platforms.json stays the list every other reader uses, so
// these tests keep the two in step.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string): string => readFileSync(`${root}/${path}`, "utf8");

interface Platform {
  platform: string;
  runner: string;
  [field: string]: unknown;
}

const platforms = JSON.parse(read(".github/release-platforms.json")) as Platform[];

const releaseBuild = load(read(".github/workflows/release-build.yml")) as {
  jobs: Record<string, { strategy?: { matrix?: { include?: Platform[] } } }>;
};

test("the packs and cli matrices are the release platform list", () => {
  for (const job of ["packs", "cli"]) {
    const include = releaseBuild.jobs[job]?.strategy?.matrix?.include;
    expect(include, `.github/workflows/release-build.yml: ${job} needs a matrix`).toBeDefined();
    expect(include, `.github/workflows/release-build.yml: ${job}`).toEqual(platforms);
  }
});

test("the matrices name every platform outright", () => {
  const workflow = read(".github/workflows/release-build.yml");
  // A matrix read from a job's output cannot name its check runs before that
  // job runs, which is what writing the list out here avoids.
  expect(workflow).not.toContain("fromJSON(needs.plan.outputs.platforms)");
  for (const job of ["packs", "cli"]) {
    const include = releaseBuild.jobs[job]?.strategy?.matrix?.include ?? [];
    expect(include.map((entry) => entry.platform)).toEqual(
      platforms.map((entry) => entry.platform),
    );
  }
});

test("every platform carries the fields its jobs read", () => {
  // The jobs read these fields directly, so a platform that omits one would
  // run that job against an empty runner or an empty package name.
  for (const entry of platforms) {
    for (const field of ["platform", "runner", "helper", "runtime"]) {
      expect(entry[field], `${entry.platform}: ${field}`).toEqual(expect.any(String));
    }
  }
});

// A release retry reuses an earlier run's artifacts only when it lists every
// payload the release publishes: a platform missing from that list lets the
// retry skip its build and then fail publishing the package whose artifact
// never existed.
test("the reuse list names every platform's native artifact", () => {
  const workflow = read(".github/workflows/release.yml");
  const start = workflow.indexOf("const expected = [");
  const end = workflow.indexOf("].map((platform) => `native-${platform}`)", start);
  expect(
    start,
    "release.yml: the reuse list is written out as `const expected = [`",
  ).toBeGreaterThan(-1);
  expect(
    end,
    "release.yml: the reuse list maps to native-<platform> names",
  ).toBeGreaterThan(start);
  const listed = [...workflow.slice(start, end).matchAll(/'([^']+)'/g)].map((match) => match[1]);
  for (const entry of platforms) {
    expect(listed, `release.yml: native-${entry.platform}`).toContain(entry.platform);
  }
});
