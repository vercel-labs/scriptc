// fs/promises.stat reports the platform's creation time as birthtime, the
// way libuv's statx read does on Linux: a change to the inode (here utimes
// updating the time stamps) moves the change time and leaves the creation
// time where it was. Reading the change time as birthtime makes the second
// read disagree with the first.
import { stat, utimes, writeFile, unlink } from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "fsp-birthtime-"));
const file = join(dir, "a.txt");
await writeFile(file, "a");
const first = await stat(file);
await utimes(file, 1_600_000_000, 1_600_000_000);
const second = await stat(file);
console.log("birthtime-stable", second.birthtimeMs === first.birthtimeMs);
console.log("birthtime-positive", second.birthtimeMs > 0);
console.log("birthtime-before-ctime", second.birthtimeMs <= second.ctimeMs);
console.log("birthtime-whole", Number.isInteger(second.birthtime.getTime()));
await unlink(file);
rmSync(dir, { recursive: true, force: true });
