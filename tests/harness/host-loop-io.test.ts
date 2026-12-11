/* Host-loop P2 (host-loop-io): the raw-syscall off-thread fs/promises job
 * layer. Covers the ten v1 operations, async callback rejection, non-
 * blocking concurrency, executable parity, and zero cost when unused. */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdtempSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile, compileLibrary } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureRoot = join(repoRoot, "tests/library-mode");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests/host-loop-io");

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

describe("host-loop fs/promises (P2)", () => {
  test("the ten off-thread operations and a blocked FIFO read run on the pump", async () => {
    const { archive, outDir } = await buildLibrary("host-loop-io");
    const bin = buildProbe("host-loop-io", archive, outDir);
    const run = spawnSync(bin, [], { encoding: "utf8", timeout: 120_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(
      [
        "wrote",
        "read:hello",
        "size:5",
        "bytes:5",
        "mkdir-existing",
        "names:a.txt,c.txt,sub",
        "real:true",
        "removed",
        "rename-over:true",
        "rename-dir:true",
        "mkdir-symlink",
        "prepared",
        "timer",
        "big:67108864",
        "missing:true",
        "missing-rm:lstat",
        "exclusive:true",
        "eisdir:SystemError:ERR_FS_EISDIR",
        "bad-retries:true",
        "bad-retries-high:true",
        "bad-delay:true",
        "bad-delay-high:true",
        "untouched:true",
        "bad-rm-path:true",
        "write-mode:0",
        "mkdir-mode:0",
        "bad-write-mode--1:true",
        "bad-write-mode-1.5:true",
        "bad-write-mode-NaN:true",
        "bad-write-mode-kept:true",
        "surrogate:true",
        "empty:true",
        "copy-mode:true",
        "copy-fresh-mode:true",
        "bad-copy-mode:true",
        "bad-copy-mode-kept:true",
        "copy-frac75:true",
        "copy-frac-neg05:true",
        "copy-frac-neg09:true",
        "copy-large:true",
        existsSync("/dev/shm") ? "clone-force:true" : "clone-force:skip",
        "before",
        "timer",
        "fifo:1",
        "wrote",
        "read:hello",
        "size:5",
        "bytes:5",
        "mkdir-existing",
        "names:a.txt,c.txt,sub",
        "real:true",
        "removed",
        "rename-over:true",
        "rename-dir:true",
        "renamed",
        "copy:true",
        "done",
        "",
      ].join("\n"),
    );
  });

  test("Node and the scriptc executable print the same fs/promises results", async () => {
    const dir = join(fixtureRoot, "host-loop-io");
    const nodeRun = spawnSync("node", [join(dir, "main.ts")], {
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(nodeRun.status).toBe(0);
    const nodeLines = (nodeRun.stdout as string)
      .split("\n")
      .filter((line) => line !== "" && line !== "timer");

    const exeDir = mkdtempSync(join(tmpdir(), "scriptc-hio-exe-"));
    const compiled = await compile(join(dir, "main.ts"), {
      outPath: join(exeDir, "program"),
      outDir: exeDir,
      backend: "llvm",
    });
    if (!compiled.ok)
      throw new Error(compiled.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const exeRun = spawnSync(compiled.binaryPath, [], { encoding: "utf8", timeout: 120_000 });
    expect(exeRun.status).toBe(0);
    const exeLines = (exeRun.stdout as string)
      .split("\n")
      .filter((line) => line !== "" && line !== "timer");
    expect(exeLines).toEqual(nodeLines);
  });

  test("deferred fs/promises and callback forms stay SC4005", async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-hio-refuse-"));
    writeFileSync(
      join(dir, "lib.ts"),
      'import { open } from "node:fs/promises";\n' +
        'import { readFile } from "node:fs";\n' +
        "export async function run(): Promise<void> { await open('x'); }\n" +
        "export function cb(): void { readFile('x', () => {}); }\n",
    );
    const profilePath = join(dir, "profile.json");
    writeFileSync(
      profilePath,
      JSON.stringify({
        profile_format: 3,
        name: "refuse",
        entry: "lib.ts",
        emission: "llvm",
        abi: {
          prefix: "rf_",
          init_symbol: "rf_init",
          sink_register_symbol: "rf_sink",
          collect_symbol: null,
          result_reset_symbol: null,
        },
        host_loop: {
          init_symbol: "rf_loop_init",
          step_symbol: "rf_step",
          next_deadline_symbol: "rf_next",
          poll_fds_symbol: "rf_poll",
          shutdown_symbol: "rf_shutdown",
        },
        exports: [
          { export: "run", symbol: "rf_run", params: [], returns: "void" },
          { export: "cb", symbol: "rf_cb", params: [], returns: "void" },
        ],
      }),
    );
    const result = await compileLibrary({ profilePath, outDir: join(dir, "out"), sanitize: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const codes = result.diagnostics.map((d) => d.code);
      expect(codes).toContain("SC4005");
    }
  });

  test("synchronous fsp variants are refused in a host-loop library", async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-hio-sync-"));
    writeFileSync(
      join(dir, "lib.ts"),
      'import { writeFile } from "node:fs/promises";\n' +
        "function opaque(value: unknown): any { return value; }\n" +
        "export function run(): void { void writeFile('x', opaque(1)); }\n",
    );
    const profilePath = join(dir, "profile.json");
    writeFileSync(
      profilePath,
      JSON.stringify({
        profile_format: 3,
        name: "refuse-sync",
        entry: "lib.ts",
        emission: "llvm",
        abi: {
          prefix: "rs_",
          init_symbol: "rs_init",
          sink_register_symbol: "rs_sink",
          collect_symbol: null,
          result_reset_symbol: null,
        },
        host_loop: {
          init_symbol: "rs_loop_init",
          step_symbol: "rs_step",
          next_deadline_symbol: "rs_next",
          poll_fds_symbol: "rs_poll",
          shutdown_symbol: "rs_shutdown",
        },
        exports: [{ export: "run", symbol: "rs_run", params: [], returns: "void" }],
      }),
    );
    const result = await compileLibrary({ profilePath, outDir: join(dir, "out"), sanitize: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.diagnostics.map((d) => d.code)).toContain("SC4005");
  });

  test("an executable without fs/promises links no fsp job layer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-hio-cost-"));
    writeFileSync(join(dir, "main.ts"), "console.log('plain');\n");
    const compiled = await compile(join(dir, "main.ts"), {
      outPath: join(dir, "program"),
      outDir: dir,
      backend: "llvm",
    });
    if (!compiled.ok)
      throw new Error(compiled.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const symbols = execFileSync("nm", [compiled.binaryPath], { encoding: "utf8" });
    expect(symbols).not.toMatch(/scr_fsp_async|scr_fsp_read_file/);
  });

  test("a host-loop library without fs/promises carries no fsp job layer", async () => {
    const { archive } = await buildLibrary("host-loop-basic");
    const members = execFileSync("ar", ["t", archive], { encoding: "utf8" });
    expect(members).not.toMatch(/scr_fsp_async/);
  });
});

describe("host-loop fs/promises thread instances (P2)", () => {
  test("a sibling's loop_shutdown does not join the shared pool under another instance", async () => {
    const dir = join(fixtureRoot, "host-loop-io-threaded");
    const outDir = join(cacheDir, "threaded");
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
      "-pthread",
      join(dir, "probe.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    // A fixed name under the temporary directory lets another local user
    // plant a symlink that the probe's writes would follow. Each run gets a
    // private TMPDIR, so the planted link and the probe's directories live
    // in one unique directory this test created and can remove whole.
    const sandbox = mkdtempSync(join(tmpdir(), "scriptc-hio-tmp-"));
    const planted = join(sandbox, "scriptc-ht-a");
    const victimDir = mkdtempSync(join(tmpdir(), "scriptc-hio-victim-"));
    const victim = join(victimDir, "a.txt");
    writeFileSync(victim, "victim");
    symlinkSync(victimDir, planted);
    let run;
    try {
      run = spawnSync(bin, [], {
        encoding: "utf8",
        timeout: 180_000,
        env: { ...process.env, TMPDIR: sandbox },
      });
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
    expect(readFileSync(victim, "utf8")).toBe("victim");
    rmSync(victimDir, { recursive: true, force: true });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("a:0\nb:0\ndone\n");
  });

  test("owner registration waits out a last-owner pool join", async () => {
    const dir = join(fixtureRoot, "host-loop-io-threaded");
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-hio-race-"));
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
    const bin = join(outDir, "probe-race");
    execFileSync("clang", [
      "-std=c11",
      "-fsanitize=address",
      "-g",
      "-pthread",
      join(dir, "probe-race.c"),
      result.archivePath,
      "-lm",
      "-o",
      bin,
    ]);
    // Same predictable-name hazard for the race probe's per-thread dirs,
    // contained in this run's private TMPDIR.
    const sandbox = mkdtempSync(join(tmpdir(), "scriptc-hio-race-tmp-"));
    const planted = join(sandbox, "scriptc-race-0");
    const victimDir = mkdtempSync(join(tmpdir(), "scriptc-hio-race-victim-"));
    const victim = join(victimDir, "one.txt");
    writeFileSync(victim, "victim");
    symlinkSync(victimDir, planted);
    let run;
    try {
      run = spawnSync(bin, [], {
        encoding: "utf8",
        timeout: 240_000,
        env: { ...process.env, TMPDIR: sandbox },
      });
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
    expect(readFileSync(victim, "utf8")).toBe("victim");
    rmSync(victimDir, { recursive: true, force: true });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("t0:0\nt1:0\nt2:0\nt3:0\nt4:0\nt5:0\ndone\n");
  });
});
