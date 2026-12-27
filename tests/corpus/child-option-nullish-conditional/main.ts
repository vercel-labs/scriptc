// A nullish child_process option written as a conditional (`encoding: flag ?
// noteA() : noteB()`, over arms that return `undefined`) is an ABSENT option, as
// an explicit `undefined` is, and its branches still run where the member is
// written: exactly the arm the condition selects, exactly once, in the order the
// options literal gives. Node evaluates every member before the launch reads it,
// so the arm an absent option selects is observable in the same places as any
// other member's value.
import { execFileSync, execSync, spawn, spawnSync } from "node:child_process";

const seen: string[] = [];
function note(tag: string): undefined {
  seen.push(tag);
  return undefined;
}
function tagged<T>(tag: string, value: T): T {
  seen.push(tag);
  return value;
}
const yes = process.argv.length < 100;
const no = !yes;
const probe = ["-c", "printf ok"];
function report(label: string, out: string): void {
  console.log(`${label}: ${out} [${seen.join(",")}]`);
  seen.length = 0;
}
function shown(value: Buffer | string | null): string {
  if (value === null) return "null";
  return Buffer.isBuffer(value) ? `buffer:${value.toString()}` : `string:${value}`;
}
function spawnClose(child: ReturnType<typeof spawn>): Promise<number | null> {
  return new Promise((resolve) => child.on("close", (code) => resolve(code)));
}

// spawnSync: an encoding decided by a conditional stays the Buffer result (an
// absent encoding), and only the arm the condition selects runs where the member
// sits.
const s1 = spawnSync("/bin/sh", probe, { encoding: yes ? note("enc yes") : note("enc no") });
report("spawnSync encoding taken", `${s1.status} ${shown(s1.stdout)}`);
const s2 = spawnSync("/bin/sh", probe, { encoding: no ? note("enc yes") : note("enc no") });
report("spawnSync encoding other arm", `${s2.status} ${shown(s2.stdout)}`);

// A nested conditional keeps each level lazy: only the selected leaf runs.
const s3 = spawnSync("/bin/sh", probe, {
  encoding: no ? note("outer") : no ? note("inner yes") : note("inner no"),
});
report("spawnSync nested arms", `${s3.status} ${shown(s3.stdout)}`);

// The arm runs before a member written after it, as every other member does.
const s4 = spawnSync("/bin/sh", probe, {
  encoding: yes ? note("enc") : note("enc"),
  cwd: tagged("cwd", "/"),
});
report("spawnSync arm before cwd", `${s4.status} ${shown(s4.stdout)}`);

// A stdio scalar that is a nullish conditional is the default: every slot
// piped, the arms still evaluated.
const s5 = spawnSync("/bin/sh", probe, {
  stdio: yes ? note("stdio") : note("stdio"),
});
report(
  "spawnSync stdio conditional",
  `${s5.status} ${s5.stdout === null} ${s5.stderr === null} ${shown(s5.stdout)}`,
);

// windowsHide is read on Windows only; its conditional still evaluates.
const s6 = spawnSync("/bin/sh", probe, { windowsHide: yes ? note("windowsHide") : note("windowsHide") });
report("spawnSync windowsHide conditional", `${s6.status} ${shown(s6.stdout)}`);

// execFileSync and execSync: the same absent encoding, and a shell option that
// is a nullish conditional is no shell (the file runs directly).
report(
  "execFileSync encoding conditional",
  shown(
    execFileSync("/bin/sh", probe, { encoding: yes ? note("enc") : note("enc") }),
  ),
);
report(
  "execFileSync shell conditional",
  shown(execFileSync("/bin/sh", probe, { shell: yes ? note("shell") : note("shell") })),
);
report("execSync encoding conditional", shown(execSync("printf ok", { encoding: no ? note("enc a") : note("enc b") })));

// spawn: the same stdio and windowsHide members.
const spawned = spawn("/bin/sh", probe, {
  stdio: yes ? note("spawn stdio") : note("spawn stdio"),
  windowsHide: yes ? note("spawn windowsHide") : note("spawn windowsHide"),
});
const spawnedOut: string[] = [];
spawned.stdout?.on("data", (chunk: Buffer) => spawnedOut.push(chunk.toString()));
const spawnedCode = await spawnClose(spawned);
report("spawn conditional members", `${spawnedCode} ${spawnedOut.join("")}`);

console.log("done");
