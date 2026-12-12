// execFile's callback form with an optional (`Record | undefined`) env:
// the undefined arm inherits the parent's environment, a present record
// replaces it, and a non-pure source — a call or getter, not just a plain
// read — evaluates exactly once even though the launch reads both the
// presence bit and the pairs. (The same shapes Node accepts; the lowering
// snapshots the value where the member sits.)
import { execFile } from "node:child_process";

function presentEnv(): Record<string, string> | undefined {
  return { CHILD_ENV_MARK: "present-value" };
}

function absentEnv(): Record<string, string> | undefined {
  return process.platform === "darwin" ? { CHILD_ENV_MARK: "never-on-linux" } : undefined;
}

let evaluations = 0;
function countingEnv(): Record<string, string> | undefined {
  evaluations++;
  return { CHILD_ENV_MARK: "counted" };
}

const pureRead = presentEnv();
execFile("/bin/sh", ["-c", "printf \"pure:$CHILD_ENV_MARK\""], { env: pureRead }, (e1, o1) => {
  console.log(e1 ? "pure err" : o1);
  execFile("/bin/sh", ["-c", "printf \"call:$CHILD_ENV_MARK\""], { env: presentEnv() }, (e2, o2) => {
    console.log(e2 ? "call err" : o2);
    // The absent arm inherits: HOME rides through from the parent.
    execFile(
      "/bin/sh",
      ["-c", "printf \"absent-mark:%s-home:%s\" \"${CHILD_ENV_MARK:-none}\" \"${HOME:+yes}\""],
      { env: absentEnv() },
      (e3, o3) => {
        console.log(e3 ? "absent err" : o3);
        execFile("/bin/sh", ["-c", "printf once"], { env: countingEnv() }, (e4) => {
          console.log(e4 ? "count err" : "evaluations", evaluations);
        });
      },
    );
  });
});
