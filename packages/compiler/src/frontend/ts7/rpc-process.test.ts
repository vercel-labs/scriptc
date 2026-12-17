import { execFile, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { Ts7FifoIo } from "./rpc-process.js";
import { Ts7Wire } from "./rpc-wire.js";

const execFileAsync = promisify(execFile);
const posix = process.platform !== "win32";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

test.skipIf(!posix)("a FIFO server echoes, and exits when its transport closes", () => {
  const io = new Ts7FifoIo("/bin/cat", []);
  const bytes = Buffer.from("ping\n");
  expect(io.write(bytes, 0, bytes.length)).toBe(bytes.length);
  const reply = Buffer.alloc(16);
  expect(reply.subarray(0, io.read(reply, 0, reply.length)).toString()).toBe("ping\n");
  io.close();
  io.close();
  expect(() => io.read(reply, 0, 1)).toThrow("closed");
  // The server is not this process's child: init reaps it once it exits.
  const deadline = Date.now() + 5000;
  while (alive(io.pid) && Date.now() < deadline) execFileSync("sleep", ["0.01"]);
  expect(alive(io.pid)).toBe(false);
});

test.skipIf(!posix)("an end-of-stream error names a server that crashed", async () => {
  const io = new Ts7FifoIo("/bin/cat", []);
  try {
    process.kill(io.pid, "SIGKILL");
    // The supervisor that parents the server keeps it unreaped, so wait for
    // the state probe to see it rather than for a signal-0 answer.
    const deadline = Date.now() + 5000;
    while (!io.serverExited() && Date.now() < deadline)
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(io.serverExited()).toBe(true);
    const wire = new Ts7Wire(io);
    expect(() => wire.read()).toThrow(
      `unexpected end of stream: the TypeScript server process (pid ${io.pid}) has exited`,
    );
  } finally {
    io.close();
  }
});

test.skipIf(!posix)("a missing FIFO server fails at construction and tracks nothing", () => {
  const before = process.listenerCount("exit");
  expect(() => new Ts7FifoIo("/nonexistent/scriptc-ts7-server", [])).toThrow(
    "Unable to start TypeScript server",
  );
  expect(process.listenerCount("exit")).toBe(before);
});

test.skipIf(!posix)(
  "replaced and closed checker servers leave no zombie children behind",
  async () => {
    // Source budget 1: every parse after the first replaces the server.
    const parserUrl = new URL("./source-parser.ts", import.meta.url).href;
    const apiUrl = new URL("./rpc-api.ts", import.meta.url).href;
    const host = `
    import { execFileSync } from 'node:child_process';
    import { Ts7SourceParser } from ${JSON.stringify(parserUrl)};
    import { Ts7Api } from ${JSON.stringify(apiUrl)};
    const parser = new Ts7SourceParser((options) => new Ts7Api(options), process.cwd(), 1);
    for (let n = 0; n < 12; n++) parser.parse('f' + n + '.ts', 'export const v' + n + ' = ' + n + ';', 'ts');
    parser.close();
    const zombies = execFileSync('ps', ['-A', '-o', 'ppid=,stat='], { encoding: 'utf8' })
      .split('\\n')
      .map((line) => line.trim().split(/\\s+/))
      .filter(([ppid, stat]) => Number(ppid) === process.pid && (stat ?? '').startsWith('Z'));
    console.log(JSON.stringify({ zombies: zombies.length }));
  `;
    const result = await execFileAsync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", host],
      { timeout: 60_000 },
    );
    expect(JSON.parse(result.stdout)).toEqual({ zombies: 0 });
    expect(result.stderr).toBe("");
  },
);

const reapModuleUrl = new URL("./rpc-process.ts", import.meta.url).href;

/** A server stand-in that ignores its input and sleeps: only the lifetime
 * watch can stop it. */
function fakeServer(): string {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-reap-"));
  const executable = join(directory, "server");
  writeFileSync(executable, "#!/bin/sh\nexec sleep 60\n");
  chmodSync(executable, 0o755);
  return executable;
}

async function waitForDeath(pid: number): Promise<boolean> {
  for (let waited = 0; waited < 100; waited++) {
    if (!alive(pid)) return true;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  return !alive(pid);
}

/** A scriptc-like process that starts a server and then exits in `mode`. */
function startHarness(
  executable: string,
  mode: "exit" | "throw" | "sleep",
): ReturnType<typeof spawn> {
  const code = `import { Ts7FifoIo } from ${JSON.stringify(reapModuleUrl)};
const io = new Ts7FifoIo(${JSON.stringify(executable)}, []);
console.log(io.pid);
if (${JSON.stringify(mode)} === "sleep") setInterval(() => {}, 1000);
if (${JSON.stringify(mode)} === "throw") throw new Error("boom");`;
  return spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", code], {
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function serverPid(child: ReturnType<typeof spawn>): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let text = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      text += chunk;
      const line = text.split("\n", 1)[0]!.trim();
      if (/^\d+$/.test(line)) resolve(Number(line));
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      const line = text.split("\n", 1)[0]!.trim();
      if (/^\d+$/.test(line)) resolve(Number(line));
      else reject(new Error(`harness exited ${String(code)} before printing its server: ${text}`));
    });
  });
}

const cases: readonly (readonly [string, "exit" | "throw" | "sleep", NodeJS.Signals | null])[] = [
  ["a normal exit", "exit", null],
  ["an error exit", "throw", null],
  ["SIGTERM", "sleep", "SIGTERM"],
  ["SIGKILL", "sleep", "SIGKILL"],
];
for (const [label, mode, signal] of cases) {
  test.skipIf(!posix)(`${label} leaves no TypeScript server behind`, async () => {
    const child = startHarness(fakeServer(), mode);
    const pid = await serverPid(child);
    if (signal !== null) child.kill(signal);
    await new Promise<void>((resolve) => child.on("exit", () => resolve()));
    expect(await waitForDeath(pid)).toBe(true);
  });
}

test.skipIf(process.platform !== "linux")(
  "keeps the server's PID under a live supervisor while it runs",
  () => {
    const io = new Ts7FifoIo(fakeServer(), []);
    const pid = io.pid;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      // A detached server would be reparented to init, whose reap frees the
      // PID for reuse while the lifetime supervisor still holds it.
      expect(ppid).not.toBe(1);
      expect(alive(ppid)).toBe(true);
    } finally {
      io.close();
    }
  },
);

test.skipIf(process.platform !== "linux")(
  "an exited server's PID stays owned until its transport closes",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "scriptc-reap-owned-"));
    const executed = join(directory, "executed");
    const executable = join(directory, "server");
    writeFileSync(executable, `#!/bin/sh\ntouch ${JSON.stringify(executed)}\nexit 3\n`);
    chmodSync(executable, 0o755);
    const io = new Ts7FifoIo(executable, []);
    const pid = io.pid;
    for (let waited = 0; !existsSync(executed) && waited < 100; waited++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    expect(existsSync(executed)).toBe(true);
    // The lifetime supervisor is the server's parent and has not reaped it, so
    // the PID is still owned. A reaped PID is free to reuse, and a signal to
    // the server after that could reach another process.
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(alive(pid)).toBe(true);
    expect(() => io.close()).not.toThrow();
    expect(await waitForDeath(pid)).toBe(true);
  },
);

test.skipIf(!posix)("closing after the server exited reaps it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-reap-short-"));
  const executable = join(directory, "server");
  writeFileSync(executable, "#!/bin/sh\nexit 3\n");
  chmodSync(executable, 0o755);
  const io = new Ts7FifoIo(executable, []);
  const pid = io.pid;
  expect(() => io.close()).not.toThrow();
  expect(await waitForDeath(pid)).toBe(true);
});

test.skipIf(process.platform !== "linux")(
  "a server stops when its client exits even while a wrapper holds the lifetime pipe",
  async () => {
    // The shape seen during the TS7 sweep: a client starts the server, and a
    // wrapper that outlives the client keeps a copy of the lifetime pipe's
    // write end, so the pipe never reaches end of file. The supervisor has to
    // stop the server because the client itself is gone, not only when the
    // lifetime pipe closes; otherwise the server waits forever, at no CPU,
    // for a request from a client that does not exist. The supervisor, which
    // owns the child, is the only process that signals it, and it exits with
    // it, so no process is left that holds a server or supervisor ID it could
    // signal later.
    const code = `import { Ts7FifoIo } from ${JSON.stringify(reapModuleUrl)};
import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
const io = new Ts7FifoIo(${JSON.stringify(fakeServer())}, []);
// Node opens the FIFO descriptors close-on-exec, so a child started while the
// transport is open does not inherit them and cannot hold the pipe open.
const inherited = execFileSync(
  process.execPath,
  ["-e", 'const fs = require("node:fs"); let n = 0; for (const f of fs.readdirSync("/proc/self/fd")) { try { if (fs.readlinkSync("/proc/self/fd/" + f).includes("scriptc-ts7-")) n++; } catch {} } process.stdout.write(String(n));'],
  { encoding: "utf8" },
).trim();
if (inherited !== "0") throw new Error("a child inherited " + inherited + " FIFO descriptors");
let lifeFd = -1;
for (const name of readdirSync("/proc/self/fd")) {
  let link = "";
  try { link = readlinkSync("/proc/self/fd/" + name); } catch { continue; }
  if (link.includes("scriptc-ts7-") && link.includes("/life")) lifeFd = Number(name);
}
if (lifeFd < 0) throw new Error("no lifetime descriptor in this process");
const stat = readFileSync("/proc/" + io.pid + "/stat", "utf8");
const supervisor = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
const holder = spawn("sleep", ["60"], { stdio: ["ignore", "ignore", "ignore", lifeFd] });
holder.unref();
console.log(JSON.stringify({ server: io.pid, supervisor, holder: holder.pid }));`;
    const result = await execFileAsync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", code],
      { timeout: 30_000 },
    );
    const { server, supervisor, holder } = JSON.parse(result.stdout) as {
      server: number;
      supervisor: number;
      holder: number;
    };
    try {
      // The wrapper outlives the client and keeps the pipe's writer open.
      expect(alive(holder)).toBe(true);
      expect(await waitForDeath(server)).toBe(true);
      // The supervisor exits with the server, so nothing is left holding the
      // two IDs.
      expect(await waitForDeath(supervisor)).toBe(true);
    } finally {
      try {
        process.kill(holder, "SIGKILL");
      } catch {
        // already gone
      }
    }
  },
);

test.skipIf(!posix)("a checker that fails to serve reports its own stderr", async () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-reap-stderr-"));
  const executable = join(directory, "server");
  writeFileSync(executable, "#!/bin/sh\necho 'checker: cannot read the project' >&2\nexit 7\n");
  chmodSync(executable, 0o755);
  const code = `import { Ts7FifoIo } from ${JSON.stringify(reapModuleUrl)};
const io = new Ts7FifoIo(${JSON.stringify(executable)}, []);
io.read(new Uint8Array(8), 0, 8);
io.close();`;
  const result = await execFileAsync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", code],
    { timeout: 30_000 },
  );
  expect(result.stderr).toContain("checker: cannot read the project");
});
