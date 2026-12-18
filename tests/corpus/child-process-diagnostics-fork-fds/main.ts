// A child_process diagnostics subscriber runs inside the constructor. A
// subprocess it starts must not inherit the fork channel's descriptors.
import { execFileSync, fork } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";

const countScript =
  "d=/proc/self/fd; [ -d \"$d\" ] || d=/dev/fd; ls -l \"$d\" | sed -n 's/.* \\([0-9][0-9]*\\) -> \\(.*\\)/\\1 \\2/p' | awk '$1 >= 3 { n++ } END { print n+0 }'";
const count = (): number =>
  Number(
    execFileSync("/bin/sh", ["-c", countScript], {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    }).trim(),
  );

execFileSync("/bin/true", [], { stdio: ["ignore", "pipe", "pipe"] });
const baseline = count();
let inherited = -1;
let seen = 0;
const listener = (): void => {
  seen++;
  if (seen > 1) return;
  inherited = count() - baseline;
};
subscribe("child_process", listener);
const worker = fork(new URL("./worker.mjs", import.meta.url), [], {
  stdio: ["ignore", "ignore", "inherit", "ipc"],
});
worker.on("exit", () => {
  unsubscribe("child_process", listener);
  console.log("inherited-fds", inherited, "seen", seen);
});
