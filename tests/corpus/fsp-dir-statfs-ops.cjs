// fs/promises opendir with its bufferSize/encoding options (read() rows and
// close), readdir's Dirent names, and statfs's filesystem snapshot.
const fsp = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

async function main() {
  const dir = await fsp.mkdtemp(join(tmpdir(), "scr-fsp-dir-"));
  await fsp.writeFile(join(dir, "a.txt"), "a");
  await fsp.writeFile(join(dir, "b.txt"), "bb");
  const log = [];
  const d = await fsp.opendir(dir, { bufferSize: 4, encoding: "utf8" });
  const names = [];
  for (;;) {
    const entry = await d.read();
    if (!entry) break;
    names.push(`${entry.name}:${entry.isFile()}`);
  }
  await d.close();
  names.sort();
  log.push(`opendir ${names.join(",")}`);
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  log.push(`dirent ${entries.map((e) => e.name).sort().join(",")}`);
  const stats = await fsp.statfs(dir);
  log.push(`statfs ${typeof stats.bsize} ${stats.bsize > 0} ${typeof stats.type}`);
  await fsp.rm(dir, { recursive: true, force: true });
  for (const l of log) console.log(l);
}
main();
