/* A publishing workflow must not restore or save a cache. A workflow_dispatch
 * run on main with an unmerged ref saves its caches under main, so a publish
 * run could ship whatever that cache held. scripts/check-publishing-caches.mjs
 * walks the publishing workflows, the composite actions and the reusable
 * workflows they use, and fails on an ungated cache. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";
import {
  CACHE_INPUT_ALLOWLIST,
  REMOTE_WORKFLOW_ALLOWLIST,
  checkPublishingCaches,
  evaluate,
} from "../../scripts/check-publishing-caches.mjs";

test("publishing workflows never reach a cache", () => {
  expect(checkPublishingCaches()).toEqual([]);
});

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "scriptc-publishing-cache-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const WORKFLOW = `name: release
on: workflow_dispatch
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: ./.github/actions/example
        with:
          cache: false
`;

test("an if: in a comment does not gate a cache step", () => {
  const root = fixture({
    ".github/workflows/release.yml": WORKFLOW,
    ".github/actions/example/action.yml": `name: Example
inputs:
  cache:
    default: "true"
runs:
  using: composite
  steps:
    # inputs.cache != 'false'
    - uses: actions/cache/restore@v4
      with:
        path: cache
        key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a composite action.yaml is read too", () => {
  const root = fixture({
    ".github/workflows/release.yml": WORKFLOW,
    ".github/actions/example/action.yaml": `name: Example
inputs:
  cache:
    default: "true"
runs:
  using: composite
  steps:
    - uses: actions/cache/restore@v4
      with:
        path: cache
        key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an if: that stays true with cache=false does not gate", () => {
  const root = fixture({
    ".github/workflows/release.yml": WORKFLOW,
    ".github/actions/example/action.yml": `name: Example
inputs:
  cache:
    default: "true"
runs:
  using: composite
  steps:
    - uses: actions/cache/restore@v4
      if: inputs.cache != false || true
      with:
        path: cache
        key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("any setup-* action with a cache option is a cache", () => {
  const root = fixture({
    ".github/workflows/release.yml": `name: release
on: workflow_dispatch
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
          cache: pip
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a job-level reusable workflow call is followed", () => {
  const root = fixture({
    ".github/workflows/release.yml": `name: release
on: workflow_dispatch
jobs:
  build:
    uses: ./.github/workflows/reusable.yml
`,
    ".github/workflows/reusable.yml": `name: reusable
on:
  workflow_call:
    inputs:
      cache:
        type: boolean
        default: true
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/cache@v4
        if: inputs.cache != false
        with:
          path: cache
          key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a job-level call passing cache:false passes", () => {
  const root = fixture({
    ".github/workflows/release.yml": `name: release
on: workflow_dispatch
jobs:
  build:
    uses: ./.github/workflows/reusable.yml
    with:
      cache: false
`,
    ".github/workflows/reusable.yml": `name: reusable
on:
  workflow_call:
    inputs:
      cache:
        type: boolean
        default: true
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/cache@v4
        if: inputs.cache != false
        with:
          path: cache
          key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a composite string input compared to boolean false does not gate", () => {
  const root = fixture({
    ".github/workflows/release.yml": WORKFLOW,
    ".github/actions/example/action.yml": `name: Example
inputs:
  cache:
    default: "true"
runs:
  using: composite
  steps:
    - uses: actions/cache/restore@v4
      if: inputs.cache != false
      with:
        path: cache
        key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a boolean workflow input compared to the string false does not gate", () => {
  const root = fixture({
    ".github/workflows/release.yml": `name: release
on: workflow_dispatch
jobs:
  build:
    uses: ./.github/workflows/reusable.yml
    with:
      cache: false
`,
    ".github/workflows/reusable.yml": `name: reusable
on:
  workflow_call:
    inputs:
      cache:
        type: boolean
        default: true
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/cache@v4
        if: inputs.cache != 'false'
        with:
          path: cache
          key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("libnode caches on push/PR/manual and skips only a publishing call", () => {
  const workflow = parse(
    readFileSync(new URL("../../.github/workflows/libnode-packs.yml", import.meta.url), "utf8"),
  ) as { jobs: { build: { steps: { uses?: string; if?: string }[] } } };
  const step = workflow.jobs.build.steps.find((entry) =>
    String(entry.uses ?? "").startsWith("actions/cache"),
  )!;
  expect(evaluate(step.if, {}, "push")).toBe(true);
  expect(evaluate(step.if, {}, "pull_request")).toBe(true);
  expect(evaluate(step.if, {}, "workflow_dispatch")).toBe(true);
  expect(evaluate(step.if, { cache: true }, "workflow_call")).toBe(true);
  expect(evaluate(step.if, { cache: false }, "workflow_call")).toBe(false);
  // The event name inside a called workflow is the caller's; the gate must
  // not depend on it.
  expect(evaluate(step.if, { cache: false }, "push")).toBe(false);
});

test("a reusable workflow reaching a cache only through a composite is followed", () => {
  const root = fixture({
    ".github/workflows/release.yml": `name: release
on: workflow_dispatch
jobs:
  build:
    uses: ./.github/workflows/reusable.yml
`,
    ".github/workflows/reusable.yml": `name: reusable
on:
  workflow_call:
    inputs:
      cache:
        type: boolean
        default: true
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: ./.github/actions/inner
        with:
          cache: \${{ inputs.cache }}
`,
    ".github/actions/inner/action.yml": `name: Inner
inputs:
  cache:
    default: "true"
runs:
  using: composite
  steps:
    - uses: actions/cache@v4
      if: inputs.cache != 'false'
      with:
        path: cache
        key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an undeclared cache input cannot gate a step", () => {
  const root = fixture({
    ".github/workflows/release.yml": WORKFLOW,
    ".github/actions/example/action.yml": `name: Example
runs:
  using: composite
  steps:
    - uses: actions/cache/restore@v4
      if: inputs.cache != 'false'
      with:
        path: cache
        key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("malformed YAML in a reached file is a clean failure", () => {
  const root = fixture({
    ".github/workflows/release.yml": WORKFLOW,
    ".github/actions/example/action.yml": "name: [unterminated\n",
  });
  try {
    const failures = checkPublishingCaches(root, ["release.yml"]);
    expect(failures.some((failure) => failure.includes("not valid YAML"))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a gate keyed on github.event_name is ungated inside a called workflow", () => {
  const root = fixture({
    ".github/workflows/release.yml": `name: release
on: workflow_dispatch
jobs:
  build:
    uses: ./.github/workflows/reusable.yml
    with:
      cache: false
`,
    ".github/workflows/reusable.yml": `name: reusable
on:
  workflow_call:
    inputs:
      cache:
        type: boolean
        default: true
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/cache@v4
        if: github.event_name != 'workflow_call' || inputs.cache != false
        with:
          path: cache
          key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("malformed YAML behind a cache-free intermediate fails", () => {
  const root = fixture({
    ".github/workflows/release.yml": WORKFLOW,
    ".github/actions/example/action.yml": `name: Example
runs:
  using: composite
  steps:
    - uses: ./.github/actions/inner
`,
    ".github/actions/inner/action.yml": "name: [unterminated\n",
  });
  try {
    const failures = checkPublishingCaches(root, ["release.yml"]);
    expect(failures.some((failure) => failure.includes("not valid YAML"))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a third-party action with a cache-like input fails unless allowlisted", () => {
  const root = fixture({
    ".github/workflows/release.yml": `name: release
on: workflow_dispatch
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: astral-sh/setup-uv@v5
        with:
          enable-cache: true
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
    CACHE_INPUT_ALLOWLIST.set(
      "astral-sh/setup-uv enable-cache",
      "the action verifies its own cache contents",
    );
    expect(checkPublishingCaches(root, ["release.yml"])).toEqual([]);
  } finally {
    CACHE_INPUT_ALLOWLIST.delete("astral-sh/setup-uv enable-cache");
    rmSync(root, { recursive: true, force: true });
  }
});

test("a remote reusable workflow fails unless allowlisted", () => {
  const specifier = "some-owner/some-repo/.github/workflows/x.yml@main";
  const root = fixture({
    ".github/workflows/release.yml": `name: release
on: workflow_dispatch
jobs:
  build:
    uses: ${specifier}
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
    REMOTE_WORKFLOW_ALLOWLIST.set(specifier, "reviewed external release workflow");
    expect(checkPublishingCaches(root, ["release.yml"])).toEqual([]);
  } finally {
    REMOTE_WORKFLOW_ALLOWLIST.delete(specifier);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a remote workflow behind a cache-free local wrapper fails", () => {
  const root = fixture({
    ".github/workflows/release.yml": `name: release
on: workflow_dispatch
jobs:
  build:
    uses: ./.github/workflows/wrapper.yml
`,
    ".github/workflows/wrapper.yml": `name: wrapper
on:
  workflow_call:
jobs:
  build:
    uses: some-owner/some-repo/.github/workflows/x.yml@main
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).not.toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a real inputs.cache if: passes", () => {
  const root = fixture({
    ".github/workflows/release.yml": WORKFLOW,
    ".github/actions/example/action.yml": `name: Example
inputs:
  cache:
    default: "true"
runs:
  using: composite
  steps:
    - uses: actions/cache/restore@v4
      if: inputs.cache != 'false'
      with:
        path: cache
        key: k
`,
  });
  try {
    expect(checkPublishingCaches(root, ["release.yml"])).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
