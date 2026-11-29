// A runtime shell value carrying an embedded NUL would truncate the exec
// path, so Node refuses it under the option's own name, after the file and
// cwd checks and before the environment checks. The boolean and string forms
// still run.

import { execFileSync } from "node:child_process";

function attempt(label: string, run: () => unknown): void {
  try {
    console.log(label, "ok", String(run()));
  } catch (error) {
    const e = error as Error & { code?: string };
    console.log(label, "error", e.code, JSON.stringify(e.message));
  }
}

const nul = (text: string): string => `${text}${String.fromCharCode(0)}tail`;
const nulShell: any = nul("/bin/sh");
const stringShell: any = "/bin/sh";

attempt("nul shell", () => execFileSync("echo", ["x"], { shell: nulShell, encoding: "utf8" }));
attempt("nul shell empty file", () =>
  execFileSync("", ["x"], { shell: nulShell, encoding: "utf8" }),
);
attempt("nul shell cwd nul", () =>
  execFileSync("echo", ["x"], { shell: nulShell, cwd: nul("/tmp"), encoding: "utf8" }),
);
attempt("nul shell env nul", () =>
  execFileSync("echo", ["x"], { shell: nulShell, env: { A: nul("v") }, encoding: "utf8" }),
);
attempt("boolean shell", () =>
  JSON.stringify(execFileSync("echo boolean ok", [], { shell: true, encoding: "utf8" })),
);
attempt("string shell", () =>
  JSON.stringify(execFileSync("echo string ok", [], { shell: stringShell, encoding: "utf8" })),
);
