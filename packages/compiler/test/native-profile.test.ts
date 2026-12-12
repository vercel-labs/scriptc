import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { lstat, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { nativeCodegenTarget, nativeHelperForTarget } from "../src/backend/targets.js";

const execFileAsync = promisify(execFile);
const isElf = (object: Buffer) => object.subarray(0, 4).equals(Buffer.from("\x7fELF", "latin1"));
const target = nativeCodegenTarget();
const helperSpec = target === null ? null : nativeHelperForTarget(target);
const helper = (() => {
  if (helperSpec === null || process.platform === "win32") return null;
  try {
    const packageJson = createRequire(import.meta.url).resolve(
      `${helperSpec.packageName}/package.json`,
    );
    return join(dirname(packageJson), "bin", "scriptc-llvm-codegen");
  } catch {
    return null;
  }
})();
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** clang links the LLVM profile runtime into instrumented executables; hosts
 * without it (the no-clang lanes) skip the cases that run one. */
const profileLinker = await (async () => {
  if (helper === null) return null;
  const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-probe-"));
  try {
    await writeFile(join(dir, "probe.c"), "int main(void) { return 0; }\n");
    await execFileAsync("clang", [
      "-fprofile-generate",
      join(dir, "probe.c"),
      "-o",
      join(dir, "probe"),
    ]);
    return "clang";
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
})();

const FUNCTIONS = 12;

/** A program whose functions branch on their argument's parity, so a profile
 * records which side each takes. `edit` changes one function's constant.
 * `branch` adds a branch to the same function, which changes its control
 * flow without changing its result. */
function program(edit = 0, branch = false): string {
  const lines = ["; profiled program"];
  for (let index = 0; index < FUNCTIONS; index++) {
    const factor = index === 4 ? index + 3 + edit : index + 3;
    lines.push(
      `define internal i64 @f${index}(i64 %n) noinline {`,
      "entry:",
      "  %bit = and i64 %n, 1",
      "  %odd = icmp ne i64 %bit, 0",
      "  br i1 %odd, label %scaled, label %shifted",
      "scaled:",
      `  %product = mul i64 %n, ${factor}`,
      "  br label %done",
      "shifted:",
      ...(branch && index === 4
        ? [
            "  %large = icmp ugt i64 %n, 150",
            "  br i1 %large, label %large.sum, label %small.sum",
            "large.sum:",
            "  %offset = call i64 @offset(i64 %n)",
            "  %sum.large = add i64 %offset, " + index,
            "  br label %done",
            "small.sum:",
            `  %sum.small = add i64 %n, ${index}`,
            "  br label %done",
            "done:",
            "  %result = phi i64 [ %product, %scaled ], [ %sum.large, %large.sum ], [ %sum.small, %small.sum ]",
          ]
        : [
            `  %sum = add i64 %n, ${index}`,
            "  br label %done",
            "done:",
            "  %result = phi i64 [ %product, %scaled ], [ %sum, %shifted ]",
          ]),
      "  ret i64 %result",
      "}",
    );
  }
  if (branch)
    lines.push("define internal i64 @offset(i64 %n) noinline {", "entry:", "  ret i64 %n", "}");
  lines.push(
    "define i32 @main(i32 %argc, ptr %argv) {",
    "entry:",
    "  %wide = sext i32 %argc to i64",
    "  %limit = mul i64 %wide, 100",
    "  br label %loop",
    "loop:",
    "  %i = phi i64 [ 0, %entry ], [ %next, %loop ]",
    "  %total = phi i64 [ 0, %entry ], [ %grown, %loop ]",
    ...Array.from({ length: FUNCTIONS }, (_, index) => [
      `  %v${index} = call i64 @f${index}(i64 %i)`,
      `  %t${index} = add i64 ${index === 0 ? "%total" : `%t${index - 1}`}, %v${index}`,
    ]).flat(),
    `  %grown = add i64 %t${FUNCTIONS - 1}, 0`,
    "  %next = add i64 %i, 1",
    "  %again = icmp ult i64 %next, %limit",
    "  br i1 %again, label %loop, label %exit",
    "exit:",
    "  %low = urem i64 %grown, 251",
    "  %code = trunc i64 %low to i32",
    "  ret i32 %code",
    "}",
  );
  return lines.join("\n") + "\n";
}

function expectedExit(argc: number, edit = 0): number {
  let total = 0n;
  for (let i = 0n; i < BigInt(argc * 100); i++)
    for (let index = 0; index < FUNCTIONS; index++) {
      const factor = BigInt(index === 4 ? index + 3 + edit : index + 3);
      total += i % 2n === 1n ? i * factor : i + BigInt(index);
    }
  return Number(total % 251n);
}

/** A program whose `rare` runs only with more than ten arguments, which
 * training never passes; `added` (with `extra`) is defined after the
 * profile was collected. */
function rareProgram(extra = false): string {
  const lines = ["; profiled program with a function training never runs"];
  const helpers: [string, number][] = [
    ["hot", 5],
    ["rare", 9],
    ...(extra ? [["added", 11]] : []),
  ] as [string, number][];
  for (const [name, factor] of helpers)
    lines.push(
      `define internal i64 @${name}(i64 %n) noinline {`,
      "entry:",
      `  %m = mul i64 %n, ${factor}`,
      "  %bit = and i64 %m, 1",
      "  %odd = icmp ne i64 %bit, 0",
      "  br i1 %odd, label %a, label %b",
      "a:",
      `  %x = add i64 %m, ${factor}`,
      "  br label %c",
      "b:",
      "  %y = sub i64 %m, 1",
      "  br label %c",
      "c:",
      "  %r = phi i64 [ %x, %a ], [ %y, %b ]",
      "  ret i64 %r",
      "}",
    );
  lines.push(
    "define i32 @main(i32 %argc, ptr %argv) {",
    "entry:",
    "  %w = sext i32 %argc to i64",
    "  %h = call i64 @hot(i64 %w)",
    "  %many = icmp ugt i32 %argc, 10",
    "  br i1 %many, label %rare.call, label %done",
    "rare.call:",
    "  %r = call i64 @rare(i64 %h)",
    ...(extra ? ["  %e = call i64 @added(i64 %r)"] : []),
    "  br label %done",
    "done:",
    `  %v = phi i64 [ %h, %entry ], [ ${extra ? "%e" : "%r"}, %rare.call ]`,
    "  %low = and i64 %v, 127",
    "  %code = trunc i64 %low to i32",
    "  ret i32 %code",
    "}",
  );
  return lines.join("\n") + "\n";
}

function rareExit(argc: number): number {
  const step = (n: number, factor: number) => {
    const m = n * factor;
    return m % 2 === 1 ? m + factor : m - 1;
  };
  let v = step(argc, 5);
  if (argc > 10) v = step(v, 9);
  return v & 127;
}

/** The target writes ELF objects. */
const elfTarget = target !== null && !/apple|darwin|windows|mingw/.test(target.llvmTriple);

/** The section that holds `name` in an object file. */
async function sectionOf(object: string, name: string): Promise<string | undefined> {
  const { stdout } = await execFileAsync("objdump", ["-t", object]);
  return stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find((fields) => fields.at(-1) === name)
    ?.at(-3);
}

/** The object that defines `name` in its symbol table. */
async function definingObject(
  objects: readonly string[],
  name: string,
): Promise<string | undefined> {
  for (const object of objects) {
    const { stdout } = await execFileAsync("objdump", ["-t", object]);
    for (const line of stdout.split("\n")) {
      const fields = line.trim().split(/\s+/);
      if (fields.at(-1) === name && !line.includes("*UND*")) return object;
    }
  }
  return undefined;
}

/** The symbols an object's code sections relocate to. A relocation in a data
 * section is an address a table holds, not a call. */
async function textRelocations(object: string): Promise<string[]> {
  const { stdout } = await execFileAsync("objdump", ["-r", object]);
  const symbols: string[] = [];
  let text = false;
  for (const line of stdout.split("\n")) {
    const header = /^RELOCATION RECORDS FOR \[(.*)\]:$/.exec(line.trim());
    if (header !== null) {
      text = header[1]!.startsWith(".text");
      continue;
    }
    if (!text) continue;
    const fields = line.trim().split(/\s+/);
    if (fields.length >= 3 && fields[1]!.startsWith("R_"))
      symbols.push(fields[2]!.replace(/[+-]0x[0-9a-f]+$/, ""));
  }
  return symbols;
}

const INLINED = 6;

/** A program whose helpers are too large for the inliner that runs before the
 * profile annotation and each called twice, so they reach the annotation,
 * and which the profile-guided inliner then inlines into their hot call
 * sites in `main` and deletes. */
function inlinedProgram(): string {
  const lines = ["; profiled program, helpers inlined after annotation"];
  for (let index = 0; index < INLINED; index++) {
    lines.push(
      `define internal i64 @g${index}(i64 %n) {`,
      "entry:",
      "  %x0 = add i64 %n, " + index,
    );
    for (let step = 1; step <= 40; step++)
      lines.push(`  %x${step} = ${step % 2 === 0 ? "xor" : "mul"} i64 %x${step - 1}, ${step + 3}`);
    lines.push("  ret i64 %x40", "}");
  }
  lines.push(
    "define i32 @main(i32 %argc, ptr %argv) {",
    "entry:",
    "  %wide = sext i32 %argc to i64",
    "  %limit = mul i64 %wide, 1000",
    "  br label %loop",
    "loop:",
    "  %i = phi i64 [ 0, %entry ], [ %next, %loop ]",
    "  %total = phi i64 [ 0, %entry ], [ %grown, %loop ]",
    ...Array.from({ length: INLINED }, (_, index) => [
      `  %a${index} = call i64 @g${index}(i64 %i)`,
      `  %b${index} = call i64 @g${index}(i64 %a${index})`,
      `  %t${index} = add i64 ${index === 0 ? "%total" : `%t${index - 1}`}, %b${index}`,
    ]).flat(),
    `  %grown = add i64 %t${INLINED - 1}, 0`,
    "  %next = add i64 %i, 1",
    "  %again = icmp ult i64 %next, %limit",
    "  br i1 %again, label %loop, label %exit",
    "exit:",
    "  %low = urem i64 %grown, 251",
    "  %code = trunc i64 %low to i32",
    "  ret i32 %code",
    "}",
  );
  return lines.join("\n") + "\n";
}

function inlinedExit(argc: number): number {
  const mask = (1n << 64n) - 1n;
  const g = (index: number, n: bigint) => {
    let x = (n + BigInt(index)) & mask;
    for (let step = 1; step <= 40; step++)
      x = step % 2 === 0 ? x ^ BigInt(step + 3) : (x * BigInt(step + 3)) & mask;
    return x;
  };
  let total = 0n;
  for (let i = 0n; i < BigInt(argc * 1000); i++)
    for (let index = 0; index < INLINED; index++) total = (total + g(index, g(index, i))) & mask;
  return Number(total % 251n);
}

/** A program whose only indirect call loads its callee from `@targets`, a
 * table of two external functions that the partitioner places in partitions
 * of their own. The pads are external too, so every function is placed by
 * its name instead of following `main` into one partition that the helper
 * would then optimize as one module. */
const INDIRECT_PADS = 64;

function indirectProgram(): string {
  const lines = [
    "; profiled program whose indirect call targets live in other partitions",
    "@targets = internal global [2 x ptr] [ptr @lift0, ptr @lift1]",
  ];
  const lifts: [string, number, number, number, number][] = [
    ["lift0", 3, 1, 5, 9],
    ["lift1", 5, 7, 11, 13],
  ];
  for (const [name, scale, offset, mask, add] of lifts)
    lines.push(
      `define i64 @${name}(i64 %x) {`,
      "entry:",
      `  %a = mul i64 %x, ${scale}`,
      `  %b = add i64 %a, ${offset}`,
      `  %c = xor i64 %b, ${mask}`,
      `  %d = add i64 %c, ${add}`,
      "  ret i64 %d",
      "}",
    );
  lines.push(
    "define internal i64 @caller(i64 %n) {",
    "entry:",
    "  br label %loop",
    "loop:",
    "  %i = phi i64 [ 0, %entry ], [ %next, %loop ]",
    "  %total = phi i64 [ 0, %entry ], [ %grown, %loop ]",
    "  %pick = and i64 %i, 7",
    "  %is1 = icmp eq i64 %pick, 0",
    "  %idx = select i1 %is1, i64 1, i64 0",
    "  %slot = getelementptr [2 x ptr], ptr @targets, i64 0, i64 %idx",
    "  %f = load volatile ptr, ptr %slot",
    "  %v = call i64 %f(i64 %i)",
    "  %grown = add i64 %total, %v",
    "  %next = add i64 %i, 1",
    "  %again = icmp ult i64 %next, %n",
    "  br i1 %again, label %loop, label %done",
    "done:",
    "  ret i64 %grown",
    "}",
  );
  for (let index = 0; index < INDIRECT_PADS; index++)
    lines.push(
      `define i64 @pad${index}(i64 %x) {`,
      "entry:",
      `  %a = mul i64 %x, ${index * 2 + 3}`,
      `  %b = add i64 %a, ${index + 1}`,
      `  %c = xor i64 %b, ${index * 7 + 5}`,
      `  %d = add i64 %c, ${index * 3 + 7}`,
      "  ret i64 %d",
      "}",
    );
  lines.push(
    "define i32 @main(i32 %argc, ptr %argv) {",
    "entry:",
    "  %w = sext i32 %argc to i64",
    "  %limit = mul i64 %w, 2000",
    "  %peek = getelementptr [2 x ptr], ptr @targets, i64 0, i64 1",
    "  %hint = load volatile ptr, ptr %peek",
    "  %isnull = icmp eq ptr %hint, null",
    "  %bump = zext i1 %isnull to i64",
    "  %r = call i64 @caller(i64 %limit)",
    "  %m0 = add i64 %r, %bump",
  );
  for (let index = 0; index < INDIRECT_PADS; index++)
    lines.push(`  %m${index + 1} = call i64 @pad${index}(i64 %m${index})`);
  lines.push(
    `  %low = and i64 %m${INDIRECT_PADS}, 127`,
    "  %code = trunc i64 %low to i32",
    "  ret i32 %code",
    "}",
  );
  return lines.join("\n") + "\n";
}

type EmitOptions = {
  outputs: number;
  name: string;
  generate?: string;
  use?: string;
  blocks?: string;
  record?: string;
  cache?: string;
};

async function emit(dir: string, source: string, options: EmitOptions): Promise<string[]> {
  return (await emitReporting(dir, source, options)).outputs;
}

/** Writes `source` and returns the arguments an `emit` of it takes. */
async function emitArguments(dir: string, source: string, options: EmitOptions) {
  const input = join(dir, `${options.name}.ll`);
  await writeFile(input, source);
  const outputs = Array.from({ length: options.outputs }, (_, index) =>
    join(dir, `${options.name}.${index}.o`),
  );
  const args = [
    "emit",
    "--input",
    input,
    ...outputs.flatMap((output) => ["--output", output]),
    "--filetype",
    "obj",
    "--target",
    target!.llvmTriple,
    "--opt-level",
    "2",
    "--relocation-model",
    "pic",
    "--diagnostic-format",
    "json",
    "--source-path",
    "/src/program.ts",
    ...(options.generate === undefined ? [] : ["--profile-generate", options.generate]),
    ...(options.use === undefined ? [] : ["--profile-use", options.use]),
    ...(options.blocks === undefined ? [] : ["--profile-blocks", options.blocks]),
    ...(options.record === undefined ? [] : ["--record-profile-blocks", options.record]),
    ...(options.cache === undefined ? [] : ["--cache-dir", options.cache]),
  ];
  return { args, outputs };
}

/** `emit`, also returning the helper's stdout (its profile match report). */
async function emitReporting(dir: string, source: string, options: EmitOptions) {
  const { args, outputs } = await emitArguments(dir, source, options);
  const { stdout } = await execFileAsync(helper!, args);
  return { outputs, stdout };
}

type ServerReply = { status: number; stdout: string; stderr: string };

/** Connects to a Unix socket the helper is starting. The path appears when
 * the helper binds, which can be a tick BEFORE it listens: a single connect
 * in that window answers ECONNREFUSED (an observed startup race). Retry the
 * connect itself — the only readiness signal that matters — for up to ten
 * seconds instead of polling for the path and then connecting once. */
function connectWhenListening(
  path: string,
  deadlineMs = 10_000,
): Promise<ReturnType<typeof connect>> {
  const deadline = Date.now() + deadlineMs;
  return new Promise((resolve, reject) => {
    const attempt = (): void => {
      const connection = connect(path);
      connection.once("connect", () => resolve(connection));
      connection.once("error", (error: NodeJS.ErrnoException) => {
        connection.destroy();
        const transient = error.code === "ENOENT" || error.code === "ECONNREFUSED";
        if (transient && Date.now() < deadline) setTimeout(attempt, 25);
        else reject(error);
      });
    };
    attempt();
  });
}

/** Starts the helper as a server and sends `requests` to it in order on one
 * connection, the way a build sends its commands to a resident helper. */
async function serveRequests(
  dir: string,
  requests: readonly (readonly string[])[],
): Promise<ServerReply[]> {
  const socket = join(dir, "resident.sock");
  const server = spawn(helper!, ["serve", "--socket", socket, "--idle-exit", "30"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const exited = new Promise<void>((resolve) =>
    server.exitCode === null ? server.once("exit", () => resolve()) : resolve(),
  );
  try {
    const connection = await connectWhenListening(socket);
    let pending = Buffer.alloc(0);
    let arrived: (() => void) | null = null;
    let closed: Error | null = null;
    connection.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      arrived?.();
      arrived = null;
    });
    connection.on("end", () => {
      closed = new Error("the server closed the connection");
      arrived?.();
      arrived = null;
    });
    const wait = async () => {
      if (closed !== null) throw closed;
      await new Promise<void>((resolve) => (arrived = resolve));
      if (closed !== null) throw closed;
    };
    const take = async (length: number) => {
      while (pending.length < length) await wait();
      const taken = Buffer.from(pending.subarray(0, length));
      pending = pending.subarray(length);
      return taken;
    };
    const line = async () => {
      for (;;) {
        const newline = pending.indexOf(0x0a);
        if (newline !== -1) {
          const text = pending.subarray(0, newline).toString("utf8");
          pending = pending.subarray(newline + 1);
          return text;
        }
        await wait();
      }
    };
    const replies: ServerReply[] = [];
    for (const args of requests) {
      const directory = Buffer.from(dir, "utf8");
      connection.write(
        Buffer.concat([
          Buffer.from(`SCGEN1 ${args.length} ${directory.length}\n`, "utf8"),
          directory,
          ...args.flatMap((arg) => {
            const bytes = Buffer.from(arg, "utf8");
            return [Buffer.from(`${bytes.length}\n`, "utf8"), bytes];
          }),
        ]),
      );
      const header = (await line()).split(" ");
      expect(header[0]).toBe("SCGEN1");
      const status = Number(header[1]);
      const stdout = (await take(Number(header[2]))).toString("utf8");
      const stderr = (await take(Number(header[3]))).toString("utf8");
      replies.push({ status, stdout, stderr });
    }
    connection.destroy();
    return replies;
  } finally {
    server.kill();
    await exited;
  }
}

async function link(dir: string, objects: string[], name: string, instrumented = false) {
  const executable = join(dir, name);
  await execFileAsync(instrumented ? profileLinker! : (process.env["CC"] ?? "cc"), [
    ...(instrumented ? ["-fprofile-generate"] : []),
    ...objects,
    "-o",
    executable,
  ]);
  return executable;
}

/** Runs the executable with `argc` arguments and returns its exit code. */
async function run(executable: string, argc: number, env: NodeJS.ProcessEnv = {}) {
  try {
    await execFileAsync(
      executable,
      Array.from({ length: argc - 1 }, () => "x"),
      {
        env: { ...process.env, ...env },
      },
    );
    return 0;
  } catch (error) {
    return (error as { code: number }).code;
  }
}

async function merge(output: string, inputs: string[], sparse = false) {
  return execFileAsync(helper!, [
    "merge-profiles",
    "--output",
    output,
    ...(sparse ? ["--sparse"] : []),
    ...inputs,
  ]);
}

/** An instrumented build of `source` run with each of `argcs` (1 and 3 by
 * default), its raw profiles merged into one indexed profile. */
async function collect(
  dir: string,
  source: string,
  outputs: number,
  name: string,
  expected: (argc: number) => number = expectedExit,
  sparse = false,
  argcs: readonly number[] = [1, 3],
) {
  const raw = join(dir, `${name}-raw`);
  const objects = await emit(dir, source, { outputs, name, generate: join(raw, "%p.profraw") });
  const executable = await link(dir, objects, name, true);
  for (const argc of argcs) expect(await run(executable, argc)).toBe(expected(argc));
  const profiles = (await readdir(raw)).map((file) => join(raw, file));
  expect(profiles).toHaveLength(argcs.length);
  const profile = join(dir, `${name}.profdata`);
  await merge(profile, profiles, sparse);
  return { profile, raws: profiles };
}

async function cacheEntries(cache: string): Promise<Set<string>> {
  const entries = new Set<string>();
  for (const bucket of await readdir(cache).catch(() => []))
    for (const name of await readdir(join(cache, bucket)).catch(() => [])) entries.add(name);
  return entries;
}

describe.runIf(helper !== null)("LLVM profile-guided optimization", () => {
  test.runIf(profileLinker !== null)(
    "a second phase records context-sensitive counts that lay out the code",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-context-"));
      dirs.push(dir);
      const first = await collect(dir, inlinedProgram(), 2, "first", inlinedExit);
      // The second phase: optimized by the first profile, instrumented after inlining.
      const raw = join(dir, "context-raw");
      const instrumented = await emit(dir, inlinedProgram(), {
        outputs: 2,
        name: "context",
        generate: join(raw, "%p.profraw"),
        use: first.profile,
      });
      const executable = await link(dir, instrumented, "context", true);
      expect(await run(executable, 1)).toBe(inlinedExit(1));
      expect(await run(executable, 3)).toBe(inlinedExit(3));
      const raws = (await readdir(raw)).map((file) => join(raw, file));
      expect(raws).toHaveLength(2);
      const merged = join(dir, "context.profdata");
      await merge(merged, [first.profile, ...raws]);
      // VARIANT_MASK_CSIR_PROF, bit 57 of the header's version word.
      expect((await readFile(merged))[15]! & 0x02).toBe(0x02);
      expect((await readFile(first.profile))[15]! & 0x02).toBe(0);
      // A build with the merged profile gives every function its own section.
      const objects = await emit(dir, inlinedProgram(), {
        outputs: 2,
        name: "laidout",
        use: merged,
      });
      const bytes = Buffer.concat(await Promise.all(objects.map((object) => readFile(object))));
      // ELF objects name each function's section by its profile temperature;
      // Mach-O sections carry no such prefix.
      if (isElf(bytes)) expect(bytes.includes(".text.hot.main")).toBe(true);
      const optimized = await link(dir, objects, "laidout");
      expect(await run(optimized, 1)).toBe(inlinedExit(1));
      expect(await run(optimized, 3)).toBe(inlinedExit(3));
      // A profile that has context-sensitive counts cannot start another second phase.
      await expect(
        emit(dir, inlinedProgram(), {
          outputs: 1,
          name: "again",
          generate: join(dir, "again-raw", "%p.profraw"),
          use: merged,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining("already holds context-sensitive counts"),
      });
      // A resident server answers the emit after the context-sensitive one as
      // a build without the profile would, not with this profile's layout.
      const [after] = await emit(dir, inlinedProgram(), { outputs: 1, name: "after" });
      const placed = await emitArguments(dir, inlinedProgram(), {
        outputs: 1,
        name: "placed",
        use: merged,
      });
      const plain = await emitArguments(dir, inlinedProgram(), {
        outputs: 1,
        name: "placed-after",
      });
      const again = await emitArguments(dir, inlinedProgram(), {
        outputs: 1,
        name: "placed-again",
        use: merged,
      });
      const replies = await serveRequests(dir, [placed.args, plain.args, again.args]);
      expect(replies.map((reply) => reply.status)).toEqual([0, 0, 0]);
      // The emit after the plain one gets this profile's layout back.
      expect(await readFile(again.outputs[0]!)).toEqual(await readFile(placed.outputs[0]!));
      expect(await readFile(plain.outputs[0]!)).toEqual(await readFile(after));
    },
  );

  test.runIf(profileLinker !== null)(
    "a resident server starts each emit without the profile state of the last one",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-resident-"));
      dirs.push(dir);
      const { profile } = await collect(dir, program(), 1, "resident");
      // The object a one-shot helper makes of the same source with no profile.
      const [reference] = await emit(dir, program(), { outputs: 1, name: "reference" });
      const recording = await emitArguments(dir, program(), {
        outputs: 1,
        name: "recording",
        use: profile,
        record: join(dir, "recording.blocks"),
      });
      const plain = await emitArguments(dir, program(), { outputs: 1, name: "plain" });
      // The two emits run in the process a server keeps between builds.
      const replies = await serveRequests(dir, [recording.args, plain.args]);
      expect(replies.map((reply) => reply.status)).toEqual([0, 0]);
      // The first wrote the block counts it collected...
      expect((await readFile(join(dir, "recording.blocks"))).length).toBeGreaterThan(0);
      // ...and the second made the object a one-shot helper makes, without
      // recording counts to the path the first was given.
      expect(await readFile(plain.outputs[0]!)).toEqual(await readFile(reference));
    },
  );

  test.runIf(profileLinker !== null)(
    "a resident server weighs each emit by the profile that emit names",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-resident-counts-"));
      dirs.push(dir);
      // Two profiles of the same program from different amounts of training.
      const light = await collect(dir, program(), 1, "light");
      const heavy = await collect(dir, program(), 1, "heavy", expectedExit, false, [1, 3, 5]);
      const report = (stdout: string) => JSON.parse(stdout.trim().split("\n").at(-1)!).profile;
      const lightOnce = await emitReporting(dir, program(), {
        outputs: 1,
        name: "light-once",
        use: light.profile,
      });
      const heavyOnce = await emitReporting(dir, program(), {
        outputs: 1,
        name: "heavy-once",
        use: heavy.profile,
      });
      // The profiles weigh the same functions by different totals.
      expect(report(heavyOnce.stdout).annotated_counts).not.toBe(
        report(lightOnce.stdout).annotated_counts,
      );
      const first = await emitArguments(dir, program(), {
        outputs: 1,
        name: "resident-light",
        use: light.profile,
      });
      const second = await emitArguments(dir, program(), {
        outputs: 1,
        name: "resident-heavy",
        use: heavy.profile,
      });
      const replies = await serveRequests(dir, [first.args, second.args]);
      expect(replies.map((reply) => reply.status)).toEqual([0, 0]);
      expect(report(replies[0]!.stdout)).toEqual(report(lightOnce.stdout));
      expect(report(replies[1]!.stdout)).toEqual(report(heavyOnce.stdout));
    },
  );

  test.runIf(profileLinker !== null)(
    "a partitioned build weighs every partition by the whole profile",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-partition-counts-"));
      dirs.push(dir);
      const { profile } = await collect(dir, program(), 1, "counts");
      const report = (stdout: string) => JSON.parse(stdout.trim().split("\n").at(-1)!).profile;
      // The one module build weighs the annotated functions once. A build with
      // four partitions weighs them on separate threads, so a partition that
      // read the profile's totals while another was still adding them up would
      // report fewer counts than the whole profile holds.
      const single = await emitReporting(dir, program(), {
        outputs: 1,
        name: "single",
        use: profile,
      });
      const partitioned = await emitReporting(dir, program(), {
        outputs: 4,
        name: "partitioned",
        use: profile,
      });
      expect(report(single.stdout).annotated_counts).toBeGreaterThan(0);
      expect(report(partitioned.stdout).annotated_counts).toBe(
        report(single.stdout).annotated_counts,
      );
    },
  );

  test("merge-profiles reports an input that is not a profile", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-merge-error-"));
    dirs.push(dir);
    await writeFile(join(dir, "not-a-profile"), "text\n");
    await expect(
      merge(join(dir, "out.profdata"), [join(dir, "not-a-profile")]),
    ).rejects.toMatchObject({ stderr: expect.stringContaining("profile_read_failed") });
  });

  test("merge-profiles leaves a link at the old temporary path untouched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-merge-link-"));
    dirs.push(dir);
    const input = join(dir, "input.proftext");
    await writeFile(input, ":ir\nf0\n# Func Hash:\n1\n# Num Counters:\n1\n# Counter Values:\n3\n");
    const target = join(dir, "target");
    await writeFile(target, "unchanged\n");
    const output = join(dir, "out.profdata");
    await symlink(target, `${output}.tmp`);
    await merge(output, [input]);
    expect(await readFile(target, "utf8")).toBe("unchanged\n");
    expect((await lstat(`${output}.tmp`)).isSymbolicLink()).toBe(true);
    expect((await lstat(output)).isFile()).toBe(true);
    expect((await readFile(output)).subarray(0, 8)).toEqual(
      Buffer.from([0xff, 0x6c, 0x70, 0x72, 0x6f, 0x66, 0x69, 0x81]),
    );
    expect((await readdir(dir)).sort()).toEqual(
      ["input.proftext", "out.profdata", "out.profdata.tmp", "target"].sort(),
    );
  });

  describe.runIf(profileLinker !== null)("with the profile runtime", () => {
    test("profiles name local functions after the entry's file name, not its directory", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-names-"));
      dirs.push(dir);
      const { profile } = await collect(dir, program(), 1, "names");
      const { stdout } = await execFileAsync(helper!, ["profile-functions", "--input", profile]);
      const { functions } = JSON.parse(stdout) as { functions: string[] };
      expect(functions.filter((name) => name.startsWith("program.ts;")).length).toBeGreaterThan(0);
      expect(functions.filter((name) => name.includes("/"))).toEqual([]);
    });

    for (const outputs of [1, 4]) {
      test(`${outputs === 1 ? "one module" : "partitions"}: the merged profile guides emission`, async () => {
        const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-use-"));
        dirs.push(dir);
        const { profile } = await collect(dir, program(), outputs, "train");

        const objects = await emit(dir, program(), { outputs, name: "guided", use: profile });
        const executable = await link(dir, objects, "guided");
        expect(await run(executable, 2)).toBe(expectedExit(2));

        // The profile changes the generated code. Partitions each carry the
        // profile variables, and a build whose variables lost to the profile
        // runtime's defaults would record a profile emission cannot use.
        const plain = await emit(dir, program(), { outputs, name: "plain" });
        const control = await emit(dir, program(), { outputs, name: "control" });
        const bytes = (paths: string[]) => Promise.all(paths.map((path) => readFile(path)));
        expect(await bytes(control)).toEqual(await bytes(plain));
        expect(await bytes(objects)).not.toEqual(await bytes(plain));
      });
    }

    test.runIf(elfTarget)(
      "an indirect call target in another partition resolves in the profile",
      async () => {
        const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-indirect-"));
        dirs.push(dir);
        const source = indirectProgram();
        // The case depends on the layout: the lifted targets are defined in
        // partitions of their own, away from the partition that holds the call
        // site. Eight outputs place them so, since every function here is
        // placed by the hash of its name; a change that puts a target beside
        // the call site must not leave this test passing without covering the
        // cross-partition case.
        const raw = join(dir, "raw");
        const objects = await emit(dir, source, {
          outputs: 8,
          name: "indirect",
          generate: join(raw, "%p.profraw"),
        });
        const callSite = await definingObject(objects, "main");
        expect(callSite).toBeDefined();
        for (const target of ["lift0", "lift1"]) {
          const definition = await definingObject(objects, target);
          expect(definition).toBeDefined();
          expect(definition).not.toBe(callSite);
        }

        const instrumented = await link(dir, objects, "indirect", true);
        const exit = await run(instrumented, 2);
        const profiles = (await readdir(raw)).map((file) => join(raw, file));
        expect(profiles).toHaveLength(1);
        const profile = join(dir, "indirect.profdata");
        await merge(profile, profiles);
        // Both targets were instrumented, so the profile can name them.
        const { stdout } = await execFileAsync(helper!, ["profile-functions", "--input", profile]);
        const { functions } = JSON.parse(stdout) as { functions: string[] };
        expect(functions).toEqual(expect.arrayContaining(["lift0", "lift1"]));

        const plain = await emit(dir, source, { outputs: 8, name: "plain" });
        const guided = await emit(dir, source, { outputs: 8, name: "guided", use: profile });
        const plainCallSite = await definingObject(plain, "main");
        const guidedCallSite = await definingObject(guided, "main");
        expect(plainCallSite).toBeDefined();
        expect(guidedCallSite).toBeDefined();
        // Without a profile, the call site only loads the table: the targets
        // are addresses in a data section, not calls from its code.
        const plainCode = await textRelocations(plainCallSite!);
        expect(plainCode).not.toContain("lift0");
        expect(plainCode).not.toContain("lift1");
        // The profile records both targets at the indirect call site, so the
        // profile-guided inliner promotes the call, and the call site's code
        // names a target defined in another partition. This is what a profile
        // whose targets an importing partition cannot resolve would lose.
        const guidedCode = await textRelocations(guidedCallSite!);
        expect(guidedCode).toContain("lift0");
        expect(guidedCode).toContain("lift1");
        // The promotion changes the code, not the program's result.
        expect(await run(await link(dir, plain, "plain"), 2)).toBe(exit);
        expect(await run(await link(dir, guided, "guided"), 2)).toBe(exit);
      },
    );

    test("merge-profiles combines raw and indexed profiles", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-merge-"));
      dirs.push(dir);
      const { profile, raws } = await collect(dir, program(), 1, "train");
      const combined = join(dir, "combined.profdata");
      await merge(combined, [profile, raws[0]!]);
      const objects = await emit(dir, program(), { outputs: 1, name: "guided", use: combined });
      expect(await run(await link(dir, objects, "guided"), 1)).toBe(expectedExit(1));
    });

    test("a profile of an older program still builds the current one", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-stale-"));
      dirs.push(dir);
      const { profile } = await collect(dir, program(), 4, "train");
      // f4's constant changed since the profile was collected.
      const objects = await emit(dir, program(7), { outputs: 4, name: "edited", use: profile });
      expect(await run(await link(dir, objects, "edited"), 2)).toBe(expectedExit(2, 7));
    });

    test("the match report weighs the functions that changed by their counts", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-weights-"));
      dirs.push(dir);
      const { profile } = await collect(dir, program(), 1, "train");
      // f4 gained a branch, so the profile no longer describes it.
      const edited = program(0, true);
      const { outputs, stdout } = await emitReporting(dir, edited, {
        outputs: 1,
        name: "edited",
        use: profile,
      });
      expect(await run(await link(dir, outputs, "edited"), 2)).toBe(expectedExit(2));
      const { profile: match } = JSON.parse(stdout.trim().split("\n").at(-1)!) as {
        profile: Record<string, number>;
      };
      expect(match["mismatched"]).toBe(1);
      // main and the other f<index> keep their counts; f4's are reported apart.
      expect(match["mismatched_counts"]).toBeGreaterThan(0);
      expect(match["annotated_counts"]).toBeGreaterThan(match["mismatched_counts"]!);
    });

    test("the match report counts annotated functions that inlining removes", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-match-"));
      dirs.push(dir);
      const { profile } = await collect(dir, inlinedProgram(), 1, "train", inlinedExit);
      const { outputs, stdout } = await emitReporting(dir, inlinedProgram(), {
        outputs: 1,
        name: "guided",
        use: profile,
      });
      expect(await run(await link(dir, outputs, "guided"), 2)).toBe(inlinedExit(2));
      // Every g<index> and main received counts, though optimization then
      // inlined the helpers into main and deleted them.
      const report = JSON.parse(stdout.trim().split("\n").at(-1)!) as {
        ok: boolean;
        profile: Record<string, number>;
      };
      expect(report).toMatchObject({
        ok: true,
        profile: {
          annotated: INLINED + 1,
          mismatched: 0,
          missing: 0,
          recovered: 0,
          unknown_partitions: 0,
          mismatched_counts: 0,
        },
      });
      expect(report.profile["annotated_counts"]).toBeGreaterThan(0);
      const symbols = await execFileAsync("nm", [outputs[0]!]);
      expect(symbols.stdout).not.toMatch(/\bg\d\b/);
    });

    test("block counts annotate the functions whose control flow changed", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-blocks-"));
      dirs.push(dir);
      // External functions are placed by name, so the program is divided into
      // partitions that the cache keeps.
      const divided = (source: string) =>
        source.replaceAll("define internal i64 @f", "define i64 @f");
      const { profile } = await collect(dir, divided(program()), 4, "train");
      // A build with a warm partition cache still records every partition.
      const cache = join(dir, "cache");
      await emit(dir, divided(program()), { outputs: 4, name: "warm", cache, use: profile });
      const blocks = join(dir, "train.blocks");
      const recorded = await emitReporting(dir, divided(program()), {
        outputs: 4,
        name: "recorded",
        cache,
        use: profile,
        record: blocks,
      });
      const report = (stdout: string) => JSON.parse(stdout.trim().split("\n").at(-1)!).profile;
      expect(report(recorded.stdout)).toMatchObject({ annotated: FUNCTIONS + 1, recovered: 0 });
      const text = await readFile(blocks, "utf8");
      expect(text.split("\n")[0]).toBe("scriptc-profile-blocks 1");
      expect(text.match(/^f /gm)).toHaveLength(FUNCTIONS + 1);
      expect(text).toMatch(/^f f4 [1-9]\d* [1-9]\d*$/m);

      // f4 gained a branch, so the profile no longer describes it.
      const stale = await emitReporting(dir, divided(program(0, true)), {
        outputs: 4,
        name: "stale",
        use: profile,
      });
      expect(report(stale.stdout)).toMatchObject({ mismatched: 1, recovered: 0 });
      const recovered = await emitReporting(dir, divided(program(0, true)), {
        outputs: 4,
        name: "recovered",
        use: profile,
        blocks,
      });
      expect(report(recovered.stdout)).toMatchObject({
        annotated: FUNCTIONS + 1 - 1,
        mismatched: 1,
        recovered: 1,
      });
      expect(await run(await link(dir, recovered.outputs, "recovered"), 2)).toBe(expectedExit(2));
      // The recovered counts move f4 into the hot section. ELF objects name
      // it (.text.hot.); Mach-O sections carry no such prefix, so there the
      // two builds are the same.
      const bytes = (paths: string[]) => Promise.all(paths.map((path) => readFile(path)));
      const recoveredBytes = await bytes(recovered.outputs);
      if (isElf(recoveredBytes[0]!)) expect(recoveredBytes).not.toEqual(await bytes(stale.outputs));

      // The block counts key the partition cache.
      const before = await cacheEntries(cache);
      await emit(dir, divided(program()), {
        outputs: 4,
        name: "keyed",
        cache,
        use: profile,
        blocks,
      });
      expect((await cacheEntries(cache)).size).toBeGreaterThan(before.size);
    });

    test("one module counts a function that both annotations miss once", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-blocks-context-"));
      dirs.push(dir);
      const first = await collect(dir, program(), 1, "first");
      const raw = join(dir, "context-raw");
      const blocks = join(dir, "context.blocks");
      const instrumented = await emit(dir, program(), {
        outputs: 1,
        name: "context",
        generate: join(raw, "%p.profraw"),
        use: first.profile,
        record: blocks,
      });
      const executable = await link(dir, instrumented, "context", true);
      expect(await run(executable, 1)).toBe(expectedExit(1));
      const merged = join(dir, "context.profdata");
      await merge(merged, [first.profile, ...(await readdir(raw)).map((file) => join(raw, file))]);
      const report = (stdout: string) => JSON.parse(stdout.trim().split("\n").at(-1)!).profile;
      const stale = await emitReporting(dir, program(0, true), {
        outputs: 1,
        name: "stale",
        use: merged,
        blocks,
      });
      expect(report(stale.stdout)).toMatchObject({ mismatched: 1, recovered: 1 });
      expect(await run(await link(dir, stale.outputs, "stale"), 2)).toBe(expectedExit(2));
    });

    test("block counts annotate only the functions whose control flow changed", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-blocks-missing-"));
      dirs.push(dir);
      const { profile } = await collect(dir, program(), 1, "train");
      const blocks = join(dir, "train.blocks");
      await emit(dir, program(), { outputs: 1, name: "recorded", use: profile, record: blocks });
      // program(0, true) adds offset, which the profile has no record of; a
      // record for it in the block file is not used, so the recovered
      // functions stay among the mismatched ones.
      await writeFile(blocks, `${await readFile(blocks, "utf8")}f offset 1000 1\nentry 1000\n`);
      const { stdout } = await emitReporting(dir, program(0, true), {
        outputs: 1,
        name: "stale",
        use: profile,
        blocks,
      });
      expect(JSON.parse(stdout.trim().split("\n").at(-1)!).profile).toMatchObject({
        mismatched: 1,
        missing: 1,
        recovered: 1,
      });
    });

    test("block counts mark the functions a sparse profile never ran as cold", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-blocks-never-"));
      dirs.push(dir);
      const { profile } = await collect(dir, rareProgram(), 1, "train", rareExit, true);
      const blocks = join(dir, "train.blocks");
      await emit(dir, rareProgram(), {
        outputs: 1,
        name: "recorded",
        use: profile,
        record: blocks,
      });
      const text = await readFile(blocks, "utf8");
      expect(text).toMatch(/^f hot [1-9]\d* [1-9]\d*$/m);
      expect(text).toMatch(/^f rare 0 0$/m);

      // Without the block counts rare keeps no counts; with them it is cold
      // code. added, which the block counts do not name, keeps no counts.
      const [plain] = await emit(dir, rareProgram(), { outputs: 1, name: "plain", use: profile });
      const [marked] = await emit(dir, rareProgram(), {
        outputs: 1,
        name: "marked",
        use: profile,
        blocks,
      });
      expect(await readFile(marked!)).not.toEqual(await readFile(plain!));
      const [cold] = await emit(dir, rareProgram(true), {
        outputs: 1,
        name: "cold",
        use: profile,
        blocks,
      });
      // ELF objects name the sections of hot and unlikely code; Mach-O and
      // COFF objects keep every function in one text section.
      if (elfTarget) {
        expect(await sectionOf(plain!, "rare")).toBe(".text");
        expect(await sectionOf(cold!, "rare")).toMatch(/^\.text\.unlikely/);
        expect(await sectionOf(cold!, "added")).toBe(".text");
        expect(await sectionOf(cold!, "hot")).toMatch(/^\.text\.hot/);
      }
      expect(await run(await link(dir, [cold!], "cold"), 2)).toBe(rareExit(2));
    });

    test("block counts need a profile and a file that parses", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-blocks-error-"));
      dirs.push(dir);
      const blocks = join(dir, "bad.blocks");
      await writeFile(blocks, "scriptc-profile-blocks 1\nf f0 10\n");
      await expect(
        emit(dir, program(), { outputs: 1, name: "alone", blocks }),
      ).rejects.toMatchObject({ stderr: expect.stringContaining("invalid_profile_blocks") });
      const { profile } = await collect(dir, program(), 1, "train");
      await expect(
        emit(dir, program(), { outputs: 1, name: "bad", use: profile, blocks }),
      ).rejects.toMatchObject({ stderr: expect.stringContaining("profile_blocks_read_failed") });
    });

    test("the profile keys the partition cache", async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-profile-cache-"));
      dirs.push(dir);
      // External functions are placed by name, so the program is divided
      // instead of following main into one partition and being optimized
      // whole.
      const source = program().replaceAll("define internal i64 @f", "define i64 @f");
      const { profile } = await collect(dir, source, 4, "train");
      const cache = join(dir, "cache");
      await emit(dir, source, { outputs: 4, name: "plain", cache });
      const plain = await cacheEntries(cache);
      expect(plain.size).toBeGreaterThan(0);
      await emit(dir, source, { outputs: 4, name: "guided", cache, use: profile });
      const guided = await cacheEntries(cache);
      expect(guided.size).toBeGreaterThan(plain.size);
      // The same profile again reuses every partition.
      await emit(dir, source, { outputs: 4, name: "again", cache, use: profile });
      expect(await cacheEntries(cache)).toEqual(guided);
    });
  });
});
