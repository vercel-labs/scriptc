import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

/* The default report for an unhandled promise rejection, compared with Node
 * 24's stderr and exit code. Only the observable format is compared:
 * Node's `node:internal` frames, the source excerpt and the `at` lines are
 * a native runtime's own business, so each side keeps only the report's
 * named lines (the UnhandledPromiseRejection line with the reason Node
 * renders, the ERR_UNHANDLED_REJECTION property, an Error reason's own
 * name/message line and its [cause]). scriptc prints its own frames, which
 * this comparison drops too. */

const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

const CASES: readonly (readonly [name: string, source: string])[] = [
  /* The zero-argument form `Promise.reject()` is lowered by the separate
   * Promise.reject packet (its own branch); this branch's base still
   * refuses it by name, so the explicit undefined reason is the shape the
   * report is compared for here. */
  ["undefined", "Promise.reject(undefined);"],
  ["null", "Promise.reject(null);"],
  ["string", 'Promise.reject("str");'],
  ["number", "Promise.reject(42);"],
  ["boolean", "Promise.reject(true);"],
  ["bigint", "Promise.reject(10n);"],
  ["symbol", 'Promise.reject(Symbol("s"));'],
  ["object", "Promise.reject({ a: 1 });"],
  ["checked-dynamic object", `Promise.reject(JSON.parse('{"a":1}'));`],
  ["null-prototype object", "Promise.reject(Object.create(null));"],
  ["array", "Promise.reject([1, 2]);"],
  ["error", 'Promise.reject(new Error("boom"));'],
  ["error cause", 'Promise.reject(new TypeError("outer", { cause: new Error("inner") }));'],
  ["error cause number", 'Promise.reject(new TypeError("outer", { cause: 42 }));'],
  ["error cause boolean", 'Promise.reject(new TypeError("outer", { cause: true }));'],
  ["error cause null", 'Promise.reject(new TypeError("outer", { cause: null }));'],
];

/** The report's named lines, from either runtime. */
function observable(stderr: string): string[] {
  return stderr
    .split("\n")
    .filter(
      (line) =>
        line.startsWith("UnhandledPromiseRejection: ") ||
        /^\s+code: 'ERR_UNHANDLED_REJECTION'$/.test(line) ||
        /^[A-Za-z]*Error: /.test(line) ||
        /^\s+\[cause\]: /.test(line),
    );
}

interface Run {
  status: number | null;
  stderr: string;
}

/** Runs the program without blocking the worker thread: a synchronous child wait for a ~45 s case starves
 * vitest's worker RPC (its onTaskUpdate deadline) even though every test passes. */
async function runIn(program: string, args: string[], env: NodeJS.ProcessEnv): Promise<Run> {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-urj-stderr-"));
  try {
    const entry = join(directory, "main.mjs");
    writeFileSync(entry, program);
    return await new Promise<Run>((resolve, reject) => {
      execFile(
        process.execPath,
        args.map((a) => (a === "<entry>" ? entry : a)),
        {
          encoding: "utf8",
          env: { ...env, SCRIPTC_NO_CACHE: "1" },
          cwd: directory,
          maxBuffer: 16 * 1024 * 1024,
        },
        (error, _stdout, stderr) => {
          // execFile reports a non-zero exit through `error.code`; anything else (a spawn failure) is a real error.
          if (error !== null && typeof error.code === "string") reject(error);
          else
            resolve({ status: error === null ? 0 : (error.code as number), stderr: stderr ?? "" });
        },
      );
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test.for(CASES)("unhandled rejection %s matches Node's report", async ([, source]) => {
  const node = await runIn(source, ["<entry>"], process.env);
  const native = await runIn(
    source,
    [cli, "run", "--cpu-dispatch", ...(sanitize ? ["--sanitize"] : []), "<entry>"],
    process.env,
  );
  expect(native.status, `${source}: exit code`).toBe(node.status);
  expect(observable(native.stderr), `${source}: report`).toEqual(observable(node.stderr));
});
