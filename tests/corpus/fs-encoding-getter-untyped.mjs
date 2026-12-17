// An option object whose encoding is only known at run time: a getter in a
// plain JavaScript program, with no cast. Node answers a Buffer for "buffer"
// and a string otherwise; the call's static type is the union, and the
// runtime's answer is checked against it.
import { mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readlink as fspReadlink, realpath as fspRealpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "scr-egu-"));
const real = join(dir, "r.txt");
writeFileSync(real, "x");
const link = join(dir, "l.txt");
symlinkSync(real, link);
const bufferOptions = () => ({ get encoding() { return "buffer"; } });
const utf8Options = () => ({ get encoding() { return "utf8"; } });

const syncBuffer = realpathSync(link, bufferOptions());
const nativeBuffer = realpathSync.native(link, bufferOptions());
const linkBuffer = readlinkSync(link, bufferOptions());
console.log("sync", Buffer.isBuffer(syncBuffer), syncBuffer.toString() === real);
console.log("native", Buffer.isBuffer(nativeBuffer), nativeBuffer.toString() === real);
console.log("readlink", Buffer.isBuffer(linkBuffer), linkBuffer.toString() === real);
console.log("sync utf8", typeof realpathSync(link, utf8Options()));
console.log("readlink utf8", typeof readlinkSync(link, utf8Options()));
console.log("mkdtemp utf8", typeof mkdtempSync(join(dir, "pre-"), utf8Options()));

const promiseBuffer = await fspRealpath(link, bufferOptions());
const promiseLink = await fspReadlink(link, bufferOptions());
console.log("promise", Buffer.isBuffer(promiseBuffer), promiseBuffer.toString() === real);
console.log("promise readlink", Buffer.isBuffer(promiseLink), promiseLink.toString() === real);
rmSync(dir, { recursive: true, force: true });
