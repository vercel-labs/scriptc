// fork's cwd, silent and env members accept an explicit undefined from an
// optional parameter: absent cwd inherits, absent silent inherits stdio, and
// absent env inherits the parent environment.
import { fork } from "node:child_process";

type Env = Record<string, string | undefined>;

function run(cwd?: string, silent?: boolean, env?: Env): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = fork(new URL("./worker.ts", import.meta.url), [], { cwd, silent, env });
    child.on("message", (message: { cwd: string; probe: string }) =>
      resolve(`${message.cwd}:${message.probe}`),
    );
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) resolve(`exit:${code}`);
    });
  });
}

const env: Env = { PATH: process.env["PATH"], SCRIPTC_OPTIONAL_PROBE: "yes" };
console.log("optional", await run());
console.log("undefined", await run(undefined, undefined, undefined));
console.log("value", await run(process.cwd(), false, env));
console.log("silent", await run(process.cwd(), true, env));
