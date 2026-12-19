// An `env` option whose value may be undefined at runtime. Node's
// normalizeSpawnArguments branches on `!options.env`, so an absent value
// INHERITS this process's environment and only a present one replaces it —
// the platform-conditional environment (a locale pinned on macOS, absent
// elsewhere) is the idiom that most often relies on it. A typed
// `Record | undefined` const, an inline ternary, a call's result, and an
// `any`-typed value all take the same path.
import { exec, execFile, execFileSync, execSync, spawn, spawnSync } from "node:child_process";

// The harness sets SCRIPTC_TEST_ENV for both lanes, so a child that inherits
// the parent's environment sees it and a child with a replacement does not.
const probe = ["-c", 'printf "%s|%s" "${SCRIPTC_TEST_ENV-unset}" "${SCRIPTC_CHILD_LC-unset}"'];

type Env = Record<string, string | undefined> | undefined;

const absent: Env = process.platform === "win32" ? { ...process.env, SCRIPTC_CHILD_LC: "pin" } : undefined;
const present: Env = process.platform !== "win32" ? { ...process.env, SCRIPTC_CHILD_LC: "pin" } : undefined;

function pick(on: boolean): Env {
  return on ? { ...process.env, SCRIPTC_CHILD_LC: "call" } : undefined;
}

// The undefined arm inherits; the record arm replaces.
console.log("const absent:", execFileSync("/bin/sh", probe, { env: absent, encoding: "utf8" }));
console.log("const present:", execFileSync("/bin/sh", probe, { env: present, encoding: "utf8" }));
console.log("inline absent:", execFileSync("/bin/sh", probe, { env: process.platform === "win32" ? { ...process.env, SCRIPTC_CHILD_LC: "w" } : undefined, encoding: "utf8" }));
console.log("call present:", execFileSync("/bin/sh", probe, { env: pick(true), encoding: "utf8" }));
console.log("call absent:", execFileSync("/bin/sh", probe, { env: pick(false), encoding: "utf8" }));

const anyUndefined: any = undefined;
const anyRecord: any = { SCRIPTC_CHILD_LC: "any" };
console.log("any undefined:", execFileSync("/bin/sh", probe, { env: anyUndefined, encoding: "utf8" }));
console.log("any record:", execFileSync("/bin/sh", probe, { env: anyRecord, encoding: "utf8" }));
// An empty object is a replacement environment with no variables.
console.log("empty record:", execFileSync("/bin/sh", probe, { env: {}, encoding: "utf8" }));

// execSync: the shell form, same member.
console.log("execSync absent:", execSync(`/bin/sh -c 'printf "%s" "\${SCRIPTC_TEST_ENV-unset}"'`, { env: absent, encoding: "utf8" }));
console.log("execSync present:", execSync(`/bin/sh -c 'printf "%s" "\${SCRIPTC_CHILD_LC-unset}"'`, { env: present, encoding: "utf8" }));

// spawnSync reports the same replacement through the child's own view.
const sync = spawnSync("/bin/sh", probe, { env: absent, encoding: "utf8" });
console.log("spawnSync absent:", sync.status, sync.stdout);
const syncPresent = spawnSync("/bin/sh", probe, { env: { SCRIPTC_CHILD_LC: "spawn" }, encoding: "utf8" });
console.log("spawnSync present:", syncPresent.status, syncPresent.stdout);

// The asynchronous APIs run one after another, so their lines keep the
// order they are written in.
execFile("/bin/sh", probe, { env: absent, encoding: "utf8" }, (error, stdout) => {
  console.log("execFile absent:", error === null, stdout);
  execFile("/bin/sh", probe, { env: present, encoding: "utf8" }, (error2, stdout2) => {
    console.log("execFile present:", error2 === null, stdout2);
    exec(`/bin/sh -c 'printf "%s" "\${SCRIPTC_TEST_ENV-unset}"'`, { env: absent, encoding: "utf8" }, (error3, stdout3) => {
      console.log("exec absent:", error3 === null, stdout3);
      const child = spawn("/bin/sh", probe, { env: absent, stdio: ["ignore", "pipe", "inherit"] });
      let text = "";
      const out = child.stdout;
      if (out !== null) {
        out.on("data", (chunk: Buffer) => {
          text += chunk.toString();
        });
      }
      child.on("close", (code) => {
        console.log("spawn absent:", code, text);
      });
    });
  });
});
