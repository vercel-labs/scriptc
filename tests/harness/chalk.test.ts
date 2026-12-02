/* chalk compiled from its built-in implementation (tests/fixtures/npm/cases/
 * chalk5 and chalk6): the program runs under Node with the real package and
 * as a native binary with each color-detection input supports-color reads —
 * FORCE_COLOR values, the --color/--no-color flags, NO_COLOR, and a real
 * TTY — and stdout, stderr and the exit status must match byte for byte.
 * npm.test.ts runs the same cases once in the harness's own environment.
 *
 * The TTY cases need Linux's util-linux `script` (or the BSD twin), which
 * gives the child a pseudo-terminal; they are skipped where it is absent. */
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function run(
  cmd: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<RunResult> {
  try {
    const pending = execFileAsync(cmd, args, { cwd, env, encoding: "utf8" });
    pending.child.stdin?.end();
    const { stdout, stderr } = await pending;
    return { stdout, stderr, exitCode: 0 };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: string; stderr?: string };
    if (typeof e.stdout !== "string" || typeof e.stderr !== "string") throw err;
    return {
      stdout: e.stdout,
      stderr: e.stderr,
      exitCode: typeof e.code === "number" ? e.code : -1,
    };
  }
}

/** The harness environment without the color inputs, plus `over`. */
function colorEnv(over: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [
    "FORCE_COLOR",
    "NO_COLOR",
    "NODE_DISABLE_COLORS",
    "CI",
    "CI_NAME",
    "TF_BUILD",
    "AGENT_NAME",
    "TEAMCITY_VERSION",
    "COLORTERM",
    "TERM",
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
  ])
    delete env[name];
  for (const [name, value] of Object.entries(over)) if (value !== undefined) env[name] = value;
  return env;
}

function shellQuote(value: string): string {
  return `'${value.split("'").join("'\\''")}'`;
}

/** Linux's util-linux `script`, which gives the child a pseudo-terminal
 * where both output streams are a TTY (as a real terminal makes them). */
const hasScript = process.platform === "linux" && spawnSync("script", ["--version"]).status === 0;

/** Runs `cmd args` on a pseudo-terminal, merging both output streams there
 * as a real terminal does. */
async function runOnTty(
  cmd: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<RunResult> {
  const command = [cmd, ...args].map(shellQuote).join(" ");
  try {
    const pending = execFileAsync("script", ["-qec", command, "/dev/null"], {
      cwd,
      env,
      encoding: "utf8",
    });
    pending.child.stdin?.end();
    const { stdout, stderr } = await pending;
    return { stdout, stderr, exitCode: 0 };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: string; stderr?: string; message?: string };
    if (typeof e.stdout !== "string" || typeof e.stderr !== "string") throw err;
    return {
      stdout: e.stdout,
      stderr: e.stderr,
      exitCode: typeof e.code === "number" ? e.code : -1,
    };
  }
}

interface Case {
  name: string;
  env: Record<string, string | undefined>;
  argv: string[];
  tty?: boolean;
}

function envCases(): Case[] {
  const cases: Case[] = [
    { name: "FORCE_COLOR unset", env: {}, argv: [] },
    ...["0", "1", "2", "3", "true", "false", ""].map((force) => ({
      name: `FORCE_COLOR=${JSON.stringify(force)}`,
      env: { FORCE_COLOR: force },
      argv: [],
    })),
    ...[
      ["--no-color"],
      ["--color"],
      ["--color=256"],
      ["--color=16m"],
      ["--color", "--", "--no-color"],
    ].map((argv) => ({ name: argv.join(" "), env: {}, argv })),
    { name: "FORCE_COLOR=3 --no-color", env: { FORCE_COLOR: "3" }, argv: ["--no-color"] },
    { name: "NO_COLOR=1", env: { NO_COLOR: "1" }, argv: [] },
    { name: "NO_COLOR empty", env: { NO_COLOR: "" }, argv: [] },
    { name: "NO_COLOR=1 FORCE_COLOR=2", env: { NO_COLOR: "1", FORCE_COLOR: "2" }, argv: [] },
    { name: "NO_COLOR=1 --color", env: { NO_COLOR: "1" }, argv: ["--color"] },
    { name: "TERM=dumb", env: { TERM: "dumb" }, argv: [] },
    { name: "CI=1", env: { CI: "1" }, argv: [] },
    { name: "CI=1 GITHUB_ACTIONS=1", env: { CI: "1", GITHUB_ACTIONS: "1" }, argv: [] },
  ];
  // A pseudo-terminal makes isatty(1)/isatty(2) true, so the level comes
  // from TERM/COLORTERM/FORCE_COLOR instead of a piped stdout.
  const ttyEnvs: Record<string, string | undefined>[] = [
    { TERM: "xterm-256color" },
    { TERM: "xterm-256color", COLORTERM: "truecolor" },
    { TERM: "xterm-256color", FORCE_COLOR: "2" },
    { TERM: "dumb" },
    { TERM: "xterm-256color", NO_COLOR: "1" },
    { TERM: "xterm-256color", NO_COLOR: "1", FORCE_COLOR: "1" },
  ];
  for (const env of ttyEnvs) {
    const name = Object.entries(env)
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join(" ");
    cases.push({ name: `tty ${name}`, env, argv: [], tty: true });
  }
  return cases;
}

const fixtures = [
  { name: "chalk 5", dir: join(repoRoot, "tests/fixtures/npm/cases/chalk5") },
  { name: "chalk 6", dir: join(repoRoot, "tests/fixtures/npm/cases/chalk6") },
];

const binaries = new Map<string, string>();

beforeAll(async () => {
  for (const fixture of fixtures) {
    const entry = join(fixture.dir, "main.ts");
    const outDir = join(
      repoRoot,
      "node_modules/.cache/scriptc-tests",
      fixture.dir.split("/").at(-1)!,
    );
    mkdirSync(outDir, { recursive: true });
    const result = await compile(entry, { outPath: join(outDir, "program"), outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    binaries.set(fixture.name, result.binaryPath);
  }
}, 600_000);

describe.each(fixtures)("$name color detection matches Node", (fixture) => {
  const entry = join(fixture.dir, "main.ts");
  for (const c of envCases()) {
    test.skipIf(c.tty === true && !hasScript)(
      c.name,
      async () => {
        const env = colorEnv(c.env);
        const binary = binaries.get(fixture.name)!;
        const [node, native] = c.tty
          ? [
              await runOnTty(process.execPath, [entry, ...c.argv], fixture.dir, env),
              await runOnTty(binary, c.argv, fixture.dir, env),
            ]
          : [
              await run(process.execPath, [entry, ...c.argv], fixture.dir, env),
              await run(binary, c.argv, fixture.dir, env),
            ];
        expect(native.stdout).toBe(node.stdout);
        if (!c.tty) expect(native.stderr).toBe(node.stderr);
        expect(native.exitCode).toBe(node.exitCode);
      },
      120_000,
    );
  }
});
