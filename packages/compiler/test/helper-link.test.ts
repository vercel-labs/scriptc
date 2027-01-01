import { execFileSync, spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { nativeCodegenTarget, nativeHelperForTarget } from "../src/backend/targets.js";

const target = nativeCodegenTarget();
const nativeTarget = nativeCodegenTarget()!;
const helperSpec = target === null ? null : nativeHelperForTarget(target);
const executableName =
  process.platform === "win32" ? "scriptc-llvm-codegen.exe" : "scriptc-llvm-codegen";
const helper = (() => {
  if (helperSpec === null) return null;
  try {
    const packageJson = createRequire(import.meta.url).resolve(
      `${helperSpec.packageName}/package.json`,
    );
    const executable = join(dirname(packageJson), "bin", executableName);
    return existsSync(executable) ? executable : null;
  } catch {
    return null;
  }
})();

/** The lld driver spelling this host links with. */
const flavor =
  process.platform === "darwin" ? "macho" : process.platform === "win32" ? "coff" : "elf";
/** The argument that prints a driver's version and exits. lld-link has no
 * version flag of its own (its `/version` sets the PE header), so it answers
 * the help request instead. */
const versionArgs = flavor === "coff" ? ["-help"] : ["--version"];

const dirs: string[] = [];
const children: { kill(signal?: NodeJS.Signals): boolean }[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Response {
  status: number;
  stdout: string;
  stderr: string;
}

/** One connection to a helper server, carrying one request at a time the
 * way native/llvm-codegen/src/server.cpp reads them. */
function openServer(socket: string): {
  run(cwd: string, args: readonly string[]): Promise<Response>;
  close(): void;
} {
  const connection = connect(socket);
  const ready = new Promise<void>((resolve, reject) => {
    connection.once("connect", resolve);
    connection.once("error", reject);
  });
  let buffered = Buffer.alloc(0);
  let notify: (() => void) | null = null;
  connection.on("data", (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    notify?.();
  });
  const until = async (predicate: () => boolean): Promise<void> => {
    while (!predicate())
      await new Promise<void>((resolve) => {
        notify = resolve;
        if (predicate()) resolve();
      });
    notify = null;
  };
  const take = async (count: number): Promise<Buffer> => {
    await until(() => buffered.length >= count);
    const bytes = buffered.subarray(0, count);
    buffered = buffered.subarray(count);
    return bytes;
  };
  const line = async (): Promise<string> => {
    await until(() => buffered.indexOf(0x0a) !== -1);
    const end = buffered.indexOf(0x0a);
    const text = buffered.subarray(0, end).toString("utf8");
    buffered = buffered.subarray(end + 1);
    return text;
  };
  return {
    async run(cwd, args) {
      await ready;
      const directory = Buffer.from(cwd, "utf8");
      const encoded = args.map((arg) => Buffer.from(arg, "utf8"));
      const chunks = [
        Buffer.from(`SCGEN1 ${encoded.length} ${directory.length}\n`, "utf8"),
        directory,
        ...encoded.flatMap((arg) => [Buffer.from(`${arg.length}\n`, "utf8"), arg]),
      ];
      connection.write(Buffer.concat(chunks));
      const header = await line();
      const fields = header.split(" ");
      expect(fields[0]).toBe("SCGEN1");
      const status = Number(fields[1]);
      const stdout = (await take(Number(fields[2]))).toString("utf8");
      const stderr = (await take(Number(fields[3]))).toString("utf8");
      return { status, stdout, stderr };
    },
    close: () => connection.destroy(),
  };
}

function exitOf(child: ReturnType<typeof spawn>): Promise<number | null> {
  return new Promise((resolve) =>
    child.exitCode !== null || child.signalCode !== null
      ? resolve(child.exitCode)
      : child.once("exit", (code) => resolve(code)),
  );
}

describe.runIf(helper !== null)("the helper's in-process lld", () => {
  test("advertises lld-link in its version reply", () => {
    const version = JSON.parse(
      execFileSync(helper!, ["version", "--format=json"], { encoding: "utf8" }),
    ) as { features?: string[] };
    expect(version.features).toContain("lld-link");
  });

  test("advertises emit-and-link and links its own outputs", async () => {
    const version = JSON.parse(
      execFileSync(helper!, ["version", "--format=json"], { encoding: "utf8" }),
    ) as { features?: string[] };
    expect(version.features).toContain("emit-and-link");
    const dir = await mkdtemp(join(tmpdir(), "scriptc-helper-emit-link-"));
    dirs.push(dir);
    const input = join(dir, "main.ll");
    const output = join(dir, "main.o");
    writeFileSync(input, "define i32 @main() {\n  ret i32 0\n}\n");
    // A version request stands in for the link line: it proves the command
    // ran after emission without needing a runtime pack on this host.
    const child = spawn(
      helper!,
      [
        "emit-and-link",
        "--input",
        input,
        "--output",
        output,
        "--filetype",
        "obj",
        "--target",
        nativeTarget.llvmTriple,
        "--opt-level",
        "0",
        "--relocation-model",
        "pic",
        "--diagnostic-format",
        "json",
        "--link-flavor",
        flavor,
        "--",
        ...versionArgs,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    children.push(child);
    let stdout = "";
    child.stdout!.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    expect(await exitOf(child)).toBe(0);
    expect(existsSync(output)).toBe(true);
    expect(stdout.length).toBeGreaterThan(0);
  }, 30_000);

  test("runs a link in one shot", async () => {
    const child = spawn(helper!, ["link", flavor, "--", ...versionArgs], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let stdout = "";
    child.stdout!.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    expect(await exitOf(child)).toBe(0);
    expect(stdout.length).toBeGreaterThan(0);
    if (flavor !== "coff") expect(stdout).toContain("22.1.8");
  });

  // The helper's server speaks over a Unix socket. On Windows a helper built
  // for this tree reports unsupported_platform there by design, and the
  // compiler uses one-shot links, so the socket is never created.
  test.runIf(process.platform !== "win32")(
    "serves two links on one connection",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-helper-link-"));
      dirs.push(dir);
      const socket = join(dir, "server.sock");
      const server = spawn(helper!, ["serve", "--socket", socket, "--idle-exit", "60"], {
        stdio: "ignore",
      });
      children.push(server);
      for (let attempt = 0; attempt < 200 && !existsSync(socket); attempt++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      const client = openServer(socket);
      try {
        const first = await client.run(dir, ["link", flavor, "--", ...versionArgs]);
        expect(first.status).toBe(0);
        const second = await client.run(dir, ["link", flavor, "--", ...versionArgs]);
        expect(second.status).toBe(0);
        expect(second.stdout).toBe(first.stdout);
        const version = await client.run(dir, ["version", "--format=json"]);
        expect(version.status).toBe(0);
        expect((JSON.parse(version.stdout) as { features: string[] }).features).toContain(
          "lld-link",
        );
      } finally {
        client.close();
      }
    },
    30_000,
  );

  test.runIf(process.platform !== "darwin")(
    "refuses a link flavor this helper does not carry",
    async () => {
      const child = spawn(helper!, ["link", "macho", "--", ...versionArgs], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.push(child);
      let stderr = "";
      child.stderr!.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
      expect(await exitOf(child)).toBe(1);
      expect((JSON.parse(stderr) as { code: string }).code).toBe("unsupported_linker");
    },
  );
});
