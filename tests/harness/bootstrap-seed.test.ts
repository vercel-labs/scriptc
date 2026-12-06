import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import {
  seedBuildEnvironment,
  seedCacheKey,
  seedInputDigest,
  verifyBootstrapSeed,
} from "../../scripts/bootstrap-seed.mjs";
import { completeSeedInputHashes } from "../../scripts/seed-inputs.mjs";

const repository = fileURLToPath(new URL("../../", import.meta.url));

test("bootstrap artifacts require a complete seed from the same lane and checkout-relative path", () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-seed-contract-"));
  try {
    // Metadata names the seed's directory relative to the checkout, so two tasks that restore the seed at the same
    // place in the tree agree on it without embedding an absolute path (or a commit).
    const metadata = {
      schema: 4,
      sanitize: true,
      directory: relative(repository, directory),
      inputs: completeSeedInputHashes(repository),
    };
    writeFileSync(join(directory, "bootstrap-seed.json"), JSON.stringify(metadata));
    expect(() => verifyBootstrapSeed(directory, true)).toThrow("missing");
    for (const path of [
      "distribution/bin/scriptc",
      "distribution/bin/scriptc.json",
      ".scriptc/distribution-seed/cli.ir.json",
      ".scriptc/distribution-seed/cli.ll",
      ".scriptc/distribution-seed/compiler.ffi.json",
    ]) {
      const file = join(directory, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "fixture");
    }
    expect(() => verifyBootstrapSeed(directory, true)).not.toThrow();
    expect(() => verifyBootstrapSeed(directory, false)).toThrow("identity");
    const stored = JSON.parse(readFileSync(join(directory, "bootstrap-seed.json"), "utf8"));
    expect(stored.directory).toBe(relative(repository, directory));
    expect(String(stored.directory).startsWith("/")).toBe(false);
    writeFileSync(
      join(directory, "bootstrap-seed.json"),
      JSON.stringify({ ...metadata, directory: "/different" }),
    );
    expect(() => verifyBootstrapSeed(directory, true)).toThrow("identity");
    // A seed built with different build or staging code is rejected, even at the same lane and directory.
    const inputs = metadata.inputs;
    const first = Object.keys(inputs)[0]!;
    writeFileSync(
      join(directory, "bootstrap-seed.json"),
      JSON.stringify({ ...metadata, inputs: { ...inputs, [first]: "0".repeat(64) } }),
    );
    expect(() => verifyBootstrapSeed(directory, true)).toThrow("build inputs");
    const fewer = { ...inputs };
    delete fewer[first];
    writeFileSync(
      join(directory, "bootstrap-seed.json"),
      JSON.stringify({ ...metadata, inputs: fewer }),
    );
    expect(() => verifyBootstrapSeed(directory, true)).toThrow("build inputs");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("seeds build without the function layout in both lanes, shared or not", () => {
  for (const sanitize of [false, true])
    expect(seedBuildEnvironment(sanitize)).toEqual({
      SCRIPTC_SAN: sanitize ? "1" : "",
      SCRIPTC_NATIVE_EMIT_IR: "1",
      SCRIPTC_NATIVE_OPTIMIZATION: sanitize ? "dev" : "release",
      SCRIPTC_NATIVE_LAYOUT: "",
    });
  // The bootstrap test builds its own seed when CI shares none.
  const driver = readFileSync(
    new URL("./self-hosting-native-driver.test.ts", import.meta.url),
    "utf8",
  );
  expect(driver).toContain("...seedBuildEnvironment(sanitize)");
});

test("CI restores each seed only into its matching instrumented bootstrap lane", () => {
  const workflow = load(
    readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        needs?: string | string[];
        env: Record<string, string>;
        steps: {
          uses?: string;
          if?: string;
          with?: Record<string, unknown>;
          env?: Record<string, string>;
          run?: string;
        }[];
      }
    >;
  };
  for (const flavor of ["plain", "san"] as const) {
    const seed = workflow.jobs[`bootstrap_seed_${flavor}`]!;
    const checks = workflow.jobs[`bootstrap_${flavor}`]!;
    const dependencies = Array.isArray(checks.needs) ? checks.needs : [checks.needs];
    expect(dependencies).toContain(`bootstrap_seed_${flavor}`);
    expect(
      seed.steps
        .filter((step) => step.uses === "./.github/actions/native-packages")
        .map((step) => step.with?.target),
    ).toEqual(["linux-x64-gnu", "wasm32-wasi"]);
    for (const step of checks.steps.filter(
      (step) => step.uses === "./.github/actions/native-packages",
    )) {
      expect(step.if).toBe("matrix.phase == 'commands'");
    }
    expect(seed.env.SCRIPTC_SAN).toBe(checks.env.SCRIPTC_SAN);
    expect(seed.env.SCRIPTC_SAN).toBe(flavor === "san" ? "1" : "");
    const prepare = seed.steps.find((step) => step.run === "node scripts/bootstrap-seed.mjs")!;
    const execute = checks.steps.find((step) =>
      step.run?.split("\n").includes("node scripts/ci-native-bootstrap.mjs"),
    )!;
    // The sanitized seed's build needs more memory than the runner has: swap backs it.
    const swap = seed.steps.findIndex((step) => step.run?.includes("swapon /mnt/swapfile"));
    if (flavor === "san") expect(swap).toBeLessThan(seed.steps.indexOf(prepare));
    else expect(swap).toBe(-1);
    expect(prepare.env?.SCRIPTC_BOOTSTRAP_SEED_DIRECTORY).toBe(
      "${{ runner.temp }}/native-bootstrap",
    );
    expect(execute.env?.SCRIPTC_BOOTSTRAP_SEED_DIRECTORY).toBe(
      prepare.env?.SCRIPTC_BOOTSTRAP_SEED_DIRECTORY,
    );
    // Runner paths are available in step contexts, not job-level env.
    for (const job of [seed, checks]) {
      expect(Object.values(job.env).some((value) => value.includes("runner."))).toBe(false);
    }
    // The actions are pinned to commits (tests/harness/ci-supply-chain.test.ts), so select them by name.
    const upload = seed.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"))!;
    const download = checks.steps.find((step) =>
      step.uses?.startsWith("actions/download-artifact@"),
    )!;
    expect(upload.with?.name).toBe(`bootstrap-seed-${flavor}-\${{ github.sha }}`);
    expect(download.with?.name).toBe(upload.with?.name);
    expect(upload.with?.["if-no-files-found"]).toBe("error");
  }
});

test("the seed identity covers the compiler, runtime and toolchain sources, not only the build scripts", () => {
  const inputs = completeSeedInputHashes(repository);
  // The seed's executable is the compiler compiled from these trees; an edit
  // to any of them changes what the seed is.
  for (const path of [
    "packages/compiler/src/native/cli.ts",
    "packages/runtime/src/scr_lib.c",
    "native/llvm-codegen/src/emit.cpp",
    "scripts/toolchain.sha256",
    ".node-version",
    "pnpm-lock.yaml",
    // The compiler build's TypeScript settings are inputs too.
    "tsconfig.base.json",
    "packages/compiler/tsconfig.json",
    "packages/cli/tsconfig.json",
    "pnpm-workspace.yaml",
  ])
    expect(Object.keys(inputs), path).toContain(path);
  // Build products are not inputs: the key is computed before they exist.
  for (const path of Object.keys(inputs))
    expect(path).not.toMatch(/(?:^|\/)(?:node_modules|dist|artifacts|bin|\.scriptc)\//);
  expect(seedInputDigest(repository, false)).toMatch(/^[0-9a-f]{64}$/);
});

test("a stale seed is rejected loudly when any compiler or runtime source differs", () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-seed-stale-"));
  try {
    const inputs = completeSeedInputHashes(repository);
    const metadata = {
      schema: 4,
      sanitize: false,
      directory: relative(repository, directory),
      inputs,
    };
    writeFileSync(join(directory, "bootstrap-seed.json"), JSON.stringify(metadata));
    for (const path of [
      "distribution/bin/scriptc",
      "distribution/bin/scriptc.json",
      ".scriptc/distribution-seed/cli.ir.json",
      ".scriptc/distribution-seed/cli.ll",
      ".scriptc/distribution-seed/compiler.ffi.json",
    ]) {
      const file = join(directory, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "fixture");
    }
    expect(() => verifyBootstrapSeed(directory, false)).not.toThrow();
    // One changed compiler byte makes the recorded seed stale.
    for (const path of [
      "packages/compiler/src/native/cli.ts",
      "packages/runtime/src/scr_lib.c",
      "packages/compiler/tsconfig.json",
      "tsconfig.base.json",
    ]) {
      writeFileSync(
        join(directory, "bootstrap-seed.json"),
        JSON.stringify({ ...metadata, inputs: { ...inputs, [path]: "0".repeat(64) } }),
      );
      expect(() => verifyBootstrapSeed(directory, false)).toThrow("build inputs");
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the seed cache key names the lane, runner image, directory and every input", () => {
  const directory = join(repository, ".scriptc-seed-key-fixture");
  const inputs = completeSeedInputHashes(repository);
  const env = { ImageOS: "ubuntu24", ImageVersion: "20251201.1.0" };
  const plain = seedCacheKey(directory, false, env);
  expect(plain).toMatch(/^bootstrap-seed-v1-plain-ubuntu24-20251201\.1\.0-[0-9a-f]{64}$/);
  expect(seedCacheKey(directory, false, env)).toBe(plain);
  expect(seedCacheKey(directory, true, env)).not.toBe(plain);
  expect(seedCacheKey(directory, false, { ...env, ImageVersion: "20251202.1.0" })).not.toBe(plain);
  const changed = { ...inputs };
  const first = Object.keys(changed)[0]!;
  changed[first] = "0".repeat(64);
  expect(seedInputDigest(directory, false, changed)).not.toBe(
    seedInputDigest(directory, false, inputs),
  );
});
