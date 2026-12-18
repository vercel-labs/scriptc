// @normalize-pid
// execFileSync's shell option read at call time: undefined takes the direct
// launch, a boolean binding that holds true goes through /bin/sh -c, and the
// joined command reports DEP0190 once, exactly as Node does.

import { execFileSync } from "node:child_process";

const maybeShell: boolean | undefined =
  process.env["SC_TEST_SHELL"] === "1" ? true : undefined;
const direct = execFileSync("echo", ["direct ok"], { shell: maybeShell, encoding: "utf8" });
console.log(JSON.stringify(direct));

const useShell: boolean = true;
const shelled = execFileSync("echo", ["shell ok"], { shell: useShell, encoding: "utf8" });
console.log(JSON.stringify(shelled));

const anyShell: any = true;
const viaAny = execFileSync("echo", ["dyn ok"], { shell: anyShell, encoding: "utf8" });
console.log(JSON.stringify(viaAny));

const anyOff: any = undefined;
const offAny = execFileSync("echo", ["dyn off"], { shell: anyOff, encoding: "utf8" });
console.log(JSON.stringify(offAny));

const anyPath: any = "/bin/sh";
const path = execFileSync("echo", ["dyn path"], { shell: anyPath, encoding: "utf8" });
console.log(JSON.stringify(path));

function attempt(label: string, run: () => unknown): void {
  try {
    console.log(label, "ok");
    run();
  } catch (error) {
    const e = error as { code?: string; message?: string };
    console.log(label, "error", e.code, (e.message ?? "").split("\n")[0]);
  }
}

const invalidNumber: any = 7;
const invalidObject: any = { shell: 1 };
const invalidArray: any = [1];

attempt("invalid number", () => execFileSync("echo", ["x"], { shell: invalidNumber, encoding: "utf8" }));
attempt("invalid object", () => execFileSync("echo", ["x"], { shell: invalidObject, encoding: "utf8" }));
attempt("invalid array", () => execFileSync("echo", ["x"], { shell: invalidArray, encoding: "utf8" }));

const runtimeTrue: any = true;
const runtimeBad: any = 5;
const throwFromMember = (): string => {
  throw new Error("option member ran first");
};
attempt("member before empty file", () =>
  execFileSync("", [], { shell: runtimeTrue, cwd: throwFromMember(), encoding: "utf8" }),
);
attempt("member before shell type", () =>
  execFileSync("echo", ["x"], { shell: runtimeBad, cwd: throwFromMember(), encoding: "utf8" }),
);
