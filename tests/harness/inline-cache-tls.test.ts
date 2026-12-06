/* A worker executable's inline-cache records are heap storage behind one
 * thread_local pointer per source file, not static TLS (js-ic.ts table mode).
 * The loader reserves an executable's static TLS block at the top of every
 * thread's stack, so the old one-record-per-site layout put a big program's
 * whole cache there: Sona's 81,411 dynamic-tier sites were 13.7 MiB of .tbss,
 * and every Sona build needed more than 15 MiB of stack to start (it crashed
 * in ld-linux at the default 8 MiB ulimit). This pins that the cache never
 * goes back into static TLS: a worker program with hundreds of dynamic-tier
 * reads keeps the same small TLS block a few do, and still runs under a
 * deliberately small stack. */
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests/inline-cache-tls");
const linux = process.platform === "linux";
const sanitize = process.env["SCRIPTC_SAN"] === "1";

/** A worker program (`MessageChannel` makes scriptc emit per-thread IC
 * storage) whose dynamic tier has `sites` constant-key reads. An element of
 * an array is not a groupable subject, so each read is a plain inline-cache
 * site (a `box.aN` run would be shared by a guard group instead). */
function workerProgram(sites: number): string {
  const lines = [`import { MessageChannel } from "node:worker_threads";`];
  const calls: string[] = [];
  const perFunction = 400;
  for (let start = 0, fn = 0; start < sites; start += perFunction, fn++) {
    const count = Math.min(perFunction, sites - start);
    lines.push(`function collect${fn}(objs: any[]): number {`, `  let s = 0;`);
    for (let i = 0; i < count; i++) lines.push(`  s += objs[${i}].a;`);
    lines.push(`  return s;`, `}`);
    calls.push(`typeof collect${fn}`);
  }
  lines.push(
    `const c = new MessageChannel();`,
    `console.log("ok", ${calls.join(", ")}, typeof c);`,
    ``,
  );
  return lines.join("\n");
}

/** Compiles `source` and answers the executable and its emitted LLVM. */
async function build(name: string, source: string): Promise<{ binary: string; llvm: string }> {
  const outDir = join(cacheDir, name);
  mkdirSync(outDir, { recursive: true });
  const sourcePath = join(outDir, "main.ts");
  writeFileSync(sourcePath, source);
  const result = await compile(sourcePath, {
    outPath: join(outDir, "program"),
    outDir,
    backend: "llvm",
    sanitize,
  });
  if (!result.ok) {
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  }
  return { binary: result.binaryPath, llvm: readFileSync(result.llvmPath, "utf8") };
}

/** The MemSiz of the PT_TLS program header: the static TLS block every
 * thread's stack reserves room for. */
function tlsBytes(binary: string): number {
  const listing = execFileSync("readelf", ["--program-headers", "--wide", binary], {
    encoding: "utf8",
  });
  const row = listing
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find((fields) => fields[0] === "TLS");
  if (row === undefined || row[5] === undefined) throw new Error("the executable has no PT_TLS");
  return Number.parseInt(row[5]!, 16);
}

test.runIf(linux)(
  "inline-cache records stay out of static TLS",
  async () => {
    const base = await build("base", workerProgram(1));
    const probe = await build("probe", workerProgram(400));

    // One record per site used to add 168 bytes of .tbss: these 400 sites were
    // 65 KiB before the fix (and Sona's 81,411 were 13.7 MiB). The heap tables
    // leave TLS independent of the site count.
    expect(tlsBytes(probe.binary) - tlsBytes(base.binary)).toBeLessThan(32 * 1024);

    // The site records are byte offsets in a file's heap table (a constant),
    // and the table itself is a thread_local pointer.
    expect(probe.llvm).not.toMatch(/@sc_js_ic\.[^\n=]*= internal thread_local/);
    expect(probe.llvm).toMatch(/@sc_js_ic\.[^\n=]*= internal constant i64 \d+/);
    expect(probe.llvm).toMatch(/@sc_ic_tbl_\d+ = internal thread_local[^\n]*global ptr null/);

    // The table is allocated per context thread and freed at thread exit, so
    // the program works with far less stack than the old static block needed.
    // Sanitized builds' larger frames need more than the plain program does.
    const stackKb = sanitize ? 4096 : 512;
    const { stdout } = await execFileAsync("/bin/sh", [
      "-c",
      `ulimit -s ${stackKb} && exec "$0"`,
      probe.binary,
    ]);
    expect(stdout).toMatch(/^ok /);
  },
  300_000,
);
