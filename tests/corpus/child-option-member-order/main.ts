// Every member of a child_process options literal evaluates where it is
// written, exactly once, as Node evaluates the literal before the launch reads
// it. That holds for the members whose meaning comes from their type (a stdio,
// encoding, killSignal or serialization literal, fork's execArgv) as well as
// the ones the launch passes on, and a later member that changes what an
// earlier one read leaves the earlier value in place: fork's `silent` read
// before a `cwd` helper that flips it still decides the stdio modes.
import { exec, execFile, execFileSync, execSync, fork, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const worker = new URL("./worker.ts", import.meta.url);
const seen: string[] = [];
function tagged<T>(tag: string, value: T): T {
  seen.push(tag);
  return value;
}
function report(label: string, out: string): void {
  console.log(`${label}: ${out} [${seen.join(",")}]`);
  seen.length = 0;
}
function closed(child: ReturnType<typeof fork>): Promise<number | null> {
  return new Promise((resolve) => child.on("exit", (code) => resolve(code)));
}
const env = (): Record<string, string | undefined> => ({ PATH: process.env["PATH"] });

// fork: `silent` is read before the cwd helper sets it, so the child inherits
// its stdio (no pipes) under Node's reading of the first value.
interface Flags {
  silent?: boolean;
}
function flip(flags: Flags, dir: string): string {
  flags.silent = true;
  return tagged("cwd", dir);
}
async function forkSilentBeforeCwd(flags: Flags): Promise<void> {
  const child = fork(worker, [], { silent: flags.silent, cwd: flip(flags, process.cwd()) });
  report("fork silent before cwd", `${child.stdout === null} ${child.stderr === null}`);
  report("fork silent before cwd exit", `${await closed(child)}`);
}

// ...and the reverse: a helper before `silent` changes the value it reads.
async function forkCwdBeforeSilent(flags: Flags): Promise<void> {
  const child = fork(worker, [], { cwd: flip(flags, process.cwd()), silent: flags.silent });
  report("fork cwd before silent", `${child.stdout === null} ${child.stderr === null}`);
  report("fork cwd before silent exit", `${await closed(child)}`);
}

await forkSilentBeforeCwd({ silent: false });
await forkCwdBeforeSilent({ silent: false });

// fork: stdio (a scalar and each tuple entry), serialization and execArgv are
// decided by their types, and still run where they are written.
const forkStdio = fork(worker, [], {
  stdio: tagged("stdio", "pipe" as const),
  env: tagged("env", env()),
  serialization: tagged("serialization", "json" as const),
  cwd: tagged("cwd", process.cwd()),
  execArgv: tagged<string[]>("execArgv", []),
});
report("fork stdio before env", `${forkStdio.stdout !== null} ${await closed(forkStdio)}`);
const forkTuple = fork(worker, [], {
  execArgv: tagged<string[]>("execArgv", []),
  stdio: [tagged("in", "ignore" as const), tagged("out", "pipe" as const), null, "ipc"],
  env: tagged("env", env()),
});
report("fork tuple before env", `${forkTuple.stdin === null} ${forkTuple.stdout !== null} ${await closed(forkTuple)}`);

// spawn: a stdio literal and literal tuple slots.
function spawnClose(child: ReturnType<typeof spawn>): Promise<number | null> {
  return new Promise((resolve) => child.on("close", (code) => resolve(code)));
}
const spawned = spawn("/bin/sh", ["-c", "exit 0"], {
  stdio: tagged("stdio", "ignore" as const),
  cwd: tagged("cwd", "/"),
});
report("spawn stdio before cwd", `${await spawnClose(spawned)}`);
const spawnedSlots = spawn("/bin/sh", ["-c", "exit 0"], {
  env: tagged("env", env()),
  stdio: [tagged("in", "ignore" as const), null, tagged("err", "inherit" as const)],
});
report("spawn env before slots", `${await spawnClose(spawnedSlots)}`);

// spawnSync, without cwd or input: the options keep their written order
// against the launch's argument order (env before timeout, the limit before
// the timeout), and the members decided by type run in place.
const syncProbe = ["-c", "printf ok"];
const s1 = spawnSync("/bin/sh", syncProbe, {
  env: tagged("env", env()),
  timeout: tagged("timeout", 0),
  encoding: "utf8",
});
report("spawnSync env before timeout", `${s1.status} ${s1.stdout}`);
const s2 = spawnSync("/bin/sh", syncProbe, {
  maxBuffer: tagged("maxBuffer", 1 << 20),
  timeout: tagged("timeout", 0),
  encoding: "utf8",
});
report("spawnSync maxBuffer before timeout", `${s2.status} ${s2.stdout}`);
const s3 = spawnSync("/bin/sh", syncProbe, {
  stdio: tagged("stdio", "pipe" as const),
  killSignal: tagged("killSignal", "SIGTERM" as const),
  env: tagged("env", env()),
  encoding: tagged("encoding", "utf8" as const),
});
report("spawnSync typed members", `${s3.status} ${s3.stdout}`);
const s4 = spawnSync("/bin/sh", syncProbe, {
  stdio: [tagged("in", "pipe" as const), "pipe", tagged("err", "pipe" as const)],
  cwd: tagged("cwd", "/"),
  encoding: "utf8",
});
report("spawnSync slots before cwd", `${s4.status} ${s4.stdout}`);

// execFileSync and execSync.
report(
  "execFileSync typed members",
  execFileSync("/bin/sh", syncProbe, {
    stdio: tagged("stdio", "pipe" as const),
    cwd: tagged("cwd", "/"),
    killSignal: tagged("killSignal", "SIGTERM" as const),
    encoding: tagged("encoding", "utf8" as const),
  }),
);
report(
  "execSync typed members",
  execSync("printf ok", {
    env: tagged("env", env()),
    stdio: [tagged("in", "pipe" as const), "pipe", "pipe"],
    encoding: tagged("encoding", "utf8" as const),
  }),
);

// execFile's callback form and the promisified exec.
await new Promise<void>((resolve) => {
  execFile(
    "/bin/sh",
    syncProbe,
    { killSignal: tagged("killSignal", "SIGKILL" as const), cwd: tagged("cwd", "/"), encoding: "utf8" },
    (error, stdout) => {
      report("execFile killSignal before cwd", `${error === null} ${stdout}`);
      resolve();
    },
  );
  report("execFile evaluated", "-");
});
const execAsync = promisify(exec);
const pending = execAsync("printf ok", {
  encoding: tagged("encoding", "utf8" as const),
  cwd: tagged("cwd", "/"),
  killSignal: tagged("killSignal", "SIGTERM" as const),
});
report("exec evaluated", "-");
report("exec result", (await pending).stdout);

// spawnSync picks and enumerates an inherited environment only after every
// option has run: a later member that sets a variable of this process reaches
// the child. An explicit `{}` stays an empty replacement, and a replacement
// record keeps its own variables.
type Env = Record<string, string | undefined>;
const lateProbe = ["-c", 'printf "%s" "${SCRIPTC_LATE_VAR-unset}"'];
function setLate(dir: string): string {
  process.env["SCRIPTC_LATE_VAR"] = "late";
  return tagged("cwd", dir);
}
function setLateTimeout(): number {
  process.env["SCRIPTC_LATE_VAR"] = "late";
  return tagged("timeout", 0);
}
function inherited(env?: Env): void {
  const ext = spawnSync(tagged("cmd", "/bin/sh"), tagged("argv", lateProbe), {
    env: env,
    cwd: setLate("/"),
    encoding: "utf8",
  });
  report("spawnSync inherit sees later cwd helper", `${ext.status} ${ext.stdout}`);
  delete process.env["SCRIPTC_LATE_VAR"];
  const plain = spawnSync(tagged("cmd", "/bin/sh"), tagged("argv", lateProbe), {
    env: env,
    timeout: setLateTimeout(),
    encoding: "utf8",
  });
  report("spawnSync inherit sees later timeout helper", `${plain.status} ${plain.stdout}`);
  delete process.env["SCRIPTC_LATE_VAR"];
}
inherited(undefined);
const replacedEmpty = spawnSync("/bin/sh", lateProbe, { env: {}, cwd: setLate("/"), encoding: "utf8" });
report("spawnSync empty replacement", `${replacedEmpty.status} ${replacedEmpty.stdout}`);
delete process.env["SCRIPTC_LATE_VAR"];

// A conditional env spread is an option step where it is written: after the
// command and the arguments, and a later env member does not drop its
// condition or its value; an arm that is not taken keeps the earlier env.
const yes = process.argv.length < 100;
const no = !yes;
const childProbe = ["-c", 'printf "%s" "${SCRIPTC_CHILD_LC-unset}"'];
const lc = (value: string): Env => ({ PATH: process.env["PATH"], SCRIPTC_CHILD_LC: value });
report(
  "execFileSync spread then env",
  execFileSync(tagged("cmd", "/bin/sh"), tagged("argv", childProbe), {
    ...(tagged("pick", yes) ? { env: tagged("spread env", lc("spread")) } : {}),
    env: tagged("env", lc("member")),
    encoding: "utf8",
  }),
);
report(
  "execFileSync env then untaken spread",
  execFileSync(tagged("cmd", "/bin/sh"), tagged("argv", childProbe), {
    env: tagged("env", lc("member")),
    ...(tagged("pick", no) ? { env: tagged("spread env", lc("spread")) } : {}),
    encoding: "utf8",
  }),
);
report(
  "execFileSync env then taken spread",
  execFileSync(tagged("cmd", "/bin/sh"), tagged("argv", childProbe), {
    env: tagged("env", lc("member")),
    ...(tagged("pick", yes) ? { env: tagged("spread env", lc("spread")) } : {}),
    encoding: "utf8",
  }),
);
report(
  "execSync spread then env",
  execSync(tagged("cmd", `/bin/sh -c 'printf "%s" "\${SCRIPTC_CHILD_LC-unset}"'`), {
    ...(tagged("pick", no) ? {} : { env: tagged("spread env", lc("spread")) }),
    env: tagged("env", lc("member")),
    encoding: "utf8",
  }),
);
const execFileAsync = promisify(execFile);
const asyncFallback = execFileAsync(tagged("cmd", "/bin/sh"), tagged("argv", childProbe), {
  env: tagged("env", lc("member")),
  ...(tagged("pick", no) ? { env: tagged("spread env", lc("spread")) } : {}),
  encoding: "utf8",
});
report("execFile promisified untaken spread evaluated", "-");
report("execFile promisified untaken spread", (await asyncFallback).stdout);
console.log("done");
