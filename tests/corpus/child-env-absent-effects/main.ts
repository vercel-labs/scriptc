// An `env` option whose value is statically absent (typed `undefined` or
// `void`, or `any` holding undefined) still evaluates its expression exactly
// once, at the member's position among the other options, and the child
// inherits this process's environment as Node's `!options.env` test decides.
// Every child_process entry point takes the member: spawn, spawnSync, exec,
// execSync, execFile, execFileSync and fork.
import { exec, execFile, execFileSync, execSync, fork, spawn, spawnSync } from "node:child_process";

// The harness sets SCRIPTC_TEST_ENV for both lanes: a child that inherits sees
// it, and one given a replacement environment does not.
const probe = ["-c", 'printf "%s|%s" "${SCRIPTC_TEST_ENV-unset}" "${SCRIPTC_CHILD_LC-unset}"'];
const shellProbe = `/bin/sh -c 'printf "%s|%s" "\${SCRIPTC_TEST_ENV-unset}" "\${SCRIPTC_CHILD_LC-unset}"'`;

type Env = Record<string, string | undefined> | undefined;

const seen: string[] = [];
function note(tag: string): undefined {
  seen.push(tag);
  return undefined;
}
function noteVoid(tag: string): void {
  seen.push(tag);
}
function tagged<T>(tag: string, value: T): T {
  seen.push(tag);
  return value;
}
const noteAny: any = (tag: string) => {
  seen.push(tag);
  return undefined;
};
const flag = process.argv.length > 100;

function report(label: string, out: string): void {
  console.log(`${label}: ${out} [${seen.join(",")}]`);
  seen.length = 0;
}

// execFileSync: a call typed `undefined`, a `void` operand, an inline ternary
// whose arms are both undefined, and an `any`-typed call.
report("execFileSync call", execFileSync("/bin/sh", probe, { env: note("env"), encoding: "utf8" }));
report("execFileSync void", execFileSync("/bin/sh", probe, { env: void noteVoid("env"), encoding: "utf8" }));
report(
  "execFileSync ternary",
  execFileSync("/bin/sh", probe, { env: flag ? note("then") : note("else"), encoding: "utf8" }),
);
report("execFileSync any", execFileSync("/bin/sh", probe, { env: noteAny("env"), encoding: "utf8" }));
// The member keeps its position among the others.
report(
  "execFileSync order",
  execFileSync("/bin/sh", probe, {
    cwd: tagged("cwd", "/"),
    env: note("env"),
    timeout: tagged("timeout", 0),
    encoding: "utf8",
  }),
);
// A conditional spread whose carried value is absent still evaluates it.
report(
  "execFileSync spread",
  execFileSync("/bin/sh", probe, { ...(flag ? {} : { env: note("spread") }), encoding: "utf8" }),
);

// execSync takes the same member.
report("execSync call", execSync(shellProbe, { env: note("env"), encoding: "utf8" }));
report("execSync ternary", execSync(shellProbe, { env: flag ? note("then") : note("else"), encoding: "utf8" }));
report("execSync any", execSync(shellProbe, { env: noteAny("env"), encoding: "utf8" }));
report(
  "execSync order",
  execSync(shellProbe, { cwd: tagged("cwd", "/"), env: void noteVoid("env"), timeout: tagged("timeout", 0), encoding: "utf8" }),
);

// spawnSync picks its entry point from the member's presence.
const s1 = spawnSync("/bin/sh", probe, { env: note("env"), encoding: "utf8" });
report("spawnSync call", `${s1.status} ${s1.stdout}`);
const s2 = spawnSync("/bin/sh", probe, { env: void noteVoid("env"), encoding: "utf8" });
report("spawnSync void", `${s2.status} ${s2.stdout}`);
const s3 = spawnSync("/bin/sh", probe, { env: flag ? note("then") : note("else"), encoding: "utf8" });
report("spawnSync ternary", `${s3.status} ${s3.stdout}`);
const s4 = spawnSync("/bin/sh", probe, { env: noteAny("env"), encoding: "utf8" });
report("spawnSync any", `${s4.status} ${s4.stdout}`);
const s5 = spawnSync("/bin/sh", probe, { cwd: tagged("cwd", "/"), env: note("env"), encoding: "utf8" });
report("spawnSync order", `${s5.status} ${s5.stdout}`);

// A value the checker narrowed to undefined but a call has since replaced: the
// record that is really there replaces the environment.
let late: Env = undefined;
const assignLate = (): void => {
  late = { SCRIPTC_CHILD_LC: "late" };
};
assignLate();
report("execFileSync restored", execFileSync("/bin/sh", probe, { env: late, encoding: "utf8" }));

function collect(child: ReturnType<typeof spawn>, label: string, done: () => void): void {
  let text = "";
  const out = child.stdout;
  if (out !== null) {
    out.on("data", (chunk: Buffer) => {
      text += chunk.toString();
    });
  }
  child.on("close", (code) => {
    report(label, `${code} ${text}`);
    done();
  });
}

// The asynchronous entry points, chained so their lines keep their order. The
// option values evaluate at the call, so each report reads them at once.
function runExecFile(next: () => void): void {
  execFile("/bin/sh", probe, { env: note("env"), encoding: "utf8" }, (error, stdout) => {
    report("execFile call", `${error === null} ${stdout}`);
    execFile("/bin/sh", probe, { env: noteAny("env"), encoding: "utf8" }, (error2, stdout2) => {
      report("execFile any", `${error2 === null} ${stdout2}`);
      next();
    });
  });
}

function runExec(next: () => void): void {
  exec(shellProbe, { env: flag ? note("then") : note("else"), encoding: "utf8" }, (error, stdout) => {
    report("exec ternary", `${error === null} ${stdout}`);
    exec(shellProbe, { cwd: tagged("cwd", "/"), env: void noteVoid("env"), encoding: "utf8" }, (error2, stdout2) => {
      report("exec order", `${error2 === null} ${stdout2}`);
      next();
    });
  });
}

function runSpawn(next: () => void): void {
  const child = spawn("/bin/sh", probe, { env: note("env"), stdio: ["ignore", "pipe", "inherit"] });
  collect(child, "spawn call", () => {
    const child2 = spawn("/bin/sh", probe, {
      cwd: tagged("cwd", "/"),
      env: noteAny("env"),
      stdio: ["ignore", "pipe", "inherit"],
    });
    collect(child2, "spawn any order", next);
  });
}

function runFork(next: () => void): void {
  const child = fork(new URL("./worker.ts", import.meta.url), [], {
    cwd: tagged("cwd", process.cwd()),
    env: flag ? note("then") : note("else"),
  });
  report("fork evaluated", "-");
  child.on("message", (message: { probe: string }) => {
    console.log(`fork child: ${message.probe}`);
  });
  child.on("exit", (code) => {
    console.log(`fork exit: ${code}`);
    next();
  });
}

runExecFile(() => runExec(() => runSpawn(() => runFork(() => console.log("done")))));
