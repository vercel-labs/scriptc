// The env presence flag must be snapshotted with the replacement pairs at
// the env member's source position. A later option expression may clear or
// set the holder: Node already captured the env value, so the call still
// uses the replacement (or inherits, when it was undefined). The base
// lowering re-read the holder for hasEnv at launch time and got the opposite
// answer.
import { execFile, exec, spawn } from "node:child_process";
type Env = Record<string, string | undefined>;
const probe = "printf %s \"${SCRIPTC_ENV_PROBE-none}:${SCRIPTC_TEST_ENV-no-parent}\"";
const baseEnv: Env = { PATH: process.env["PATH"], SCRIPTC_ENV_PROBE: "present" };

function execFilePresent(): Promise<string> {
  const holder: { env?: Env } = { env: baseEnv };
  return new Promise((resolve, reject) => {
    execFile("sh", ["-c", probe], { encoding: "utf8", env: holder.env, cwd: (() => { holder.env = undefined; return process.cwd(); })() }, (e, out) => e ? reject(e) : resolve(out));
  });
}
function execFileAbsent(): Promise<string> {
  const holder: { env?: Env } = {};
  return new Promise((resolve, reject) => {
    execFile("sh", ["-c", probe], { encoding: "utf8", env: holder.env, cwd: (() => { holder.env = baseEnv; return process.cwd(); })() }, (e, out) => e ? reject(e) : resolve(out));
  });
}
function execPresent(): Promise<string> {
  const holder: { env?: Env } = { env: baseEnv };
  return new Promise((resolve, reject) => {
    exec("sh -c 'printf %s \"${SCRIPTC_ENV_PROBE-none}:${SCRIPTC_TEST_ENV-no-parent}\"'", { encoding: "utf8", env: holder.env, cwd: (() => { holder.env = undefined; return process.cwd(); })() }, (e, out) => e ? reject(e) : resolve(out));
  });
}
function execAbsent(): Promise<string> {
  const holder: { env?: Env } = {};
  return new Promise((resolve, reject) => {
    exec("sh -c 'printf %s \"${SCRIPTC_ENV_PROBE-none}:${SCRIPTC_TEST_ENV-no-parent}\"'", { encoding: "utf8", env: holder.env, cwd: (() => { holder.env = baseEnv; return process.cwd(); })() }, (e, out) => e ? reject(e) : resolve(out));
  });
}
function spawnPresent(): Promise<string> {
  const holder: { env?: Env } = { env: baseEnv };
  return new Promise((resolve, reject) => {
    const c = spawn("sh", ["-c", probe], { env: holder.env, cwd: (() => { holder.env = undefined; return process.cwd(); })(), stdio: ["ignore","pipe","ignore"] });
    let out=""; c.stdout!.on("data",(b:Buffer)=>{out+=b.toString();}); c.on("error",reject); c.on("close",()=>resolve(out));
  });
}
function spawnAbsent(): Promise<string> {
  const holder: { env?: Env } = {};
  return new Promise((resolve, reject) => {
    const c = spawn("sh", ["-c", probe], { env: holder.env, cwd: (() => { holder.env = baseEnv; return process.cwd(); })(), stdio: ["ignore","pipe","ignore"] });
    let out=""; c.stdout!.on("data",(b:Buffer)=>{out+=b.toString();}); c.on("error",reject); c.on("close",()=>resolve(out));
  });
}
console.log("execFile present", await execFilePresent());
console.log("execFile absent", await execFileAbsent());
console.log("exec present", await execPresent());
console.log("exec absent", await execAbsent());
console.log("spawn present", await spawnPresent());
console.log("spawn absent", await spawnAbsent());
