// The same shapes with the encoding getter typed string: the checker cannot
// prove the answer, so the call's type is the string-or-Buffer union the
// runtime can produce, and a Buffer answer passes it.
import { mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readlink as fspReadlink, realpath as fspRealpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "scr-egs-"));
const real = join(dir, "r.txt");
writeFileSync(real, "x");
const link = join(dir, "l.txt");
symlinkSync(real, link);
const bufferOptions: { readonly encoding: string } = { get encoding(): string { return "buffer"; } };
const utf8Options: { readonly encoding: string } = { get encoding(): string { return "utf8"; } };

const syncBuffer = realpathSync(link, bufferOptions);
const nativeBuffer = realpathSync.native(link, bufferOptions);
const linkBuffer = readlinkSync(link, bufferOptions);
console.log("sync", Buffer.isBuffer(syncBuffer), syncBuffer.toString() === real);
console.log("native", Buffer.isBuffer(nativeBuffer), nativeBuffer.toString() === real);
console.log("readlink", Buffer.isBuffer(linkBuffer), linkBuffer.toString() === real);
console.log("sync utf8", typeof realpathSync(link, utf8Options));
console.log("readlink utf8", typeof readlinkSync(link, utf8Options));

(async () => {
  const promiseBuffer = await fspRealpath(link, bufferOptions);
  const promiseLink = await fspReadlink(link, bufferOptions);
  console.log("promise", Buffer.isBuffer(promiseBuffer), promiseBuffer.toString() === real);
  console.log("promise readlink", Buffer.isBuffer(promiseLink), promiseLink.toString() === real);
  rmSync(dir, { recursive: true, force: true });
})();
