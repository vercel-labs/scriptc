/* A publishing workflow must not restore or save a cache. A workflow_dispatch
 * run on main with an unmerged ref saves its caches under main, so a publish
 * run could ship whatever that cache held. scripts/check-publishing-caches.mjs
 * walks the publishing workflows, the composite actions and the reusable
 * workflows they use, and fails on an ungated cache. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkPublishingCaches } from "../../scripts/check-publishing-caches.mjs";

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
