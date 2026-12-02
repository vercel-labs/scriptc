// fs.readlinkSync and fs/promises.readlink read their options as Gets: an
// own or inherited getter supplies the encoding, a setter-only member reads
// as undefined, and a throwing getter propagates (sync) or rejects the
// promise. The encoding may also be a value known only to the program (a
// union of literal spellings), which selects the dynamic reader. Node is the
// oracle.
import { mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readlink as fspReadlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "scr-rl-"));
const real = join(dir, "r.txt");
writeFileSync(real, "x");
const link = join(dir, "l.txt");
symlinkSync(real, link);
const buffer: { encoding: "buffer" } = { encoding: "buffer" };
const utf8 = { get encoding() { return "utf8"; } } as any;
const setterOnly = { set encoding(_v: string) {} } as any;
const inherited: any = Object.create({ get encoding() { return "buffer"; } });
const readInherited = (options: { encoding: "utf8" | "buffer" }) => readlinkSync(link, options);
const readInheritedPromise = (options: { encoding: "utf8" | "buffer" }) => fspReadlink(link, options);
const throwing = { get encoding(): any { throw Object.assign(new Error("boom"), { code: "EBOOM" }); } } as any;
const spellings = ["utf8", "buffer"] as const;
console.log("buffer", Buffer.isBuffer(readlinkSync(link, buffer)));
console.log("utf8", typeof readlinkSync(link, utf8));
console.log("setter-only", typeof readlinkSync(link, setterOnly));
console.log("inherited", Buffer.isBuffer(readInherited(inherited)));
for (const encoding of spellings) {
  const result = readlinkSync(link, { encoding });
  console.log("spelling", encoding, encoding === "buffer" ? Buffer.isBuffer(result) : typeof result);
}
try {
  readlinkSync(link, throwing);
  console.log("throw none");
} catch (err: any) {
  console.log("throw", err.code, err.message);
}
(async () => {
  console.log("promise buffer", Buffer.isBuffer(await fspReadlink(link, buffer)));
  console.log("promise utf8", typeof (await fspReadlink(link, utf8)));
  const inheritedResult = await readInheritedPromise(inherited);
  console.log("promise inherited", Buffer.isBuffer(inheritedResult));
  for (const encoding of spellings) {
    const result = await fspReadlink(link, { encoding });
    console.log("promise spelling", encoding, encoding === "buffer" ? Buffer.isBuffer(result) : typeof result);
  }
  try {
    await fspReadlink(link, throwing);
    console.log("promise throw none");
  } catch (err: any) {
    console.log("promise throw", err.code, err.message);
  }
  rmSync(dir, { recursive: true, force: true });
})();
