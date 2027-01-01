// Synchronous fs and watchFile over paths outside ASCII, in Latin, Han and
// astral text, beside the other forms in fs-non-ascii-path-forms.cjs. The
// Windows CRT reads a narrow path in the active ANSI code page, so each call
// has to reach the same entry that readdir lists and stat finds.
import {
  accessSync,
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  truncateSync,
  unlinkSync,
  unwatchFile,
  watchFile,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "scr-non-ascii-"));
const list = (dir: string): string => JSON.stringify(readdirSync(dir).sort());
const clean = (text: string): string => text.split(root).join("<root>").split("\\").join("/");
const fails = (label: string, run: () => void): void => {
  try {
    run();
    console.log(label, "did not throw");
  } catch (error) {
    if (error instanceof Error) console.log(label, clean(error.message));
  }
};

for (const name of ["é", "漢字", "a 🎉"]) {
  const dir = join(root, name);
  mkdirSync(dir);
  console.log("mkdir", list(root), existsSync(dir));

  // Node on Windows answers the first directory with a \\?\ prefix.
  const first = mkdirSync(join(dir, name, name), { recursive: true }) ?? "nothing";
  console.log("mkdir recursive", list(dir), list(join(dir, name)), first.endsWith(join(dir, name)));
  console.log("mkdir recursive again", mkdirSync(join(dir, name, name), { recursive: true }));
  const temporary = mkdtempSync(join(dir, name));
  console.log("mkdtemp", statSync(temporary).isDirectory(), readdirSync(dir).length);
  rmdirSync(temporary);
  console.log("rmdir", list(dir));

  const file = join(dir, `${name}.txt`);
  writeFileSync(file, "mode", { mode: 0o600 });
  console.log("write with a mode", list(dir), readFileSync(file, "utf8"));
  writeFileSync(file, Buffer.from("bytes"));
  appendFileSync(file, Buffer.from(" more"));
  console.log("write bytes", list(dir), readFileSync(file, "utf8"));
  writeFileSync(join(dir, `${name}.flag`), "flag", { flag: "wx" });
  writeFileSync(join(dir, `${name}.both`), Buffer.from("both"), { flag: "wx", mode: 0o600 });
  console.log("write with a flag", list(dir));

  const fd = openSync(join(dir, `${name}.log`), "a");
  writeSync(fd, "line");
  closeSync(fd);
  const masked = openSync(join(dir, `${name}.new`), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
  closeSync(masked);
  console.log("open", list(dir), readFileSync(join(dir, `${name}.log`), "utf8"));

  truncateSync(file, 5);
  copyFileSync(file, join(dir, `${name}.copy`));
  copyFileSync(file, join(dir, `${name}.once`), constants.COPYFILE_EXCL);
  console.log("copy", list(dir), readFileSync(join(dir, `${name}.copy`), "utf8"));

  chmodSync(file, 0o444);
  console.log("chmod", (statSync(file).mode & 0o200) === 0);
  chmodSync(file, 0o666);
  accessSync(file, constants.R_OK | constants.W_OK);
  console.log("access and exists", existsSync(file), existsSync(join(dir, `no ${name}`)));

  writeFileSync(join(dir, name, name, `${name}.leaf`), "");
  const walked = readdirSync(dir, { recursive: true }).map((entry) => clean(String(entry)));
  console.log("readdir recursive", JSON.stringify(walked.sort()));
  const matched = globSync(`${name}/**/*.leaf`, { cwd: dir }).map(clean);
  console.log("glob", JSON.stringify(matched));

  const missing = join(dir, "no", name);
  fails("access:", () => accessSync(missing));
  fails("chmod:", () => chmodSync(missing, 0o600));
  fails("copyFile:", () => copyFileSync(missing, file));
  fails("mkdir:", () => mkdirSync(missing));
  fails("mkdir existing:", () => mkdirSync(dir));
  fails("mkdir over a file:", () => mkdirSync(file, { recursive: true }));
  fails("mkdtemp:", () => mkdtempSync(missing));
  fails("open:", () => openSync(missing, "r"));
  fails("open wx:", () => openSync(file, "wx"));
  fails("rm:", () => rmSync(missing));
  fails("rmdir:", () => rmdirSync(missing));
  fails("truncate:", () => truncateSync(missing, 1));
  fails("unlink:", () => unlinkSync(missing));
  fails("write:", () => writeFileSync(missing, "", { mode: 0o600 }));

  unlinkSync(join(dir, `${name}.log`));
  rmSync(join(dir, `${name}.new`));
  rmSync(join(dir, `${name}.flag`), { force: true });
  console.log("unlink and rm", list(dir));
  renameSync(file, join(dir, "plain"));
  rmSync(dir, { recursive: true });
  console.log("rm recursive", list(root));
}

// A parent in ASCII: the walk itself meets the names outside it.
const plain = join(root, "plain");
mkdirSync(join(plain, "é", "漢字"), { recursive: true });
writeFileSync(join(plain, "é", "漢字", "🎉"), "");
rmSync(plain, { recursive: true, force: true });
console.log("rm recursive, plain parent", list(root));

// Relative paths under a working directory outside ASCII, which error
// messages on Windows spell out.
const before = process.cwd();
const work = join(root, "é 漢字");
mkdirSync(work);
process.chdir(work);
mkdirSync("ü");
console.log("relative mkdir", list("."), existsSync("ü"));
fails("relative mkdir:", () => mkdirSync("no/ü"));
fails("relative copyFile:", () => copyFileSync("no", "ü"));
process.chdir(before);

// The poller reports a file it cannot find at once, with a size of zero. It
// reports a change after its first stat, so the file grows until it does.
const watched = join(root, "é 漢字.txt");
writeFileSync(watched, "");
const growing = setInterval(() => appendFileSync(watched, "."), 50);
watchFile(watched, { interval: 20 }, (current) => {
  clearInterval(growing);
  unwatchFile(watched);
  console.log("watchFile", current.size > 0);
  rmSync(root, { recursive: true, force: true });
  console.log("removed", existsSync(root));
});
