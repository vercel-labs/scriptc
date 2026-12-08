/* fs.promises calls with an untyped path lower that path into a saved value
 * (lowerFallibleFsUrlCall) and pass the value into the call. A branch that
 * lowers the argument expression again evaluates it a second time, and for
 * nested calls doubles the compiler's work at every level. Each marker
 * string below names one lowered argument, so the number of times it occurs
 * in the text IR is the number of times that argument was lowered. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../../index.js";

async function irFor(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-fsp-lower-once-"));
  try {
    const entry = join(dir, "main.ts");
    const output = join(dir, "main.ir");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    return await readFile(output, "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const occurrences = (ir: string, marker: string): number => ir.split(marker).length - 1;

test("every fs.promises path and options argument is lowered once", async () => {
  const markers = [
    "m:access:path",
    "m:appendFile:path",
    "m:chmod:path",
    "m:chown:path",
    "m:copyFile:src",
    "m:copyFile:dest",
    "m:lchown:path",
    "m:lstat:path",
    "m:mkdir:path",
    "m:mkdtemp:prefix",
    "m:open:path",
    "m:opendir:path",
    "m:readFile:path",
    "m:readdir:path",
    "m:realpath:path",
    "m:realpath:options",
    "m:rename:oldPath",
    "m:rename:newPath",
    "m:rm:path",
    "m:rmdir:path",
    "m:stat:path",
    "m:truncate:path",
    "m:unlink:path",
    "m:writeFile:path",
  ];
  const ir = await irFor(`
import * as fsp from "node:fs/promises";
function marker(name: string): any {
  console.log(name);
  return name;
}
async function main(): Promise<void> {
  await fsp.access(marker("m:access:path"));
  await fsp.appendFile(marker("m:appendFile:path"), "d");
  await fsp.chmod(marker("m:chmod:path"), 0o644);
  await fsp.chown(marker("m:chown:path"), 1, 1);
  await fsp.copyFile(marker("m:copyFile:src"), marker("m:copyFile:dest"));
  await fsp.lchown(marker("m:lchown:path"), 1, 1);
  await fsp.lstat(marker("m:lstat:path"));
  await fsp.mkdir(marker("m:mkdir:path"));
  await fsp.mkdtemp(marker("m:mkdtemp:prefix"));
  await fsp.open(marker("m:open:path"), "r");
  await fsp.opendir(marker("m:opendir:path"));
  await fsp.readFile(marker("m:readFile:path"));
  await fsp.readdir(marker("m:readdir:path"));
  await fsp.realpath(marker("m:realpath:path"), marker("m:realpath:options"));
  await fsp.rename(marker("m:rename:oldPath"), marker("m:rename:newPath"));
  await fsp.rm(marker("m:rm:path"));
  await fsp.rmdir(marker("m:rmdir:path"));
  await fsp.stat(marker("m:stat:path"));
  await fsp.truncate(marker("m:truncate:path"), 0);
  await fsp.unlink(marker("m:unlink:path"));
  await fsp.writeFile(marker("m:writeFile:path"), "d");
}
void main();
`);
  for (const marker of markers)
    expect({ marker, count: occurrences(ir, marker) }).toEqual({ marker, count: 1 });
});

test("deeply nested fs.promises.realpath calls lower each level once", async () => {
  const depth = 10;
  let expr = '"/tmp/x"';
  for (let i = 0; i < depth; i++) expr = `fsp.realpath(marker("nest:${i}", ${expr}), {})`;
  const ir = await irFor(`
import * as fsp from "node:fs/promises";
function marker(name: string, value: any): any {
  console.log(name);
  return value;
}
async function main(): Promise<void> {
  await ${expr};
}
void main();
`);
  for (let i = 0; i < depth; i++) {
    const marker = `nest:${i}`;
    expect({ marker, count: occurrences(ir, marker) }).toEqual({ marker, count: 1 });
  }
});
