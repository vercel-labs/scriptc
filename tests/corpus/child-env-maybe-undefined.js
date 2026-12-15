// The same optional `env`, written as untyped JavaScript: the value is
// checked-dynamic, so presence is Node's ToBoolean over it rather than a
// union's undefined arm, and the pair conversion runs only when it is
// present. The locale-pinning idiom of #5422 — an environment built on one
// platform and `undefined` on another — is the shape that compiles here.
import { exec, execFile, execFileSync, execSync, spawn, spawnSync } from "node:child_process";

const probe = ["-c", 'printf "%s|%s" "${SCRIPTC_TEST_ENV-unset}" "${SCRIPTC_CHILD_LC-unset}"'];

// The issue's own expression: the checker types it `Record | undefined`, and
// the lowering produces a checked-dynamic value whose other arm is undefined.
const env = process.platform === "darwin" ? { ...process.env, LC_ALL: "en_US.UTF-8" } : undefined;
console.log("const:", execFileSync("/bin/sh", probe, { env, encoding: "utf8" }));

// An inline ternary is not a pure read, so the value is evaluated once for
// the presence test and the conversion both.
console.log("inline:", execFileSync("/bin/sh", probe, { env: process.platform === "win32" ? { ...process.env, SCRIPTC_CHILD_LC: "win" } : undefined, encoding: "utf8" }));

// A call that answers either arm.
const pick = (on) => (on ? { ...process.env, SCRIPTC_CHILD_LC: "pick" } : undefined);
console.log("call present:", execFileSync("/bin/sh", probe, { env: pick(true), encoding: "utf8" }));
console.log("call absent:", execFileSync("/bin/sh", probe, { env: pick(false), encoding: "utf8" }));

// A value that may never be assigned.
let maybe;
if (process.platform !== "sunos") maybe = { ...process.env, SCRIPTC_CHILD_LC: "let" };
console.log("let:", execFileSync("/bin/sh", probe, { env: maybe, encoding: "utf8" }));

// The replacement still replaces when it is present.
console.log("replacement:", execFileSync("/bin/sh", probe, { env: { SCRIPTC_CHILD_LC: "only" }, encoding: "utf8" }));

// execSync and spawnSync take the same member.
console.log("execSync:", execSync(`/bin/sh -c 'printf "%s" "\${SCRIPTC_TEST_ENV-unset}"'`, { env, encoding: "utf8" }));
const sync = spawnSync("/bin/sh", probe, { env, encoding: "utf8" });
console.log("spawnSync:", sync.status, sync.stdout);
const syncOut = spawnSync("/bin/sh", probe, { env: { SCRIPTC_CHILD_LC: "sync" }, encoding: "utf8" });
console.log("spawnSync replacement:", syncOut.status, syncOut.stdout);

// The asynchronous APIs, chained so their lines keep their written order.
execFile("/bin/sh", probe, { env, encoding: "utf8" }, (error, stdout) => {
  console.log("execFile:", error === null, stdout);
  exec(`/bin/sh -c 'printf "%s" "\${SCRIPTC_TEST_ENV-unset}"'`, { env, encoding: "utf8" }, (error2, stdout2) => {
    console.log("exec:", error2 === null, stdout2);
    const child = spawn("/bin/sh", probe, { env, stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    const out = child.stdout;
    if (out !== null) {
      out.on("data", (chunk) => {
        text += chunk.toString();
      });
    }
    child.on("close", (code) => {
      console.log("spawn:", code, text);
    });
  });
});
