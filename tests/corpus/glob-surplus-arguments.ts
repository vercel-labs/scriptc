// Surplus arguments to fs.globSync and fs/promises glob evaluate left to
// right before the walk starts, as they do under Node, even though the
// runtime keeps only the pattern and the options. The module augmentations
// add the extra-argument overloads the calls below use.
import { globSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { glob } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

declare module "node:fs" {
  function globSync(pattern: string, options: { cwd?: string }, ...extra: unknown[]): string[];
}

declare module "node:fs/promises" {
  function glob(
    pattern: string,
    options: { cwd?: string },
    ...extra: unknown[]
  ): AsyncIterableIterator<string>;
}

const root = mkdtempSync(join(tmpdir(), "scriptc-glob-surplus-"));
for (const file of ["a.ts", "b.txt"]) writeFileSync(join(root, file), "");

const order: string[] = [];
function note(label: string): undefined {
  order.push(label);
  return undefined;
}

const sync = globSync("*.ts", { cwd: root }, note("sync extra"));
console.log("sync", sync.join(" "), order.join(","));

async function main(): Promise<void> {
  const found: string[] = [];
  for await (const path of glob("*.txt", { cwd: root }, note("async extra"))) {
    found.push(path);
  }
  console.log("async", found.join(" "), order.join(","));
  rmSync(root, { recursive: true, force: true });
}

void main();
