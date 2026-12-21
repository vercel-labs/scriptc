/* Host-loop library mode (profile_format 3): the embedder drives the pump.
 * P1 covers the lifecycle/ownership state machine, timers, immediates,
 * nextTicks, microtasks, async exports, the export-return checkpoint, and
 * clean shutdown/re-init of suspended fibers. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile, compileLibrary } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureRoot = join(repoRoot, "tests/library-mode");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests/host-loop");

async function buildLibrary(fixture: string): Promise<{ archive: string; outDir: string }> {
  const dir = join(fixtureRoot, fixture);
  const outDir = join(cacheDir, fixture);
  mkdirSync(outDir, { recursive: true });
  const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
    entry: string;
    emission: string;
  };
  profile.entry = join(dir, profile.entry);
  const profilePath = join(outDir, "profile.json");
  writeFileSync(profilePath, JSON.stringify(profile, null, 2));
  const result = await compileLibrary({ profilePath, outDir, sanitize: false });
  if (!result.ok) {
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  }
  return { archive: result.archivePath, outDir };
}

function buildProbe(fixture: string, archive: string, outDir: string, source = "probe.c"): string {
  const bin = join(outDir, source.replace(/\.c$/, ""));
  execFileSync("clang", [
    "-std=c11",
    "-pthread",
    join(fixtureRoot, fixture, source),
    archive,
    "-lm",
    "-o",
    bin,
  ]);
  return bin;
}

describe("host-loop library mode (P1)", () => {
  test("pump drives timers, immediates, ticks, microtasks, async exports, and re-init", async () => {
    const { archive, outDir } = await buildLibrary("host-loop-basic");
    const bin = buildProbe("host-loop-basic", archive, outDir);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(
      [
        "init:0",
        "phase-1",
        "start",
        "async:start",
        "tick",
        "microtask",
        "async:end",
        "timer",
        "phase-2",
        "immediate",
        "phase-3",
        "refresh:start",
        "refresh:end",
        "phase-4",
        "stuck:start",
        "after-shutdown",
        "reinit:0",
        "done",
        "",
      ].join("\n"),
    );
  });
});

interface FixtureProfile {
  profile_format?: number;
  host_loop?: unknown;
  exports?: unknown[];
  [key: string]: unknown;
}

/** Compile an in-memory fixture: entry source + profile. */
async function compileCase(
  source: string,
  profile: FixtureProfile,
): Promise<{ ok: boolean; diagnostics: { code: string; message: string }[] }> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-host-loop-case-"));
  writeFileSync(join(dir, "lib.ts"), source);
  const full = {
    profile_format: 3,
    name: "case",
    entry: "lib.ts",
    emission: "llvm",
    abi: {
      prefix: "hl_",
      init_symbol: "hl_init",
      sink_register_symbol: "hl_set_panic_sink",
      collect_symbol: null,
      result_reset_symbol: null,
    },
    host_loop: {
      init_symbol: "hl_loop_init",
      step_symbol: "hl_loop_step",
      next_deadline_symbol: "hl_loop_next_deadline",
      poll_fds_symbol: "hl_loop_poll_fds",
      shutdown_symbol: "hl_loop_shutdown",
    },
    exports: [{ export: "run", symbol: "hl_run", params: [], returns: "void" }],
    ...profile,
  };
  const profilePath = join(dir, "profile.json");
  writeFileSync(profilePath, JSON.stringify(full, null, 2));
  const result = await compileLibrary({
    profilePath,
    outDir: join(dir, "out"),
    sanitize: true, // source lane: no prebuilt host-loop pack needed
  });
  return result.ok
    ? { ok: true, diagnostics: [] }
    : {
        ok: false,
        diagnostics: result.diagnostics.map((d) => ({ code: d.code, message: d.message })),
      };
}

describe("host-loop profile and surface gates (P1)", () => {
  test("host_loop in profile_format 2 refuses SC4027", async () => {
    const result = await compileCase("export function run(): void {}\n", { profile_format: 2 });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toContain("SC4027");
  });

  test("a format-3 profile without host_loop keeps the async_free library", async () => {
    const result = await compileCase("export function run(): void { setTimeout(() => {}, 0); }\n", {
      host_loop: null,
    });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toContain("SC4005");
  });

  test("top-level await refuses SC4027 in a host-loop library", async () => {
    const result = await compileCase(
      "await Promise.resolve();\nexport function run(): void {}\n",
      {},
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toContain("SC4027");
  });

  test("async export must be Promise<void>", async () => {
    const result = await compileCase(
      "export async function run(): Promise<number> { return 1; }\n",
      {},
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toContain("SC4004");
  });

  test("fs/promises readFile is admitted by the P2 host-loop allowlist", async () => {
    const result = await compileCase(
      'import { readFile } from "node:fs/promises";\n' +
        "export async function run(): Promise<void> { await readFile('x'); }\n",
      {},
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test("a host-loop async void export and timers compile", async () => {
    const result = await compileCase(
      "export function run(): void { setTimeout(() => {}, 0); }\n" +
        "export async function tick(): Promise<void> { await null; }\n",
      {
        exports: [
          { export: "run", symbol: "hl_run", params: [], returns: "void" },
          { export: "tick", symbol: "hl_tick", params: [], returns: "void" },
        ],
      },
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

describe("host-loop zero cost for default libraries (P1)", () => {
  test("the misuse matrix returns its documented codes", async () => {
    const { archive, outDir } = await buildLibrary("host-loop-basic");
    const bin = buildProbe("host-loop-basic", archive, outDir, "probe-misuse.c");
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(
      [
        "before-init-step:-1",
        "before-init-deadline:-1",
        "init:0",
        "nan-budget:-6",
        "inf-budget:-6",
        "null-deadline:-6",
        "cap-with-null-buf:-6",
        "null-out-count:-6",
        "wrong-thread:-3",
        "shutdown:0",
        "shutdown-again:0",
        "after-shutdown-step:-2",
        "after-shutdown-deadline:-2",
        "reinit:0",
        "final-shutdown:0",
        "",
      ].join("\n"),
    );
  });

  test("an async_free library carries no scheduler or pump members", async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-host-loop-default-"));
    writeFileSync(
      join(dir, "lib.ts"),
      "export function add(a: number, b: number): number { return a + b; }\n",
    );
    const profilePath = join(dir, "profile.json");
    writeFileSync(
      profilePath,
      JSON.stringify({
        profile_format: 1,
        name: "default-cost",
        entry: "lib.ts",
        emission: "llvm",
        abi: {
          prefix: "zc_",
          init_symbol: "zc_init",
          sink_register_symbol: "zc_set_panic_sink",
          collect_symbol: null,
          result_reset_symbol: null,
        },
        exports: [{ export: "add", symbol: "zc_add", params: ["f64", "f64"], returns: "f64" }],
      }),
    );
    const result = await compileLibrary({ profilePath, outDir: join(dir, "out"), sanitize: false });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const members = execFileSync("ar", ["t", result.archivePath], { encoding: "utf8" });
    expect(members).not.toMatch(/scr_async/);
    expect(members).not.toMatch(/scr_host_loop/);
    const undef = execFileSync("nm", ["-u", result.archivePath], { encoding: "utf8" });
    expect(undef).not.toMatch(/scr_host_loop_/);
  });
});

describe("host-loop microtask faults (P1 fix)", () => {
  test("a queueMicrotask throw reaches the panic sink and poisons", async () => {
    const { archive, outDir } = await buildLibrary("host-loop-basic");
    const bin = buildProbe("host-loop-basic", archive, outDir, "probe-mic.c");
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stdout).toContain("SINK:");
    expect(run.stdout).toContain("micro boom");
    expect(run.stdout).not.toContain("NO-SINK");
    // The trap aborts after the sink returns.
    expect(run.status === 0 && run.signal === null).toBe(false);
  });
});

describe("host-loop work readiness (P1 fix)", () => {
  test("a worker job in flight leaves step(-1) idle (no spin) and wakes via the fd", async () => {
    const { archive, outDir } = await buildLibrary("host-loop-basic");
    const bin = buildProbe("host-loop-basic", archive, outDir, "probe-work.c");
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    const lines = (run.stdout as string).trim().split("\n");
    const value = (key: string): string => {
      const line = lines.find((l) => l.startsWith(`${key}:`));
      if (line === undefined) throw new Error(`missing ${key} in: ${run.stdout}`);
      return line.slice(key.length + 1);
    };
    expect(value("idle-step")).toBe("0");
    // The job sleeps 200 ms; step(-1) must return immediately, on both the
    // wall clock and process CPU time (a busy-spun turn loop would burn CPU).
    expect(Number(value("step-ms"))).toBeLessThan(100);
    expect(Number(value("cpu-ms"))).toBeLessThan(100);
    expect(value("deadline-status")).toBe("0");
    expect(value("deadline-ms")).toBe("-1");
    expect(value("fds")).toBe("1");
    expect(value("woke")).toBe("1");
    expect(value("after")).toBe("1");
  });
});

describe("host-loop dynamic promises (security hold)", () => {
  test("checked-dynamic promise reactions stay refused until reaction contexts are traced", async () => {
    const dir = join(fixtureRoot, "host-loop-dyn-promise");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hdp-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics.map((d) => d.code)).toContain("SC4005");
      expect(result.diagnostics.map((d) => d.message).join("\n")).toContain(
        "checked-dynamic async surface",
      );
    }
  });
});

describe("host-loop stack exhaustion (security fix)", () => {
  test("deep recursion in an async export throws Node's RangeError instead of leaving the fiber stack", async () => {
    const dir = join(fixtureRoot, "host-loop-stack-overflow");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hso-"));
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
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.signal).toBe(null);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(
      [
        "init:0",
        "caught:range",
        "message:Maximum call stack size exceeded",
        "after:100",
        "done",
        "",
      ].join("\n"),
    );
  });
});

describe("host-loop generator teardown (security fix)", () => {
  test("shutdown unwinds an abandoned suspended generator instead of resuming it as a fiber", async () => {
    const dir = join(fixtureRoot, "host-loop-generator-abandon");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hga-"));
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
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("done\n");
  });
});

describe("host-loop bytes return (security fix)", () => {
  test("a checkpoint transfer of the returned buffer cannot free the host's bytes", async () => {
    const dir = join(fixtureRoot, "host-loop-export-transfer");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-het-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({ profilePath, outDir, sanitize: false });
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
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("len:8 first:42 last:7\n");
  });
});

describe("host-loop sanitized archive dependencies", () => {
  test("the dynamic invoke unit links without a dynamic promise", async () => {
    const dir = join(fixtureRoot, "host-loop-dyn-invoke");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hdi-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    // The sanitized source lane is the archive shape that used to pull
    // scr_dyn_invoke.o without scr_async_dyn.o.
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
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("done\n");
  });

  test("a promise inspection links the checked-dynamic promise unit", async () => {
    const dir = join(fixtureRoot, "host-loop-inspect-promise");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hip-"));
    const profile = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(dir, profile.entry);
    const profilePath = join(outDir, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    // The inspection's scr_inspect.c arm reads a rejected promise's reason
    // through scr_async_dyn.c, which this archive shape used to omit.
    const result = await compileLibrary({ profilePath, outDir, sanitize: true });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const members = execFileSync("ar", ["t", result.archivePath], { encoding: "utf8" });
    expect(members).toMatch(/scr_async_dyn/);
    expect(members).toMatch(/scr_inspect/);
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
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(
      ["Promise { 7 }", "Promise { <rejected> 'boom' }", "done", ""].join("\n"),
    );
  });
});

describe("host-loop triple parity (P1)", () => {
  test("Node, the scriptc executable, and the host-loop library print the same ordering", async () => {
    const fixture = "host-loop-basic";
    const dir = join(fixtureRoot, fixture);
    const { archive, outDir } = await buildLibrary(fixture);
    const probe = buildProbe(fixture, archive, outDir);
    const probeRun = spawnSync(probe, [], { encoding: "utf8", timeout: 60_000 });
    expect(probeRun.status).toBe(0);
    const hostLines = (probeRun.stdout as string)
      .split("\n")
      .filter(
        (line) =>
          !/^(init:|reinit:|phase-|after-shutdown$|done$|stuck:start$)/.test(line) && line !== "",
      );

    const nodeRun = spawnSync("node", [join(dir, "main.ts")], {
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(nodeRun.status).toBe(0);
    const nodeLines = (nodeRun.stdout as string).split("\n").filter((line) => line !== "");
    expect(hostLines).toEqual(nodeLines);

    const exeDir = mkdtempSync(join(tmpdir(), "scriptc-host-loop-exe-"));
    const compiled = await compile(join(dir, "main.ts"), {
      outPath: join(exeDir, "program"),
      outDir: exeDir,
      backend: "llvm",
    });
    if (!compiled.ok) {
      throw new Error(compiled.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
    const exeRun = spawnSync(compiled.binaryPath, [], { encoding: "utf8", timeout: 60_000 });
    expect(exeRun.status).toBe(0);
    const exeLines = (exeRun.stdout as string).split("\n").filter((line) => line !== "");
    expect(exeLines).toEqual(nodeLines);
  });
});
