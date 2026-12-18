// fs/promises with the options that change a result's shape: bigint
// stats, Dirent rows and recursive listings, a Buffer readlink, a
// recursive mkdir, open/close, copyFile and a recursive rm.
const fsp = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

async function main() {
  const dir = await fsp.mkdtemp(join(tmpdir(), "scr-fsp-"));
  const file = join(dir, "a.txt");
  await fsp.writeFile(file, "hello");
  const link = join(dir, "l.txt");
  await fsp.symlink(file, link);
  const log = [];
  const st = await fsp.stat(file, { bigint: true });
  log.push(`stat bigint ${typeof st.size} ${st.size === 5n}`);
  const plain = await fsp.stat(file);
  log.push(`stat ${typeof plain.size} ${plain.size === 5}`);
  const lst = await fsp.lstat(link, { bigint: true });
  log.push(`lstat bigint ${typeof lst.size} ${lst.isSymbolicLink()}`);
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  log.push(`dirents ${entries.length} ${entries.every((e) => typeof e.isFile === "function")}`);
  const recursive = await fsp.readdir(dir, { recursive: true });
  log.push(`recursive ${recursive.includes("a.txt")}`);
  const target = await fsp.readlink(link, { encoding: "buffer" });
  log.push(`readlink ${Buffer.isBuffer(target)}`);
  const targetStr = await fsp.readlink(link);
  log.push(`readlink str ${targetStr === file}`);
  const nested = join(dir, "x", "y");
  await fsp.mkdir(nested, { recursive: true });
  log.push(`mkdir ${JSON.stringify(await fsp.readdir(join(dir, "x")))}`);
  const copy = join(dir, "b.txt");
  await fsp.copyFile(file, copy);
  log.push(`copy ${JSON.stringify(await fsp.readFile(copy, "utf8"))}`);
  const fh = await fsp.open(file, "r");
  log.push(`open ${fh.fd >= 0}`);
  await fh.close();
  await fsp.rm(dir, { recursive: true, force: true });
  log.push(`rm ${!require("node:fs").existsSync(dir)}`);
  for (const l of log) console.log(l);
}
main();
