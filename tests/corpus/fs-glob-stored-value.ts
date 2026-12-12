/** Tests fs.glob invoked through a stored function value with patterns, cwd, and exclude options. */
import { glob, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "scriptc-glob-stored-"));
mkdirSync(join(root, "lib/inner"), { recursive: true });
for (const file of ["lib/a.js", "lib/b.ts", "lib/inner/c.ts", "top.json"]) writeFileSync(join(root, file), "");
process.chdir(root);

console.log("shape", typeof glob, glob.length, glob.name);

const table: (typeof glob)[] = [glob];
const stored = table[0];

const steps: (() => void)[] = [
  () => stored("lib/**/*.ts", (err, files) => next("pattern", err, files)),
  () => stored("**/*.ts", { cwd: "lib" }, (err, files) => next("cwd", err, files)),
  () => stored(["*.json", "lib/*.js"], {}, (err, files) => next("array", err, files)),
  () => stored("**/*", { exclude: ["lib/inner/**"] }, (err, files) => next("exclude patterns", err, files)),
  () => stored("**/*", { exclude: (path) => path.endsWith(".js") }, (err, files) => next("exclude function", err, files)),
  () =>
    stored(
      "**",
      {
        exclude: () => {
          throw new Error("exclude failed");
        },
      },
      (err, files) => next("exclude throws", err, files),
    ),
  () => ordering(),
  () => invalid(),
  () => finish(),
];

function ordering(): void {
  const order: string[] = [];
  const options: any = {
    withFileTypes: true,
    exclude: (entry: any) => {
      order.push(`exclude ${entry.name}`);
      return false;
    },
  };
  stored("**/*.ts", options, () => {
    order.push("callback");
    console.log("ordering", order.join(" "));
    steps.shift()?.();
  });
  order.push("returned");
}

function invalid(): void {
  try {
    stored(42 as unknown as string, () => {});
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    console.log("bad pattern", err instanceof TypeError, err.code);
  }
  try {
    (stored as unknown as (pattern: string) => void)("*.ts");
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    console.log("no callback", err instanceof TypeError, err.code);
  }
  steps.shift()?.();
}

function next(label: string, err: NodeJS.ErrnoException | null, files: string[] | undefined): void {
  console.log(label, err ? `error ${err.message}` : null, files === undefined ? "no files" : files.join(" "));
  steps.shift()?.();
}

function finish(): void {
  process.chdir(tmpdir());
  rmSync(root, { recursive: true, force: true });
  console.log("done");
}

steps.shift()?.();
