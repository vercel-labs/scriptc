// Optional options members passed an explicit undefined from an optional
// parameter. Node reads undefined as the absent option; the lowering must
// not narrow the parameter's undefined arm into the present slot.
import { execFile, exec, execFileSync, spawn } from "node:child_process";

type Env = Record<string, string | undefined>;
const command = "true";
const exitZero: string[] = [];

function execFileRun(
  timeoutMs?: number,
  cwd?: string,
  maxBuffer?: number,
  env?: Env,
): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      command,
      exitZero,
      { encoding: "utf8", timeout: timeoutMs, cwd, maxBuffer, env },
      (error) => resolve(!error),
    );
  });
}

function execRun(timeoutMs?: number, cwd?: string, env?: Env): Promise<boolean> {
  return new Promise((resolve) => {
    exec(command, { encoding: "utf8", timeout: timeoutMs, cwd, env }, (error) =>
      resolve(!error),
    );
  });
}

function execFileSyncRun(
  cwd?: string,
  timeoutMs?: number,
  maxBuffer?: number,
  env?: Env,
  input?: string,
): string {
  return execFileSync(command, exitZero, {
    encoding: "utf8",
    cwd,
    timeout: timeoutMs,
    maxBuffer,
    env,
    input,
  });
}

function spawnRun(
  timeoutMs?: number,
  cwd?: string,
  detached?: boolean,
  env?: Env,
): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, exitZero, {
      timeout: timeoutMs,
      cwd,
      detached,
      env,
      stdio: "ignore",
    });
    child.on("exit", (code) => resolve(code));
    child.on("error", reject);
  });
}

const env: Env = { PATH: process.env["PATH"] };
const cwd = process.cwd();

console.log(
  "execFile",
  await execFileRun(),
  await execFileRun(undefined, undefined, undefined, undefined),
  await execFileRun(5000, cwd, 2 * 1024 * 1024, env),
);
console.log(
  "exec",
  await execRun(),
  await execRun(undefined, undefined, undefined),
  await execRun(5000, cwd, env),
);
console.log(
  "execFileSync",
  JSON.stringify(execFileSyncRun()),
  JSON.stringify(execFileSyncRun(undefined, undefined, undefined, undefined, undefined)),
  JSON.stringify(execFileSyncRun(cwd, 5000, 2 * 1024 * 1024, env, undefined)),
);
console.log(
  "spawn",
  await spawnRun(),
  await spawnRun(undefined, undefined, undefined, undefined),
  await spawnRun(5000, cwd, false, env),
);
