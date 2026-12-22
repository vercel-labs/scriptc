// fs.promises must pass non-ASCII names through byte-exactly. On Windows
// the off-thread layer opens, creates, renames, lists, and removes with the
// wide-character CRT APIs, so the on-disk name is the same UTF-16 text the
// ANSI entry points would have mangled through the process code page.
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function main() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "fsp-nonascii-"));
  const original = path.join(dir, "héllo-日本語.txt");
  const renamed = path.join(dir, "😀-renamed.txt");
  const sub = path.join(dir, "süb");
  const copied = path.join(sub, "café.txt");
  try {
    await fsp.writeFile(original, "first");
    console.log("read", await fsp.readFile(original, "utf8"));
    await fsp.mkdir(sub);
    await fsp.copyFile(original, copied);
    await fsp.rename(original, renamed);
    console.log("names", (await fsp.readdir(dir)).sort().join("|"));
    console.log("sub", (await fsp.readdir(sub)).join("|"));
    console.log("copy", await fsp.readFile(copied, "utf8"));
    console.log("renamed", await fsp.readFile(renamed, "utf8"));
    const stats = await fsp.stat(renamed);
    console.log("stat", stats.isFile());
    await fsp.rm(sub, { recursive: true });
    await fsp.rm(renamed);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
  console.log("done");
}

main().catch((error) => {
  console.log("error", error.code, error.syscall);
});
