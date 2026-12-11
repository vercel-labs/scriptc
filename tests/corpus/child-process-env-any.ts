// An any-typed env passed inline keeps the checked record conversion: the
// runtime validates the record's string values and a present env replaces
// the parent environment. execFile, exec and spawn share the conversion.
import { execFile, exec, spawn } from "node:child_process";

const env: any = { PATH: process.env["PATH"], SCRIPTC_ENV_PROBE: "any-env" };
const probe = "printf %s \"${SCRIPTC_ENV_PROBE-none}\"";

const a = await new Promise<string>((resolve) => {
  execFile("sh", ["-c", probe], { encoding: "utf8", env }, (error, out) =>
    resolve(error ? error.message : out),
  );
});
const b = await new Promise<string>((resolve) => {
  exec("sh -c 'printf %s \"${SCRIPTC_ENV_PROBE-none}\"'", { encoding: "utf8", env }, (error, out) =>
    resolve(error ? error.message : out),
  );
});
const c = await new Promise<string>((resolve) => {
  const child = spawn("sh", ["-c", probe], { env, stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  child.stdout!.on("data", (chunk: Buffer) => {
    out += chunk.toString();
  });
  child.on("close", () => resolve(out));
});

console.log("execFile", a, "exec", b, "spawn", c);
