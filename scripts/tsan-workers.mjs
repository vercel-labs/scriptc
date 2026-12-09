#!/usr/bin/env node
// Builds every corpus program that uses worker threads with ThreadSanitizer and runs it. A data race that
// tests/harness/tsan.supp does not name fails the run.
//
// Usage: node scripts/tsan-workers.mjs [--pattern=<regex over program paths>] [--jobs=4] [--out=<dir>] [--list]
//
// `scriptc build --sanitize` is AddressSanitizer. This script puts a `clang` first on PATH that turns the same
// build into a ThreadSanitizer one: it replaces -fsanitize=address with -fsanitize=thread, and in the program's
// LLVM IR, whose functions carry `sanitize_address`, it writes `sanitize_thread`, so generated code is
// instrumented as well as the runtime. The runtime compiles from source under it with no change. Such a build is
// never cached (the compiler caches only for a direct clang driver), so each program costs a full sanitized
// build: about 50 s on 4 cores.
//
// The lane judges races only. A program's output and exit status are the differential suite's business; here a
// program fails when ThreadSanitizer reports, when it dies of a signal, or when it runs out of time.
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { programDefines } from "../tests/harness/define-directive.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const corpus = join(root, "tests", "corpus");
const suppressions = join(root, "tests", "harness", "tsan.supp");
/** The exit status ThreadSanitizer gives a process that reported a race. */
const raceStatus = 66;

/** The entry file's directive head: its first TWO lines, the window the
 * differential harness reads (differential.test.ts's directiveHead), so a
 * program can combine directives one per line. */
function directiveHead(file) {
  return readFileSync(file, "utf8").split("\n", 2);
}

/** The runtime packs answer `Intl` through ICU on Linux x64 (the pack builds
 * ICU) and on macOS arm64/x64, whose pack calls the ICU the release ships —
 * but only when that ICU's major is the one the runtime accepts (78, the
 * pack's data release). macOS 26 and 27 ship ICU 78.1; an older release
 * carries an older ICU, so its programs skip instead of failing at the
 * runtime's named refusal, exactly as differential.test.ts does. */
export const REQUIRED_ICU_MAJOR = 78;
const MACOS_ICU_MAJOR = { 26: 78, 27: 78 };
let hostMacosMajor;
function macosMajorVersion() {
  if (hostMacosMajor !== undefined) return hostMacosMajor;
  try {
    const major = Number.parseInt(
      execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(),
      10,
    );
    hostMacosMajor = Number.isInteger(major) ? major : null;
  } catch {
    hostMacosMajor = null;
  }
  return hostMacosMajor;
}
export function icuAvailable(
  platform = process.platform,
  arch = process.arch,
  macosMajor = undefined,
) {
  if (platform === "linux" && arch === "x64") return true;
  if (platform !== "darwin" || (arch !== "arm64" && arch !== "x64")) return false;
  const major = macosMajor === undefined ? macosMajorVersion() : macosMajor;
  return major !== null && MACOS_ICU_MAJOR[major] === REQUIRED_ICU_MAJOR;
}

/** Whether a corpus program's source asks for ICU through its directive
 * head. */
export function requiresIcu(source) {
  return /^\/\/ @requires-icu\s*$/m.test(source);
}

/** The `scriptc build` argv for a program, with the arguments its directive
 * head asks for: `--define` values (`// @define: process.env.NAME="value"`)
 * and `--optimization=speed` (`// @optimization: speed`), exactly as the
 * differential harness builds the same program. Without them a program that
 * reads a defined variable refuses at SC1090 instead of running. */
export function buildArguments(program, binary) {
  const head = directiveHead(program);
  const args = [
    join(root, "packages", "cli", "dist", "main.js"),
    "build",
    program,
    "--sanitize",
    "-o",
    binary,
  ];
  const defines = programDefines(head);
  if (defines !== null) {
    for (const [name, value] of Object.entries(defines.define)) {
      args.push(`--define=${name}=${JSON.stringify(value)}`);
    }
  }
  if (head.some((line) => /^\/\/ @optimization:\s*speed\s*$/.test(line))) {
    args.push("--optimization=speed");
  }
  return args;
}

/** Corpus programs that import worker_threads and need nothing this lane does not provide. */
export function workerPrograms() {
  const programs = [];
  for (const entry of readdirSync(corpus).sort()) {
    const path = join(corpus, entry);
    const file = statSync(path).isDirectory() ? join(path, "main.ts") : path;
    if (!file.endsWith(".ts") || !existsSync(file)) continue;
    const source = readFileSync(file, "utf8");
    if (!/["'](?:node:)?worker_threads["']/.test(source)) continue;
    // A Node island program loads Node from a libnode pack, which is not built with ThreadSanitizer.
    if (/^\/\/ @requires-libnode\s*$/m.test(source)) continue;
    // ICU forms refuse at SC3002 where the runtime pack has no ICU.
    if (requiresIcu(source) && !icuAvailable()) continue;
    // WebAssembly traps (an out-of-bounds access, a stack overflow) arrive as signals unless the runtime is
    // built for AddressSanitizer, which checks explicitly (SCR_WASM_ASAN in scr_wasm.c). ThreadSanitizer's own
    // handler reports such a signal as fatal.
    if (/\bWebAssembly\b/.test(source)) continue;
    programs.push(file);
  }
  return programs;
}

/** The text of the `clang` that stands in front of the real one. */
export function shimSource(real) {
  return `#!/bin/sh
# Written by scripts/tsan-workers.mjs: the sanitized build's clang, with ThreadSanitizer for AddressSanitizer.
copies=""
n=0
for a in "$@"; do
  n=$((n + 1))
  case "$a" in
    -fsanitize=address) a=-fsanitize=thread ;;
    *.ll)
      if [ -f "$a" ] && grep -q sanitize_address "$a"; then
        copy="\${TMPDIR:-/tmp}/scriptc-tsan-$$-$n.ll"
        sed 's/sanitize_address/sanitize_thread/g' "$a" > "$copy"
        copies="$copies $copy"
        a=$copy
      fi ;;
  esac
  set -- "$@" "$a"
  shift
done
"${real}" "$@"
status=$?
[ -n "$copies" ] && rm -f $copies
exit $status
`;
}

function toolchain(out) {
  const directory = join(out, "toolchain");
  const real = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((entry) => entry !== "" && resolve(entry) !== directory)
    .map((entry) => join(entry, "clang"))
    .find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
  if (real === undefined) throw new Error("clang is not on PATH; sanitized builds need it");
  mkdirSync(directory, { recursive: true });
  const shim = join(directory, "clang");
  writeFileSync(shim, shimSource(real));
  chmodSync(shim, 0o755);
  return directory;
}

function run(command, args, { env, timeout }) {
  return new Promise((done) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeout);
    child.stderr.on("data", (data) => {
      stderr = (stderr + data).slice(-262144);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ status: null, signal: null, timedOut, stderr: String(error) });
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      done({ status, signal, timedOut, stderr });
    });
  });
}

/** What a finished run means: null when it is fine, otherwise the reason it fails. */
export function verdict({ status, signal, timedOut, stderr }) {
  if (timedOut) return "ran out of time";
  if (stderr.includes("WARNING: ThreadSanitizer") || status === raceStatus) {
    const summaries = [...stderr.matchAll(/^SUMMARY: ThreadSanitizer: (.*)$/gm)].map(
      (match) => match[1],
    );
    return `ThreadSanitizer: ${[...new Set(summaries)].join("; ") || "report"}`;
  }
  if (signal !== null) return `killed by ${signal}`;
  return null;
}

async function main() {
  const options = {
    pattern: null,
    jobs: Math.min(4, availableParallelism()),
    out: null,
    list: false,
  };
  for (const argument of process.argv.slice(2)) {
    const [name, value] = argument.split(/=(.*)/s);
    if (name === "--pattern") options.pattern = new RegExp(value);
    else if (name === "--jobs") options.jobs = Math.max(1, Number(value));
    else if (name === "--out") options.out = resolve(value);
    else if (name === "--list") options.list = true;
    else throw new Error(`unknown option ${argument}`);
  }
  const out = options.out ?? join(root, "node_modules", ".cache", "scriptc-tsan");
  const programs = workerPrograms().filter(
    (program) => options.pattern === null || options.pattern.test(relative(root, program)),
  );
  if (options.list) {
    for (const program of programs) console.log(relative(root, program));
    return 0;
  }
  mkdirSync(out, { recursive: true });
  const buildEnv = { ...process.env, PATH: `${toolchain(out)}${delimiter}${process.env.PATH}` };
  const runEnv = {
    ...process.env,
    TSAN_OPTIONS: `suppressions=${suppressions}:halt_on_error=0:exitcode=${raceStatus}:print_suppressions=0`,
  };
  const failures = [];
  const queue = programs.map((program, index) => ({ program, index }));
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      const name = relative(root, item.program);
      const binary = join(out, `program-${item.index}`);
      const build = await run(process.execPath, buildArguments(item.program, binary), {
        env: buildEnv,
        timeout: 900_000,
      });
      let reason = build.status === 0 ? null : `build failed\n${build.stderr.slice(-4000)}`;
      if (reason === null) {
        const result = await run(binary, [], { env: runEnv, timeout: 300_000 });
        reason = verdict(result);
        if (reason !== null) reason += `\n${result.stderr.slice(-8000)}`;
        rmSync(binary, { force: true });
      }
      if (reason === null) console.log(`ok    ${name}`);
      else {
        console.log(`FAIL  ${name}: ${reason.split("\n")[0]}`);
        failures.push({ name, reason });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.jobs, queue.length) }, worker));
  for (const failure of failures) console.error(`\n== ${failure.name}\n${failure.reason}`);
  console.log(`\n${programs.length - failures.length} of ${programs.length} worker programs clean`);
  return failures.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (status) => process.exit(status),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
