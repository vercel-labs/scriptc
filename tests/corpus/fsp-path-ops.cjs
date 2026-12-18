// fs/promises path operations: access modes, chmod/chown/lchown, link and
// symlink, rename, truncate, utimes/lutimes, unlink and rmdir.
const fsp = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

async function main() {
  const dir = await fsp.mkdtemp(join(tmpdir(), "scr-fsp-ops-"));
  const file = join(dir, "a.txt");
  await fsp.writeFile(file, "hello");
  const log = [];
  await fsp.access(file, fsp.constants.R_OK | fsp.constants.W_OK);
  log.push("access ok");
  try {
    await fsp.access(join(dir, "missing"));
    log.push("access missing ok");
  } catch (err) {
    log.push(`access missing ${err.code}`);
  }
  await fsp.chmod(file, 0o600);
  log.push(`chmod ${(await fsp.stat(file)).mode & 0o777}`);
  const uid = process.getuid ? process.getuid() : 0;
  const gid = process.getgid ? process.getgid() : 0;
  await fsp.chown(file, uid, gid);
  await fsp.lchown(file, uid, gid);
  log.push("chown ok");
  const link = join(dir, "hard.txt");
  await fsp.link(file, link);
  log.push(`link ${(await fsp.stat(link)).nlink >= 2}`);
  const sym = join(dir, "sym.txt");
  await fsp.symlink(file, sym);
  log.push(`symlink ${(await fsp.readlink(sym)) === file}`);
  const renamed = join(dir, "renamed.txt");
  await fsp.rename(link, renamed);
  log.push(`rename ${(await fsp.stat(renamed)).size === 5}`);
  await fsp.truncate(renamed, 2);
  log.push(`truncate ${(await fsp.stat(renamed)).size}`);
  await fsp.utimes(renamed, 1, 1);
  log.push(`utimes ${(await fsp.stat(renamed)).mtimeMs}`);
  await fsp.lutimes(sym, 1, 1);
  log.push("lutimes ok");
  await fsp.unlink(renamed);
  const sub = join(dir, "sub");
  await fsp.mkdir(sub);
  await fsp.rmdir(sub);
  log.push(`unlink ${!(await fsp.access(renamed).then(() => true, () => false))}`);
  log.push(`rmdir ${!(await fsp.access(sub).then(() => true, () => false))}`);
  await fsp.rm(dir, { recursive: true, force: true });
  for (const l of log) console.log(l);
}
main();
