// The same statically absent `env` option, written as untyped JavaScript: a
// call that answers undefined, a `void` operand and an inline ternary whose
// arms are both undefined still evaluate exactly once, and the child inherits
// this process's environment.
import { exec, execFile, execFileSync, execSync, spawn, spawnSync } from "node:child_process";

const probe = ["-c", 'printf "%s" "${SCRIPTC_TEST_ENV-unset}"'];
const shellProbe = `/bin/sh -c 'printf "%s" "\${SCRIPTC_TEST_ENV-unset}"'`;

const seen = [];
function note(tag) {
  seen.push(tag);
  return undefined;
}
const flag = process.argv.length > 100;

function report(label, out) {
  console.log(`${label}: ${out} [${seen.join(",")}]`);
  seen.length = 0;
}

report("execFileSync call", execFileSync("/bin/sh", probe, { env: note("env"), encoding: "utf8" }));
report("execFileSync void", execFileSync("/bin/sh", probe, { env: void seen.push("env"), encoding: "utf8" }));
report("execFileSync ternary", execFileSync("/bin/sh", probe, { env: flag ? note("then") : note("else"), encoding: "utf8" }));
report("execSync call", execSync(shellProbe, { env: note("env"), encoding: "utf8" }));
const s1 = spawnSync("/bin/sh", probe, { env: note("env"), encoding: "utf8" });
report("spawnSync call", `${s1.status} ${s1.stdout}`);
const s2 = spawnSync("/bin/sh", probe, { env: flag ? note("then") : note("else"), encoding: "utf8" });
report("spawnSync ternary", `${s2.status} ${s2.stdout}`);

execFile("/bin/sh", probe, { env: note("env"), encoding: "utf8" }, (error, stdout) => {
  report("execFile call", `${error === null} ${stdout}`);
  exec(shellProbe, { env: void seen.push("env"), encoding: "utf8" }, (error2, stdout2) => {
    report("exec void", `${error2 === null} ${stdout2}`);
    const child = spawn("/bin/sh", probe, { env: note("env"), stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    const out = child.stdout;
    if (out !== null) {
      out.on("data", (chunk) => {
        text += chunk.toString();
      });
    }
    child.on("close", (code) => {
      report("spawn call", `${code} ${text}`);
    });
  });
});
