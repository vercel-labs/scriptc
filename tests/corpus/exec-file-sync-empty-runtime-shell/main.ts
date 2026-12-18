// @normalize-pid
// An empty runtime shell string is falsy, so Node takes no shell at all and
// launches the file (and its arguments) directly; a space-only string is a
// shell path like any other and fails to spawn. The empty value is checked
// before the shell command is built.

import { execFileSync } from "node:child_process";

const attempt = (label: string, shell: any, file: string, args: string[]): void => {
  try {
    const out = execFileSync(file, args, { shell, encoding: "utf8" });
    console.log(label, JSON.stringify(out));
  } catch (e) {
    const err = e as { code?: string; message?: string };
    console.log(label, "err", err.code, JSON.stringify(err.message));
  }
};

const emptyShell: any = "";
const spaceShell: any = " ";
const namedShell: any = "/bin/sh";

attempt("empty", emptyShell, "echo", ["direct"]);
attempt("empty no args", emptyShell, "echo hi", []);
attempt("space", spaceShell, "echo", ["direct"]);
attempt("named", namedShell, "echo", ["direct"]);
