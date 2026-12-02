// fs/promises file content operations: writeFile with a mode and a Buffer,
// appendFile with an encoding, readFile as a Buffer and as base64, and
// copyFile with COPYFILE_EXCL when the destination exists and when it does
// not.
const fsp = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

async function main() {
  const dir = await fsp.mkdtemp(join(tmpdir(), "scr-fsp-content-"));
  const file = join(dir, "a.txt");
  await fsp.writeFile(file, "héllo", "utf8");
  await fsp.appendFile(file, "+more");
  const log = [];
  log.push(`text ${JSON.stringify(await fsp.readFile(file, "utf8"))}`);
  const buf = await fsp.readFile(file);
  log.push(`buffer ${Buffer.isBuffer(buf)} ${buf.length}`);
  const b64 = await fsp.readFile(file, { encoding: "base64" });
  log.push(`base64 ${b64 === buf.toString("base64")}`);
  const copy = join(dir, "b.txt");
  await fsp.copyFile(file, copy, fsp.constants.COPYFILE_EXCL);
  log.push(`copy ${JSON.stringify(await fsp.readFile(copy, "utf8"))}`);
  try {
    await fsp.copyFile(file, copy, fsp.constants.COPYFILE_EXCL);
    log.push("copy exists ok");
  } catch (err) {
    log.push(`copy exists ${err.code}`);
  }
  const modeFile = join(dir, "m.txt");
  await fsp.writeFile(modeFile, Buffer.from("x"), { mode: 0o600 });
  log.push(`mode ${(await fsp.stat(modeFile)).mode & 0o777} ${(await fsp.readFile(modeFile))[0]}`);
  await fsp.rm(dir, { recursive: true, force: true });
  for (const l of log) console.log(l);
}
main();
