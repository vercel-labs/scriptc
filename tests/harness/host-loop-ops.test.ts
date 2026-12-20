/* Host operations (P3): the embedder settles, rejects, or cancels compiled
 * async tasks through the profile-named symbols; orchestration stays
 * ordinary async code and matches Node. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compileLibrary } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureRoot = join(repoRoot, "tests/library-mode");

async function compileCase(
  source: string,
  withHostLoop = true,
  callbacks?: { name: string; params: string[]; returns: string }[],
  operation = "clipboard.read",
) {
  const dir = mkdtempSync(join(repoRoot, "node_modules/.cache/scriptc-tests", "hlo-case-"));
  writeFileSync(join(dir, "lib.ts"), source);
  const profile = {
    profile_format: 3,
    name: "case",
    entry: "lib.ts",
    emission: "llvm",
    abi: {
      prefix: "hlo_",
      init_symbol: "hlo_init",
      sink_register_symbol: "hlo_sink",
      collect_symbol: null,
      result_reset_symbol: null,
      callback_register_symbol: "hlo_set_callback",
    },
    ...(withHostLoop
      ? {
          host_loop: {
            init_symbol: "hlo_loop_init",
            step_symbol: "hlo_step",
            next_deadline_symbol: "hlo_next",
            poll_fds_symbol: "hlo_poll",
            shutdown_symbol: "hlo_shutdown",
            op_resolve_symbol: "hlo_resolve",
            op_reject_symbol: "hlo_reject",
            op_cancel_symbol: "hlo_cancel",
          },
        }
      : {}),
    ...(callbacks === undefined ? {} : { callbacks }),
    host_operations: [{ name: operation }],
    exports: [{ export: "run", symbol: "hlo_run", params: [], returns: "void" }],
  };
  const profilePath = join(dir, "profile.json");
  writeFileSync(profilePath, JSON.stringify(profile, null, 2));
  return compileLibrary({ profilePath, outDir: join(dir, "out"), sanitize: true });
}

describe("host operations (P3) gating", () => {
  test("host_operations requires a host_loop and a literal declared name", async () => {
    const outside = await compileCase("export function run(): void {}\n", false);
    expect(outside.ok).toBe(false);
    if (!outside.ok) expect(outside.diagnostics.map((d) => d.code)).toContain("SC4027");

    const dynamicName = await compileCase(
      'import { hostOperation } from "@scriptc/experimental";\n' +
        'export function run(): void { const name: string = "x"; void hostOperation(name); }\n',
    );
    expect(dynamicName.ok).toBe(false);
    if (!dynamicName.ok) expect(dynamicName.diagnostics.map((d) => d.code)).toContain("SC4027");

    const undeclared = await compileCase(
      'import { hostOperation } from "@scriptc/experimental";\n' +
        'export function run(): void { void hostOperation("nope"); }\n',
    );
    expect(undeclared.ok).toBe(false);
    if (!undeclared.ok) expect(undeclared.diagnostics.map((d) => d.code)).toContain("SC4027");

    const harnessHook = await compileCase(
      'import { setHostOperationHandler } from "@scriptc/experimental";\n' +
        "export function run(): void { setHostOperationHandler('clipboard.read', null); }\n",
    );
    expect(harnessHook.ok).toBe(false);
    if (!harnessHook.ok) expect(harnessHook.diagnostics.map((d) => d.code)).toContain("SC4027");

    // One registration symbol carries both kinds; the callback would win
    // the name and the operation would have no dispatch installed.
    const collision = await compileCase(
      "export function run(): void {}\n",
      true,
      [{ name: "emitChunk", params: [], returns: "void" }],
      "emitChunk",
    );
    expect(collision.ok).toBe(false);
    if (!collision.ok) {
      expect(collision.diagnostics[0]?.message).toContain("also a callback channel name");
    }

    // Operation names reach generated LLVM (a comment and a private
    // constant), so the profile keeps them to dot-separated identifiers.
    for (const badName of ['bad"name', "bad\nname", "bad@name", "bad name"]) {
      const invalid = await compileCase(
        "export function run(): void {}\n",
        true,
        undefined,
        badName,
      );
      expect(invalid.ok, badName).toBe(false);
      if (!invalid.ok) {
        expect(invalid.diagnostics[0]?.message).toContain("not a valid operation name");
      }
    }
  });
});

describe("host operations callback depth (P3 fix)", () => {
  test("dispatch cannot re-enter an ordinary library export before its promise returns", async () => {
    const dir = join(fixtureRoot, "host-loop-ops");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-reentry-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-reentry");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      join(dir, "probe-reentry.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.signal).toBe("SIGABRT");
    expect(run.stderr).toContain("SC4026");
    expect(run.stderr).toContain("hlo_drain");
  });
});

describe("host operations (P3)", () => {
  test("out-of-order resolve, synchronous resolve, reject, and cancel through the pump match Node", async () => {
    const dir = join(fixtureRoot, "host-loop-ops");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-"));
    mkdirSync(outDir, { recursive: true });
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      join(dir, "probe.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const probe = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(probe.stderr).toBe("");
    expect(probe.status).toBe(0);

    const node = spawnSync("node", [join(dir, "main.ts")], { encoding: "utf8", timeout: 60_000 });
    expect(node.status).toBe(0);
    const nodeLines = (node.stdout as string).split("\n").filter((line) => line !== "");
    const probeLines = (probe.stdout as string)
      .split("\n")
      .filter((line) => line !== "" && line !== "done");
    expect(probeLines).toEqual(nodeLines);
    expect(probeLines).toEqual(["start", "a:7,1", "b:1", "rejected:Error: nope", "cancelled:true"]);
  });
});

describe("host operations drain order (P3 fix)", () => {
  test("same-checkpoint settlements run in the host's completion order", async () => {
    const dir = join(fixtureRoot, "host-loop-ops");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-order-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-order");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      join(dir, "probe-order.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("b:2\na:1\n");
  });
});

describe("host operations thread-instance isolation (P3 security)", () => {
  test("registrations stay per instance while settlement is shared", async () => {
    const dir = join(fixtureRoot, "host-loop-ops-threaded");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-iso-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      "-pthread",
      join(dir, "probe.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 240_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("t0:0\nt1:0\nt2:0\nt3:0\nt4:0\nt5:0\ndone\n");
  });

  test("a full instance budget rejects catchably instead of trapping", async () => {
    const dir = join(fixtureRoot, "host-loop-ops-threaded");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-full-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-overflow");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      join(dir, "probe-overflow.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("overflow:1\n");
  });

  test("a poisoned instance releases its reserved host-operation capacity", async () => {
    const dir = join(fixtureRoot, "host-loop-ops-threaded");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-poison-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-poison-budget");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      "-pthread",
      join(dir, "probe-poison-budget.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 120_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("capacity:1\n");
  });

  test("a promise-allocation trap does not leave the registry lock held", async () => {
    const dir = join(fixtureRoot, "host-loop-ops-threaded");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-oom-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-alloc-fail");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      join(dir, "probe-alloc-fail.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("lockfree:1\n");
  });

  test("the allocation-failure hook is per-thread", async () => {
    const dir = join(fixtureRoot, "host-loop-ops-threaded");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-hook-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-hook-thread");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      "-pthread",
      join(dir, "probe-hook-thread.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("hook:1\n");
  });

  test("a wake setup failure rejects hostOperation without dispatching", async () => {
    const dir = join(fixtureRoot, "host-loop-ops-threaded");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-wake-fail-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-wake-fail");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      join(dir, "probe-wake-fail.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("first=0,0,0 second=1,1,1\n");
  });

  test("the completion wake is drained so a poll host blocks again", async () => {
    const dir = join(fixtureRoot, "host-loop-ops");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hlo-wake-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-wake");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      join(dir, "probe-wake.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("readable:0\n");
  });
});

describe("host operations (P3) cross-thread settle", () => {
  test("a foreign thread settles a handle while the owner pumps", async () => {
    const dir = join(fixtureRoot, "host-loop-ops");
    const outDir = mkdtempSync(join(repoRoot, "node_modules/.cache/scriptc-tests", "hlo-th-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-thread");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      "-pthread",
      join(dir, "probe-thread.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect((run.stdout as string).split("\n").filter((l) => l !== "")).toEqual([
      "start",
      "a:7,1",
      "b:1",
      "rejected:Error: nope",
      "cancelled:true",
      "done",
    ]);
  });
});

describe("host operations misuse fuzz (P4)", () => {
  test("randomized pump and handle calls return documented codes without crashing", async () => {
    const dir = join(fixtureRoot, "host-loop-ops");
    const outDir = mkdtempSync(join(repoRoot, "node_modules/.cache/scriptc-tests", "hlo-fuzz-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const bin = join(outDir, "probe-fuzz");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      join(dir, "probe-fuzz.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 120_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("bad:0\n");
  });
});
